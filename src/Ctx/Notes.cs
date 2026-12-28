using System.Collections.Concurrent;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Operations;
using CS = Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ctx;

/// <summary>Something seen in a method body that only makes sense once every project has been read:
/// a registration for dependency injection, a use of a database table, a read of a config key, an argument
/// handed to a method that may publish it.</summary>
sealed record Note(string Kind, ISymbol Owner, Location Location, ISymbol? A = null, ISymbol? B = null,
                   string? Text = null, string? Extra = null, bool Flag = false, int Index = -1, List<string>? More = null, string? Key = null);

/// <summary>Finds those things. Runs inside the same pass over the code as the core reader.</summary>
static partial class BodyNotes
{
    /// <summary>Whether code is in a catch block of its method: a change made there undoes a failed step, it is not the work.</summary>
    /// <summary>The conditions of the ifs a call sits in, outermost first: what a base controller's OnActionExecuting runs it under.</summary>
    public static string? Conditions(Location loc)
    {
        if (loc.SourceTree is not { } tree || !loc.IsInSource) return null;
        var all = new List<string>();
        for (var n = tree.GetRoot().FindNode(loc.SourceSpan, getInnermostNodeForTie: true); n.Parent != null && n is not (CS.MemberDeclarationSyntax or CS.AnonymousFunctionExpressionSyntax or CS.LocalFunctionStatementSyntax); n = n.Parent)
            if (n.Parent is CS.IfStatementSyntax p && n != p.Condition)
                all.Insert(0, n == p.Statement ? Regex.Replace(p.Condition.ToString(), @"\s+", " ") : $"not ({Regex.Replace(p.Condition.ToString(), @"\s+", " ")})");
        return all.Count > 0 ? string.Join(" and ", all) : null;
    }

    // What the code does with a call's result: "stops:<line>" (a throw or return follows from it), "decides" (it is a
    // condition), "unused", "stored" (kept in a field or a property: a value for the reply), "returned", or null (handed
    // on, or not worked out). A local is followed to the conditions that name it.
    public static string? ResultUse(Location loc)
    {
        if (loc.SourceTree is not { } tree || !loc.IsInSource) return null;
        SyntaxNode? call = tree.GetRoot().FindNode(loc.SourceSpan, getInnermostNodeForTie: true);
        while (call != null && call is not CS.InvocationExpressionSyntax) { if (call is CS.StatementSyntax or CS.MemberDeclarationSyntax) return null; call = call.Parent; }
        return call == null ? null : ValueUse(call);
    }

    // The same, from the expression itself: a call, or a value read (ModelState.IsValid).
    public static string? ValueUse(SyntaxNode at)
    {
        return Use(at);

        static string? Use(SyntaxNode at)
        {
            // Whether the condition is true when the check fails: !ok, ok == false, ok is false.
            var negated = false;
            while (at.Parent is CS.AwaitExpressionSyntax or CS.ParenthesizedExpressionSyntax or CS.ConditionalAccessExpressionSyntax or CS.IsPatternExpressionSyntax
                   or CS.PrefixUnaryExpressionSyntax { RawKind: (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.LogicalNotExpression }
                   or CS.BinaryExpressionSyntax { RawKind: (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.LogicalAndExpression or (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.LogicalOrExpression
                       or (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.EqualsExpression or (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.NotEqualsExpression
                       or (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.CoalesceExpression }
                   // A branch of a ?: is the value of the whole: dto.CanDelete = user is null ? item.CanDelete() : item.CanDelete(user).
                   || at.Parent is CS.ConditionalExpressionSyntax q && q.Condition != at)
            {
                at = at.Parent;
                var said = Regex.Replace(at.ToString(), @"\s+", "");
                if (at is CS.PrefixUnaryExpressionSyntax
                    || at is CS.BinaryExpressionSyntax { RawKind: (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.EqualsExpression } && Regex.IsMatch(said, @"(==false|false==)")
                    || at is CS.BinaryExpressionSyntax { RawKind: (int)Microsoft.CodeAnalysis.CSharp.SyntaxKind.NotEqualsExpression } && Regex.IsMatch(said, @"(!=true|true!=)")
                    || at is CS.IsPatternExpressionSyntax && Regex.IsMatch(said, @"is(false|nottrue)$"))
                    negated = !negated;
            }
            switch (at.Parent)
            {
                case CS.ExpressionStatementSyntax: return "unused";
                case CS.IfStatementSyntax i when i.Condition == at: return Stops(i, negated);
                case CS.ConditionalExpressionSyntax q when q.Condition == at: return "decides";
                case CS.WhileStatementSyntax or CS.DoStatementSyntax: return "decides";
                case CS.ReturnStatementSyntax or CS.ArrowExpressionClauseSyntax: return "returned";
                case CS.AssignmentExpressionSyntax a when a.Right == at:
                    if (a.Left is CS.MemberAccessExpressionSyntax || a.Parent is CS.InitializerExpressionSyntax) return "stored";
                    // A bare name is a local only if the body declares it; otherwise a field or a property.
                    return a.Left is CS.IdentifierNameSyntax local ? Declared(at, local.Identifier.ValueText) ? Follow(at, local.Identifier.ValueText) : "stored" : null;
                case CS.EqualsValueClauseSyntax { Parent: CS.VariableDeclaratorSyntax v }:
                    return v.Parent?.Parent is CS.LocalDeclarationStatementSyntax ? Follow(at, v.Identifier.ValueText) : "stored";
                default: return null;
            }
        }
        static bool Declared(SyntaxNode at, string name) => at.Ancestors().FirstOrDefault(n => n is CS.BaseMethodDeclarationSyntax or CS.AccessorDeclarationSyntax or CS.LocalFunctionStatementSyntax or CS.AnonymousFunctionExpressionSyntax) is { } member
            && member.DescendantNodes().Any(n => n is CS.VariableDeclaratorSyntax v && v.Identifier.ValueText == name || n is CS.ParameterSyntax p && p.Identifier.ValueText == name
                || n is CS.SingleVariableDesignationSyntax d && d.Identifier.ValueText == name);
        // The conditions after it in the same body that name the local; none: kept, as a value.
        static string? Follow(SyntaxNode at, string name)
        {
            var body = at.Ancestors().FirstOrDefault(n => n is CS.BlockSyntax { Parent: CS.BaseMethodDeclarationSyntax or CS.AccessorDeclarationSyntax or CS.LocalFunctionStatementSyntax or CS.AnonymousFunctionExpressionSyntax });
            if (body == null) return null;
            var named = body.DescendantNodes().OfType<CS.IdentifierNameSyntax>().Where(x => x.SpanStart > at.Span.End && x.Identifier.ValueText == name).ToList();
            if (named.Count == 0) return "unused";
            string? best = null;
            foreach (var x in named)
            {
                var use = Use(x);
                if (use?.StartsWith("stops:", StringComparison.Ordinal) == true) return use;
                if (use is "decides" or "returned") best = use;
                else if (use == null && best == null) return null;
            }
            return best ?? "stored";
        }
        // Where the work stops when the check fails: in the branch taken then, or, when the other branch is the one that
        // returns (if (ModelState.IsValid) { ... return Redirect(); }), at the next exit after the if.
        static string Stops(CS.IfStatementSyntax i, bool negated)
        {
            static SyntaxNode? Exit(SyntaxNode? branch) => branch == null ? null : branch is CS.ThrowStatementSyntax or CS.ReturnStatementSyntax ? branch
                : branch.DescendantNodes(n => n is not (CS.AnonymousFunctionExpressionSyntax or CS.LocalFunctionStatementSyntax)).FirstOrDefault(n => n is CS.ThrowStatementSyntax or CS.ReturnStatementSyntax or CS.ThrowExpressionSyntax);
            static string Line(SyntaxNode n) => $"stops:{n.GetLocation().GetLineSpan().StartLinePosition.Line + 1}";
            if (Exit(negated ? i.Statement : i.Else?.Statement) is { } exit) return Line(exit);
            if (i.Else == null && Exit(negated ? null : i.Statement) != null && i.Parent is CS.BlockSyntax block
                && block.Statements.SkipWhile(x => x != i).Skip(1).Select(Exit).FirstOrDefault(x => x != null) is { } after)
                return Line(after);
            return "decides";
        }
    }

    public static bool InCatch(Location loc)
    {
        if (loc.SourceTree is not { } tree || !loc.IsInSource) return false;
        for (var n = tree.GetRoot().FindNode(loc.SourceSpan, getInnermostNodeForTie: true); n != null; n = n.Parent)
        {
            if (n is CS.CatchClauseSyntax) return true;
            if (n is CS.MemberDeclarationSyntax or CS.AnonymousFunctionExpressionSyntax or CS.LocalFunctionStatementSyntax) return false;
        }
        return false;
    }

    /// <summary>The code at the location runs only when a condition in its method holds: in a branch of an if,
    /// a switch, a ?:, the right of &amp;&amp;, || or ??, after ?., or in a catch. A guard that returns early does not count.</summary>
    public static bool Conditional(Location loc)
    {
        if (loc.SourceTree is not { } tree || !loc.IsInSource) return false;
        SyntaxNode? from = null;
        for (var n = tree.GetRoot().FindNode(loc.SourceSpan, getInnermostNodeForTie: true); n != null; from = n, n = n.Parent)
        {
            switch (n)
            {
                case CS.IfStatementSyntax i when from != i.Condition:
                case CS.ElseClauseSyntax:
                case CS.SwitchSectionSyntax:
                case CS.SwitchExpressionArmSyntax arm when from == arm.Expression:
                case CS.ConditionalExpressionSyntax c when from != c.Condition:
                case CS.BinaryExpressionSyntax b when from == b.Right && (Microsoft.CodeAnalysis.CSharp.SyntaxKind)b.RawKind is Microsoft.CodeAnalysis.CSharp.SyntaxKind.LogicalAndExpression or Microsoft.CodeAnalysis.CSharp.SyntaxKind.LogicalOrExpression or Microsoft.CodeAnalysis.CSharp.SyntaxKind.CoalesceExpression:
                case CS.AssignmentExpressionSyntax a when from == a.Right && (Microsoft.CodeAnalysis.CSharp.SyntaxKind)a.RawKind == Microsoft.CodeAnalysis.CSharp.SyntaxKind.CoalesceAssignmentExpression:
                case CS.ConditionalAccessExpressionSyntax ca when from == ca.WhenNotNull:
                case CS.CatchClauseSyntax:
                    return true;
                case CS.MemberDeclarationSyntax or CS.LocalFunctionStatementSyntax:
                    return false;
            }
        }
        return false;
    }

    /// <summary>How a call is started without the caller waiting for it: inside Task.Run, StartNew,
    /// QueueUserWorkItem, a new Thread or Timer, or a task thrown away with <c>_ =</c>. Null when it is waited for.</summary>
    public static string? Background(Location loc)
    {
        if (loc.SourceTree is not { } tree || !loc.IsInSource) return null;
        var start = tree.GetRoot().FindNode(loc.SourceSpan, getInnermostNodeForTie: true);
        for (var n = start; n != null; n = n.Parent)
        {
            switch (n)
            {
                case CS.ArgumentSyntax { Parent: CS.ArgumentListSyntax { Parent: CS.InvocationExpressionSyntax call } }:
                    var callee = call.Expression.ToString().Replace(" ", "");
                    if (Regex.Match(callee, @"(?<!\w)ThreadPool\.(Unsafe)?QueueUserWorkItem$") is { Success: true } pool) return pool.Value;
                    // await Task.Run(...) is waited for; a task kept in a variable may be too.
                    if (Regex.Match(callee, @"(?<!\w)Task\.(Run|Factory\.StartNew)$") is { Success: true } run && LetGo(call)) return run.Value;
                    break;
                case CS.ArgumentSyntax { Parent: CS.ArgumentListSyntax { Parent: CS.BaseObjectCreationExpressionSyntax made } }:
                    var type = made is CS.ObjectCreationExpressionSyntax o ? o.Type.ToString() : "";
                    if (Regex.IsMatch(type, @"(^|\.)(Thread|Timer)$")) return "new " + type.Split('.')[^1];
                    break;
                // _ = SendAsync(): the task is let go, not waited for.
                case CS.AssignmentExpressionSyntax { Left: CS.IdentifierNameSyntax { Identifier.Text: "_" }, Right: var right, Parent: CS.ExpressionStatementSyntax }
                    when Unwrap(right) is CS.InvocationExpressionSyntax inv && inv.Span.Contains(start.Span) && Unwrap(right) == Outer(start):
                    return "_ =";
                case CS.MemberDeclarationSyntax or CS.LocalFunctionStatementSyntax:
                    return null;
            }
        }
        return null;

        static CS.ExpressionSyntax Unwrap(CS.ExpressionSyntax e) => e is CS.ParenthesizedExpressionSyntax p ? Unwrap(p.Expression) : e;
        // Its task is not kept: a statement of its own, or thrown away with _ =.
        static bool LetGo(SyntaxNode call)
        {
            var up = call.Parent;
            while (up is CS.ParenthesizedExpressionSyntax || (up is CS.MemberAccessExpressionSyntax { Name.Identifier.Text: "ConfigureAwait" } && up.Parent is CS.InvocationExpressionSyntax))
                up = up is CS.MemberAccessExpressionSyntax ? up.Parent!.Parent : up.Parent;
            return up is CS.ExpressionStatementSyntax
                || up is CS.AssignmentExpressionSyntax { Left: CS.IdentifierNameSyntax { Identifier.Text: "_" }, Parent: CS.ExpressionStatementSyntax };
        }
        // The call the location names: the innermost invocation around it.
        static SyntaxNode? Outer(SyntaxNode n) => n.AncestorsAndSelf().FirstOrDefault(a => a is CS.InvocationExpressionSyntax);
    }

    public const string Scanned = "services registered by scanning an assembly: the list is not in the code";
    public const string NoSql = "SQL whose text is not in the code";

    public static void Inspect(IOperation op, ISymbol owner, ConcurrentBag<Note> notes, ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> missed, bool eventsOnly = false)
    {
        if (eventsOnly && op is IInvalidOperation { Syntax: not CS.AssignmentExpressionSyntax }) return;
        // An exception here would switch the whole reader off for the project, so it becomes a gap instead.
        try
        {
            switch (op)
            {
                case IInvocationOperation i: Mock(i, owner, notes); ErrorAnswer(i, owner, notes); GuardClause(i, owner, notes); Invocation(i, owner, notes, missed); break;
                case IObjectCreationOperation c: Mock(c, owner, notes); ErrorAnswer(c, owner, notes); Creation(c, owner, notes, missed); break;
                case IReturnOperation r: EarlyExit(r, owner, notes); break;
                case IPropertyReferenceOperation p: Property(p, owner, notes); break;
                case ISimpleAssignmentOperation a: Assignment(a, owner, notes, missed); break;
                case IEventAssignmentOperation e: Event(e, owner, notes); break;
                case IInvalidOperation x: Unresolved(x, owner, notes); break;
                case IThrowOperation t when MadeException(t.Exception) is { Type: INamedTypeSymbol thrown } made:
                    notes.Add(new Note("throws", owner, t.Syntax.GetLocation(), thrown.OriginalDefinition, Text: StatusGiven(made), Extra: MessageGiven(made), More: Condition(t.Syntax) is { } when ? [when] : null));
                    break;
                // `entity is ISoftDeletedEntity`, `case ISoftDeletable x:`: the code treats rows of that kind apart, as soft deletes do.
                case IDeclarationPatternOperation { MatchedType: { } softType } dp when SoftDeleted(softType):
                    notes.Add(new Note("soft-delete", owner, dp.Syntax.GetLocation(), softType.OriginalDefinition));
                    break;
                case ITypePatternOperation { MatchedType: { } softType } tp when SoftDeleted(softType):
                    notes.Add(new Note("soft-delete", owner, tp.Syntax.GetLocation(), softType.OriginalDefinition));
                    break;
                case IIsTypeOperation it:
                    if (SoftDeleted(it.TypeOperand)) notes.Add(new Note("soft-delete", owner, it.Syntax.GetLocation(), it.TypeOperand.OriginalDefinition));
                    Catches(it.TypeOperand, it, owner, notes);
                    break;
                case IIsPatternOperation ip when ip.Pattern is IDeclarationPatternOperation { MatchedType: { } declared }: Catches(declared, ip, owner, notes); break;
                case IIsPatternOperation ip when ip.Pattern is ITypePatternOperation { MatchedType: { } typed }: Catches(typed, ip, owner, notes); break;
                // A bare `catch { }` takes every exception.
                case ICatchClauseOperation cc:
                    Catches(cc.ExceptionType is { SpecialType: SpecialType.System_Object } ? cc.SemanticModel?.Compilation.GetTypeByMetadataName("System.Exception") : cc.ExceptionType, cc, owner, notes);
                    break;
                case ICompoundAssignmentOperation c:
                    if (c is { Syntax: CS.AssignmentExpressionSyntax { OperatorToken.Text: "+=" } subscribed, SemanticModel: not null }) EventWords(subscribed, c.SemanticModel, owner, notes);
                    if (!eventsOnly) RowChange(c.Target, owner, notes);
                    break;
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            missed.Add((op.Syntax.GetLocation(), "reader error: a fact about this line may be missing", owner));
        }
    }

    static readonly Dictionary<string, int> ErrorStatus = new(StringComparer.Ordinal)
    {
        ["BadRequest"] = 400, ["ValidationProblem"] = 400, ["Unauthorized"] = 401, ["Challenge"] = 401, ["Forbid"] = 403,
        ["NotFound"] = 404, ["Conflict"] = 409, ["UnprocessableEntity"] = 422,
    };

    /// <summary>An answer with an error status, given instead of the work: return NotFound(), Results.BadRequest("…"),
    /// TypedResults.Forbid(), new UnauthorizedResult(), StatusCode(409), Problem(statusCode: 403). One in a catch is a
    /// failure, not a refusal, and is left out.</summary>
    static void ErrorAnswer(IOperation op, ISymbol owner, ConcurrentBag<Note> notes)
    {
        var (method, args) = op switch
        {
            IInvocationOperation i => (i.TargetMethod, i.Arguments),
            IObjectCreationOperation { Constructor: { } ctor } c => (ctor, c.Arguments),
            _ => ((IMethodSymbol?)null, System.Collections.Immutable.ImmutableArray<IArgumentOperation>.Empty),
        };
        if (method?.ContainingType is not { } type || type.ContainingNamespace?.ToDisplayString() is not { } ns || !ns.StartsWith("Microsoft.AspNetCore.", StringComparison.Ordinal)) return;
        string? name = null;
        if (op is IInvocationOperation && type.Name is "ControllerBase" or "Controller" or "PageModel" or "Results" or "TypedResults") name = method.Name;
        else if (op is IObjectCreationOperation && Regex.Match(type.Name, @"^(\w+?)(?:Object)?Result$") is { Success: true } made) name = made.Groups[1].Value;
        if (name == null) return;
        var code = ErrorStatus.TryGetValue(name, out var known) ? known.ToString() : name is "StatusCode" or "Problem" ? StatusIn(args) : null;
        if (code == null || code.StartsWith('5') || InCatch(op.Syntax.GetLocation())) return;
        var said = args.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Name is "detail" or "title" or "error" or "message" or "value")
                   ?? args.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Type.SpecialType == SpecialType.System_String);
        var message = Said(said?.Value);
        var when = Condition(op.Syntax) ?? Choice(op.Syntax);
        var written = op is IObjectCreationOperation ? $"new {type.Name}" : type.Name is "Results" or "TypedResults" ? $"{type.Name}.{name}" : name;
        notes.Add(new Note("error-answer", owner, op.Syntax.GetLocation(), Text: code, Extra: message, More: when != null ? [written, when] : [written]));
    }

    /// <summary>A rule a value must meet, written as a guard clause: Guard.Against.NullOrEmpty(details.Name) (Ardalis),
    /// ArgumentOutOfRangeException.ThrowIfNegativeOrZero(price). A bare null check of a service handed in is left out.</summary>
    static void GuardClause(IInvocationOperation i, ISymbol owner, ConcurrentBag<Note> notes)
    {
        var m = i.TargetMethod.ReducedFrom ?? i.TargetMethod;
        var ns = m.ContainingNamespace?.ToDisplayString();
        var ardalis = ns == "Ardalis.GuardClauses" && m.ContainingType.Name == "GuardClauseExtensions";
        var system = ns == "System" && m.ContainingType.Name is "ArgumentException" or "ArgumentNullException" or "ArgumentOutOfRangeException" or "ObjectDisposedException"
                     && m.Name.StartsWith("ThrowIf", StringComparison.Ordinal) && m.Name is not ("ThrowIfNull" or "ThrowIf");
        if (!ardalis && !system) return;
        var value = i.Arguments.Where(a => a.ArgumentKind == ArgumentKind.Explicit && (!ardalis || a.Parameter?.Ordinal > 0)).Select(a => a.Value).FirstOrDefault();
        if (value == null) return;
        if (ardalis && m.Name == "Null" && Eval.Strip(value)?.Type is { TypeKind: TypeKind.Interface }) return;
        var shown = Redact.Value(Regex.Replace(Eval.Strip(value)!.Syntax.ToString(), @"\s+", " "));
        if (shown.Length > 60) shown = shown[..57] + "...";
        var text = ardalis ? $"Guard.Against.{m.Name}({shown})" : $"{m.ContainingType.Name}.{m.Name}({shown})";
        notes.Add(new Note("guard-clause", owner, i.Syntax.GetLocation(), Text: text));
    }

    /// <summary>A handler that stops before its work under a condition: if (item == null) return RedirectToPage("/Index");
    /// if (!ModelState.IsValid) return Page(); or a bare return. Only an if with no else whose branch does nothing else counts.</summary>
    static void EarlyExit(IReturnOperation r, ISymbol owner, ConcurrentBag<Note> notes)
    {
        if (owner is not IMethodSymbol { ContainingType: { } type, MethodKind: MethodKind.Ordinary, DeclaredAccessibility: Accessibility.Public } || !Handles(type)) return;
        if (r.Syntax is not CS.ReturnStatementSyntax stmt || stmt.Ancestors().Any(a => a is CS.AnonymousFunctionExpressionSyntax or CS.LocalFunctionStatementSyntax)) return;
        SyntaxNode at = stmt;
        if (at.Parent is CS.BlockSyntax { Statements: var all } block && all.Count <= 2 && all.Last() == stmt) at = block;
        if (at.Parent is not CS.IfStatementSyntax { Else: null } branch || branch.Statement != at) return;
        // A guard is written at the top of the method (or of a try around its body), not inside another if or a loop.
        if (branch.Parent is not CS.BlockSyntax { Parent: CS.BaseMethodDeclarationSyntax or CS.TryStatementSyntax { Parent: CS.BlockSyntax { Parent: CS.BaseMethodDeclarationSyntax } } } top
            || top.Parent is CS.TryStatementSyntax t && t.Block != top) return;
        var value = Eval.Strip(r.ReturnedValue);
        string? Arg() => value is IInvocationOperation c && c.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit) is { } a ? Eval.Constant(a.Value) : null;
        var what = value switch
        {
            null => Page(type) ? "the page again" : "nothing",
            IInvocationOperation { TargetMethod: { ContainingType.Name: "ControllerBase" or "Controller" or "PageModel" } m } => m.Name switch
            {
                "RedirectToPage" or "RedirectToPagePermanent" or "Redirect" or "LocalRedirect" or "RedirectPermanent" => Arg() is { } to ? $"a redirect to {Redact.Value(to)}" : "a redirect",
                "RedirectToAction" or "RedirectToActionPermanent" => Arg() is { } action ? $"a redirect to the action {action}" : "a redirect",
                "Page" or "View" => "the page again",
                _ => null,
            },
            _ => null,
        };
        if (what == null) return;
        var written = value == null ? "return" : Redact.Value(Regex.Replace(value.Syntax.ToString(), @"\s+", " "));
        if (written.Length > 60) written = written[..57] + "...";
        var when = Redact.Value(Regex.Replace(branch.Condition.ToString(), @"\s+", " "));
        notes.Add(new Note("early-exit", owner, stmt.GetLocation(), Text: what, More: [written, when.Length > 80 ? when[..80] : when]));
    }

    static bool Page(INamedTypeSymbol type)
    {
        for (var t = type; t != null; t = t.BaseType) if (t.Name == "PageModel") return true;
        return false;
    }

    /// <summary>A controller or Razor page model: its public methods answer requests.</summary>
    static bool Handles(INamedTypeSymbol type)
    {
        for (var t = type; t != null; t = t.BaseType)
            if (t.Name is "ControllerBase" or "Controller" or "PageModel" && t.ContainingNamespace?.ToDisplayString().StartsWith("Microsoft.AspNetCore.Mvc", StringComparison.Ordinal) == true) return true;
        return false;
    }

    /// <summary>What an answer says, as written: "Invalid id", $"No order {id}", or the Message of new { Message = "…" }.</summary>
    static string? Said(IOperation? value)
    {
        value = Eval.Strip(value);
        if (value is IAnonymousObjectCreationOperation anon)
            value = anon.Initializers.OfType<ISimpleAssignmentOperation>()
                .FirstOrDefault(a => (a.Target as IPropertyReferenceOperation)?.Property.Name is "message" or "Message" or "error" or "Error" or "detail" or "Detail")?.Value is { } v ? Eval.Strip(v) : null;
        string? text = value is { ConstantValue: { HasValue: true, Value: string s } } ? s
            : value?.Syntax is CS.InterpolatedStringExpressionSyntax i
                ? string.Concat(i.Contents.Select(c => c is CS.InterpolatedStringTextSyntax t ? t.TextToken.ValueText : $"{{{((CS.InterpolationSyntax)c).Expression}}}"))
                : null;
        if (string.IsNullOrWhiteSpace(text) || !text.Any(char.IsLetter)) return null;
        text = Redact.Value(Regex.Replace(text.Trim(), @"\s+", " "));
        return text.Length > 100 ? text[..97] + "..." : text;
    }

    /// <summary>The condition of a ?: an answer is one side of: item is null ? NotFound() : Ok(item).</summary>
    static string? Choice(SyntaxNode at)
    {
        for (var n = at; n.Parent != null && n is not (CS.StatementSyntax or CS.MemberDeclarationSyntax or CS.AnonymousFunctionExpressionSyntax); n = n.Parent)
            if (n.Parent is CS.ConditionalExpressionSyntax p && n != p.Condition)
            {
                var t = Regex.Replace(p.Condition.ToString(), @"\s+", " ");
                return n == p.WhenTrue ? t : $"not ({t})";
            }
        return null;
    }

    /// <summary>An interface or base class of the application that marks rows deleted instead of removing them: ISoftDeletable, ISoftDeletedEntity.</summary>
    /// <summary>The exception a throw makes: new NotFoundException(...), also when a helper is called on it before it is thrown,
    /// as in new NotFoundException(...).Localized(...).</summary>
    static IObjectCreationOperation? MadeException(IOperation? thrown)
    {
        var at = Eval.Strip(thrown);
        for (var depth = 0; depth < 4 && at is IInvocationOperation i; depth++)
            at = Eval.Strip(i.Instance ?? (i.TargetMethod.IsExtensionMethod ? i.Arguments.FirstOrDefault()?.Value : null));
        if (at is not IObjectCreationOperation { Type: { } made } creation) return null;
        for (var b = made; b != null; b = b.BaseType) if (b.Name == "Exception" && b.ContainingNamespace?.ToDisplayString() == "System") return creation;
        return null;
    }

    /// <summary>The HTTP status an exception is made with: new RestException(HttpStatusCode.NotFound, ...) is 404.</summary>
    /// <summary>The condition of the if a throw sits in, within the same method: id == null, or not (a) on the else side.</summary>
    static string? Condition(SyntaxNode at)
    {
        for (var n = at; n.Parent != null && n is not (CS.MemberDeclarationSyntax or CS.AnonymousFunctionExpressionSyntax or CS.LocalFunctionStatementSyntax); n = n.Parent)
            if (n.Parent is CS.IfStatementSyntax p && n != p.Condition)
            {
                var t = Regex.Replace(p.Condition.ToString(), @"\s+", " ");
                return n == p.Statement ? t : $"not ({t})";
            }
        return null;
    }

    static string? StatusGiven(IObjectCreationOperation made) =>
        StatusIn(made.Arguments) ?? (made.Constructor is { } ctor && made.SemanticModel?.Compilation is { } c ? StatusOfConstructor(ctor, c, 0) : null);

    static string? StatusIn(IEnumerable<IArgumentOperation> args)
    {
        foreach (var a in args)
        {
            if (Eval.Strip(a.Value) is not { ConstantValue: { HasValue: true, Value: { } value } } v || value is string or bool) continue;
            var named = v.Type?.Name == "HttpStatusCode" || v is IFieldReferenceOperation { Field.ContainingType.Name: "StatusCodes" }
                || (a.Parameter?.Name.Contains("status", StringComparison.OrdinalIgnoreCase) ?? false);
            if (named && Convert.ToInt32(value) is var code && code is >= 400 and < 600) return code.ToString();
        }
        return null;
    }

    static readonly ConcurrentDictionary<string, string?> CtorStatus = new(StringComparer.Ordinal);

    /// <summary>The status an exception class of the repository gives itself: ForbiddenException(string message)
    /// : base(message, [], HttpStatusCode.Forbidden), or StatusCode = HttpStatusCode.NotFound in its constructor.</summary>
    static string? StatusOfConstructor(IMethodSymbol ctor, Compilation compilation, int depth)
    {
        if (depth > 3 || ctor.DeclaringSyntaxReferences.Length == 0) return null;
        var key = ctor.OriginalDefinition.ToDisplayString() + "|" + ctor.ContainingAssembly?.Name;
        if (CtorStatus.TryGetValue(key, out var known)) return known;
        string? found = null;
        foreach (var r in ctor.DeclaringSyntaxReferences)
        {
            if (r.GetSyntax() is not CS.ConstructorDeclarationSyntax decl) continue;
            // A class of another project: its tree is not in this compilation, so the code is read as written.
            if (!compilation.ContainsSyntaxTree(decl.SyntaxTree))
            {
                found = decl.Initializer?.ArgumentList.Arguments.Select(a => StatusWritten(a.Expression)).FirstOrDefault(x => x != null)
                    ?? decl.DescendantNodes().OfType<CS.AssignmentExpressionSyntax>()
                        .Where(a => a.Left.ToString().Contains("status", StringComparison.OrdinalIgnoreCase)).Select(a => StatusWritten(a.Right)).FirstOrDefault(x => x != null);
                if (found != null) break;
                continue;
            }
            var model = compilation.GetSemanticModel(decl.SyntaxTree);
            if (decl.Initializer != null && model.GetOperation(decl.Initializer) is { } init)
            {
                var call = init.DescendantsAndSelf().OfType<IInvocationOperation>().FirstOrDefault();
                if (call != null) found = StatusIn(call.Arguments) ?? StatusOfConstructor(call.TargetMethod, compilation, depth + 1);
            }
            if (found == null && (decl.Body ?? (SyntaxNode?)decl.ExpressionBody) is { } body && model.GetOperation(body) is { } ops)
                foreach (var set in ops.DescendantsAndSelf().OfType<ISimpleAssignmentOperation>())
                    if ((set.Target as IMemberReferenceOperation)?.Member.Name is { } p && p.Contains("status", StringComparison.OrdinalIgnoreCase)
                        && Eval.Strip(set.Value) is { ConstantValue: { HasValue: true, Value: { } value and not string and not bool } }
                        && Convert.ToInt32(value) is var code && code is >= 400 and < 600) { found = code.ToString(); break; }
        }
        CtorStatus[key] = found;
        return found;
    }

    /// <summary>HttpStatusCode.Forbidden, StatusCodes.Status404NotFound, (HttpStatusCode)409, as written.</summary>
    static string? StatusWritten(CS.ExpressionSyntax e)
    {
        var text = e.ToString().Replace(" ", "");
        var code = Regex.Match(text, @"^(?:System\.Net\.)?HttpStatusCode\.(\w+)$") is { Success: true } named && Enum.TryParse<System.Net.HttpStatusCode>(named.Groups[1].Value, out var c) ? (int)c
            : Regex.Match(text, @"^(?:\w+\.)*StatusCodes\.Status(\d{3})\w*$") is { Success: true } field ? int.Parse(field.Groups[1].Value)
            : Regex.Match(text, @"^\((?:System\.Net\.)?HttpStatusCode\)(\d{3})$") is { Success: true } cast ? int.Parse(cast.Groups[1].Value) : 0;
        return code is >= 400 and < 600 ? code.ToString() : null;
    }

    /// <summary>What the exception says, as written: new ForbiddenException("Only administrators can change user status.").
    /// Holes in an interpolated string keep their names: $"User {id} not found".</summary>
    static string? MessageGiven(IObjectCreationOperation made)
    {
        var arg = made.Arguments.FirstOrDefault(a => a.Parameter?.Name.Contains("message", StringComparison.OrdinalIgnoreCase) == true)
            ?? made.Arguments.FirstOrDefault(a => a.Parameter?.Type.SpecialType == SpecialType.System_String);
        if (arg == null || arg.ArgumentKind == ArgumentKind.DefaultValue) return null;
        var value = Eval.Strip(arg.Value);
        string? text = value is { ConstantValue: { HasValue: true, Value: string s } } ? s
            : value.Syntax is CS.InterpolatedStringExpressionSyntax i
                ? string.Concat(i.Contents.Select(c => c is CS.InterpolatedStringTextSyntax t ? t.TextToken.ValueText : $"{{{((CS.InterpolationSyntax)c).Expression}}}"))
                : null;
        if (string.IsNullOrWhiteSpace(text) || !text.Any(char.IsLetter)) return null;
        text = Redact.Value(Regex.Replace(text.Trim(), @"\s+", " "));
        return text.Length > 100 ? text[..97] + "..." : text;
    }

    /// <summary>The two row types of an EF Core relationship that ends in OnDelete(DeleteBehavior.Cascade or SetNull), and the key.
    /// A generic builder says them in its type; the model snapshot says them by name:
    /// modelBuilder.Entity("Ns.Comment", b => b.HasOne("Ns.Article", "Article").WithMany("Comments").HasForeignKey("ArticleId").OnDelete(...)).</summary>
    static (INamedTypeSymbol Principal, INamedTypeSymbol Dependent, string How, string? Key)? OnDeleteOf(IInvocationOperation i)
    {
        if (i.Arguments.FirstOrDefault() is not { } given || Eval.Strip(given.Value) is not IFieldReferenceOperation { Field: { ContainingType.Name: "DeleteBehavior", Name: var how } }
            || how is not ("Cascade" or "SetNull")) return null;
        var compilation = i.SemanticModel?.Compilation;
        INamedTypeSymbol? ByName(string? n) => n != null && n.Contains('.') ? compilation?.GetTypeByMetadataName(n) : null;
        INamedTypeSymbol? principal = null, dependent = null, hasOne = null, hasMany = null, keyed = null;
        if (i.Instance?.Type is INamedTypeSymbol { Name: "ReferenceCollectionBuilder" or "CollectionReferenceBuilder", TypeArguments: [INamedTypeSymbol p, INamedTypeSymbol d] }) (principal, dependent) = (p, d);
        var pair = i.Instance?.Type is INamedTypeSymbol { Name: "ReferenceReferenceBuilder", TypeArguments: [INamedTypeSymbol one, INamedTypeSymbol other] } ? (one, other) : default;
        var key = new List<string>();
        for (var r = Eval.Strip(i.Instance) as IInvocationOperation; r != null; r = Eval.Strip(r.Instance) as IInvocationOperation)
        {
            var words = r.Arguments.SelectMany(a => Eval.Strip(a.Value) is IArrayCreationOperation { Initializer: { } init } ? init.ElementValues.Select(Eval.Constant) : [Eval.Constant(a.Value)]).OfType<string>().ToList();
            switch (r.TargetMethod.Name)
            {
                case "HasForeignKey":
                    keyed = r.TargetMethod.TypeArguments is [INamedTypeSymbol k] ? k : ByName(words.FirstOrDefault());
                    key.AddRange(words.Where(w => !w.Contains('.')));
                    foreach (var a in r.Arguments)
                        if (Eval.Strip(a.Value) is IDelegateCreationOperation { Target: IAnonymousFunctionOperation f } && f.Body.Operations.LastOrDefault() is IReturnOperation { ReturnedValue: { } back })
                            key.AddRange(Eval.Strip(back) is IPropertyReferenceOperation pr ? [pr.Property.Name] : back.Descendants().OfType<IPropertyReferenceOperation>().Select(x => x.Property.Name));
                    break;
                case "HasOne": hasOne = ByName(words.FirstOrDefault()); break;
                case "HasMany": hasMany = ByName(words.FirstOrDefault()); break;
            }
        }
        if (principal == null && pair.one != null && keyed != null) (principal, dependent) = SymbolEqualityComparer.Default.Equals(keyed, pair.one) ? (pair.other, pair.one) : (pair.one, pair.other);
        if (principal == null)
        {
            // The snapshot: the entity the lambda configures.
            INamedTypeSymbol? self = null;
            for (var up = i.Parent; up != null && self == null; up = up.Parent)
                if (up is IInvocationOperation { TargetMethod.Name: "Entity" } e && e.Arguments.FirstOrDefault(a => a.Value.Type?.SpecialType == SpecialType.System_String) is { } named)
                    self = ByName(Eval.Constant(named.Value));
            if (self == null) return null;
            if (keyed != null) (principal, dependent) = SymbolEqualityComparer.Default.Equals(keyed, self) ? (hasOne ?? hasMany, self) : (self, keyed);
            else if (hasOne != null) (principal, dependent) = (hasOne, self);
            else if (hasMany != null) (principal, dependent) = (self, hasMany);
        }
        return principal != null && dependent != null ? (principal, dependent, how, key.Count > 0 ? string.Join(", ", key.Distinct()) : null) : null;
    }

    /// <summary>What a UserManager, SignInManager or RoleManager method does to the row: null when it is none of these.</summary>
    static (bool Writes, string? Op)? IdentityOp(string method) => method switch
    {
        "FindByIdAsync" or "FindByEmailAsync" or "FindByNameAsync" or "FindByLoginAsync" or "GetUserAsync" or "CheckPasswordAsync" or "PasswordSignInAsync"
            or "CheckPasswordSignInAsync" or "IsEmailConfirmedAsync" or "IsLockedOutAsync" or "RoleExistsAsync" or "ValidateSecurityStampAsync" => (false, null),
        "CreateAsync" => (true, "insert"),
        "DeleteAsync" => (true, "delete"),
        "UpdateAsync" or "ChangePasswordAsync" or "ResetPasswordAsync" or "AddPasswordAsync" or "RemovePasswordAsync" or "ConfirmEmailAsync" or "ChangeEmailAsync"
            or "SetEmailAsync" or "SetUserNameAsync" or "SetPhoneNumberAsync" or "ChangePhoneNumberAsync" or "SetLockoutEndDateAsync" or "SetLockoutEnabledAsync"
            or "AccessFailedAsync" or "ResetAccessFailedCountAsync" or "UpdateSecurityStampAsync" or "SetTwoFactorEnabledAsync" or "SetRoleNameAsync" => (true, "update"),
        _ => null,
    };

    static readonly HashSet<string> RuleWords = new(StringComparer.Ordinal)
        { "WithMessage", "WithErrorCode", "WithName", "WithState", "WithSeverity", "OverridePropertyName", "Cascade", "When", "WhenAsync", "Unless", "UnlessAsync", "DependentRules" };

    /// <summary>A FluentValidation rule as written: RuleFor(x => x.Article.Title).NotEmpty().MaximumLength(200) is "Article.Title: NotEmpty, MaximumLength(200)".</summary>
    static string? RuleText(IInvocationOperation ruleFor)
    {
        if (ruleFor.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit)?.Value.Syntax is not CS.LambdaExpressionSyntax { Body: CS.ExpressionSyntax body } lambda) return null;
        var self = lambda is CS.SimpleLambdaExpressionSyntax simple ? simple.Parameter.Identifier.ValueText : (lambda as CS.ParenthesizedLambdaExpressionSyntax)?.ParameterList.Parameters.FirstOrDefault()?.Identifier.ValueText;
        var path = body.ToString();
        if (self != null && path.StartsWith(self + ".", StringComparison.Ordinal)) path = path[(self.Length + 1)..];
        if (path.Length > 40 || path.Contains('(')) return null;
        var rules = new List<string>();
        IOperation at = ruleFor;
        for (var up = ruleFor.Parent; up != null && rules.Count < 6; up = up.Parent)
        {
            if (up is IArgumentOperation or IConversionOperation) continue;
            if (up is not IInvocationOperation next || Eval.Strip(next.Instance ?? (next.TargetMethod.IsExtensionMethod ? next.Arguments.FirstOrDefault()?.Value : null)) != at) break;
            at = next;
            if (RuleWords.Contains(next.TargetMethod.Name)) continue;
            var args = next.Arguments.Where(a => a.ArgumentKind == ArgumentKind.Explicit && !(next.TargetMethod.IsExtensionMethod && a.Parameter?.Ordinal == 0))
                .Select(a => Eval.Strip(a.Value) switch
                {
                    { ConstantValue: { HasValue: true, Value: int or long or double or decimal } c } => Convert.ToString(c.Value, System.Globalization.CultureInfo.InvariantCulture),
                    IObjectCreationOperation { Type: { } made } => made.Name,
                    _ => null,
                }).OfType<string>().ToList();
            rules.Add(next.TargetMethod.Name + (args.Count > 0 ? $"({string.Join(", ", args)})" : ""));
        }
        return rules.Count > 0 ? $"{path}: {string.Join(", ", rules)}" : null;
    }

    static bool SoftDeleted(ITypeSymbol? t) => t is INamedTypeSymbol { TypeKind: TypeKind.Interface or TypeKind.Class } n
        && System.Text.RegularExpressions.Regex.IsMatch(n.Name, "Soft_?Delet", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    // ---------------------------------------------------------------- caches

    static string? CacheStore(INamedTypeSymbol container) => container.Name switch
    {
        "IMemoryCache" or "MemoryCache" or "CacheExtensions" => "memory",
        "IDistributedCache" or "DistributedCacheExtensions" => "distributed",
        "HybridCache" or "HybridCacheExtensions" => "hybrid",
        _ => null,
    };

    /// <summary>What a call of a cache does with its key: GetOrCreate reads it and writes it when it is not there.</summary>
    static (bool Reads, bool Writes, bool Removes) CacheUse(string name) =>
        name.StartsWith("GetOrCreate", StringComparison.Ordinal) ? (true, true, false)
        : name.StartsWith("Get", StringComparison.Ordinal) || name == "TryGetValue" ? (true, false, false)
        : name.StartsWith("Set", StringComparison.Ordinal) || name == "CreateEntry" ? (false, true, false)
        : name.StartsWith("Remove", StringComparison.Ordinal) ? (false, true, true)
        : (false, false, false);

    /// <summary>A cache key as the code builds it, with {} for what is only known when it runs: "{}:{}", "items-{}-{}".
    /// A key made by a one-line method of the repository (CacheHelpers.GenerateBrandsCacheKey()) is read from that method.</summary>
    static string? CacheKey(IOperation? op, int depth = 0)
    {
        op = Eval.Strip(op);
        if (op == null || depth > 3) return null;
        var text = Eval.Plain(Eval.Text(op));
        if (text == null && op is ILocalReferenceOperation local) return CacheKey(Eval.Initializer(local.Local, op.SemanticModel), depth + 1);
        if (text == null && op is IInvocationOperation call)
        {
            if (call.TargetMethod.Name == "Format" && call.TargetMethod.ContainingType?.SpecialType == SpecialType.System_String)
                text = Eval.Plain(Eval.Text(Arg(call, "format")));
            else if (call.TargetMethod.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() is CS.MethodDeclarationSyntax m && call.SemanticModel != null &&
                     (m.ExpressionBody?.Expression ?? (m.Body?.Statements is [CS.ReturnStatementSyntax { Expression: { } returned }] ? returned : null)) is { } body)
            {
                try { return CacheKey(call.SemanticModel.Compilation.GetSemanticModel(body.SyntaxTree).GetOperation(body), depth + 1); }
                catch (ArgumentException) { return null; }
            }
        }
        if (string.IsNullOrEmpty(text)) return null;
        text = System.Text.RegularExpressions.Regex.Replace(text, @"\{[^{}]*\}", "{}");
        // A key that is only a parameter ({}) names nothing: a cache wrapper's own Set(key, value).
        if (!System.Text.RegularExpressions.Regex.IsMatch(text.Replace("{}", ""), @"[A-Za-z0-9]")) return null;
        return Redact.Value(text) == text ? text : null;
    }

    // ---------------------------------------------------------------- exceptions turned into responses

    /// <summary>A class whose job is to turn an exception into a response: middleware (Invoke or InvokeAsync
    /// with the HttpContext), an IExceptionHandler, an exception filter.</summary>
    static string? ExceptionHandlerKind(INamedTypeSymbol? type)
    {
        if (type == null) return null;
        if (type.AllInterfaces.Any(i => i.Name == "IExceptionHandler")) return "exception handler";
        if (type.AllInterfaces.Any(i => i.Name is "IExceptionFilter" or "IAsyncExceptionFilter")) return "exception filter";
        for (var b = type.BaseType; b != null; b = b.BaseType) if (b.Name == "ExceptionFilterAttribute") return "exception filter";
        if (type.AllInterfaces.Any(i => i.Name == "IMiddleware") ||
            type.GetMembers().OfType<IMethodSymbol>().Any(m => m.Name is "Invoke" or "InvokeAsync" && m.Parameters.FirstOrDefault()?.Type.Name == "HttpContext")) return "middleware";
        return null;
    }

    static bool IsException(ITypeSymbol? t)
    {
        for (var b = t; b != null; b = b.BaseType) if (b.Name == "Exception" && Ns(b) == "System") return true;
        return false;
    }

    /// <summary>A handler that checks for an exception type (`catch (DuplicateException)`, `ex is NotFoundException`)
    /// and, when it sets one there, the status code it answers with.</summary>
    static void Catches(ITypeSymbol? type, IOperation check, ISymbol owner, ConcurrentBag<Note> notes)
    {
        if (type is not INamedTypeSymbol caught || !IsException(caught)) return;
        if (ExceptionHandlerKind(owner.ContainingType) is not { } kind)
        {
            // An ordinary try/catch: the exception stops here when it was thrown inside the try and the catch does not throw again.
            if (check is ICatchClauseOperation { Parent: ITryOperation { Body: { } body } } clause)
            {
                var span = body.Syntax.GetLocation().GetLineSpan();
                var rethrows = clause.Handler.Descendants().Any(d => d is IThrowOperation);
                notes.Add(new Note("caught", owner, clause.Syntax.GetLocation(), caught.OriginalDefinition,
                                   Text: $"{span.StartLinePosition.Line + 1}-{span.EndLinePosition.Line + 1}", Flag: rethrows));
            }
            return;
        }
        // Where the answer for that exception is written: the catch block, the branch the check opens, the arm of a switch.
        IOperation? scope = check is ICatchClauseOperation cc ? cc.Handler : null;
        for (var up = check.Parent; scope == null && up != null; up = up.Parent)
            scope = up switch
            {
                IConditionalOperation c when c.Condition.Syntax.Span.Contains(check.Syntax.Span) => c.WhenTrue,
                ISwitchExpressionArmOperation arm => arm.Value,
                ISwitchCaseOperation section => section,
                IBlockOperation or IMethodBodyOperation => up,
                _ => null,
            };
        string? status = null;
        foreach (var op in scope?.DescendantsAndSelf() ?? [])
        {
            // context.Response.StatusCode = (int)HttpStatusCode.Conflict; Status = StatusCodes.Status409Conflict; StatusCode(409)
            var value = op switch
            {
                ISimpleAssignmentOperation { Target: IPropertyReferenceOperation { Property.Name: "StatusCode" or "Status" } } a => a.Value,
                IInvocationOperation { TargetMethod.Name: "StatusCode" or "Problem" or "ValidationProblem" } call => call.Arguments.FirstOrDefault(x => x.Parameter?.Name is "statusCode" or "code")?.Value,
                _ => null,
            };
            if (value?.ConstantValue is { HasValue: true, Value: int code }) { status = code.ToString(); break; }
        }
        notes.Add(new Note("catches", owner, check.Syntax.GetLocation(), caught.OriginalDefinition, Text: status, Extra: kind));
    }

    // ---------------------------------------------------------------- small helpers

    static string Ns(ISymbol? s) => s?.ContainingNamespace?.ToDisplayString() ?? "";

    /// <summary>What a call is made on, also when the method is an extension method.</summary>
    public static IOperation? Receiver(IInvocationOperation i) =>
        i.Instance ?? (i.TargetMethod is { IsExtensionMethod: true, ReducedFrom: null }
            ? i.Arguments.FirstOrDefault(a => a.Parameter?.Ordinal == 0)?.Value : null);

    static IOperation? Arg(IInvocationOperation i, params string[] names) => i.Arguments
        .FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter != null && names.Contains(a.Parameter.Name))?.Value;

    static ITypeSymbol? FirstGeneric(ITypeSymbol? type, params string[] names)
    {
        for (var b = type as INamedTypeSymbol; b != null; b = b.BaseType) if (names.Contains(b.Name) && b.TypeArguments.Length == 1) return b.TypeArguments[0];
        return null;
    }

    static bool Derives(ITypeSymbol? type, params string[] names)
    {
        for (var b = type; b != null; b = b.BaseType) if (names.Contains(b.Name)) return true;
        return false;
    }

    static bool IsConfiguration(ITypeSymbol? t) =>
        t != null && ((t.Name is "IConfiguration" or "IConfigurationSection" or "IConfigurationRoot" or "ConfigurationManager" or "IConfigurationManager" or "ConfigurationSection" or "ConfigurationRoot"
                       && Ns(t).StartsWith("Microsoft.Extensions.Configuration", StringComparison.Ordinal))
                      // a host's own configuration class (WebAssemblyHostConfiguration of Blazor WebAssembly)
                      || t.AllInterfaces.Any(i => i.Name == "IConfiguration" && Ns(i).StartsWith("Microsoft.Extensions.Configuration", StringComparison.Ordinal)));

    static bool IsSection(ITypeSymbol t) =>
        t.Name == "IConfigurationSection" || t.AllInterfaces.Any(i => i.Name == "IConfigurationSection" && Ns(i).StartsWith("Microsoft.Extensions.Configuration", StringComparison.Ordinal));

    /// <summary>The config section an expression stands for: `config.GetSection("A").GetSection("B")` is "A:B",
    /// the configuration itself is "". Null when it is not known.</summary>
    public static string? Section(IOperation? op, int depth = 0)
    {
        op = Eval.Strip(op);
        if (op == null || depth > 6) return null;
        switch (op)
        {
            case IInvocationOperation { TargetMethod.Name: "GetSection" or "GetRequiredSection" } i when IsConfiguration(Receiver(i)?.Type) || IsConfiguration(i.Type):
                var key = Eval.Constant(Arg(i, "key"));
                var before = Section(Receiver(i), depth + 1);
                return key == null || before == null ? null : before.Length == 0 ? key : before + ":" + key;
            case ILocalReferenceOperation local when IsConfiguration(local.Type) && Eval.Initializer(local.Local, op.SemanticModel) is { } init:
                return Section(init, depth + 1);
            default:
                // The application's whole configuration, however it got here (a field, a parameter, builder.Configuration).
                return IsConfiguration(op.Type) && !IsSection(op.Type!) ? "" : null;
        }
    }

    static string Join(string section, string key) => section.Length == 0 ? key : section + ":" + key;

    static readonly Regex Lifetime = new("^(Try)?Add(Keyed)?(Singleton|Scoped|Transient)$", RegexOptions.Compiled);

    public const string NewRow = "new and empty";

    static bool IsCollection(ITypeSymbol? t) =>
        t is IArrayTypeSymbol || (t is { SpecialType: not SpecialType.System_String } && (t.Name == "IEnumerable" || t.AllInterfaces.Any(x => x.Name == "IEnumerable")));

    /// <summary>A row made in this method, given nothing that could hold child rows, and not touched before it is
    /// saved: `var basket = new Basket(userId); await repository.AddAsync(basket);`.</summary>
    static bool NewAndEmpty(IOperation? given)
    {
        given = Eval.Strip(given);
        var made = given as IObjectCreationOperation;
        ILocalSymbol? local = null;
        if (given is ILocalReferenceOperation l)
        {
            local = l.Local;
            made = Eval.Strip(Eval.Initializer(l.Local, given.SemanticModel)) as IObjectCreationOperation;
            // t = new Tag { ... } just before, after t was looked up and not found: the row saved is the new one.
            var top = given;
            while (top.Parent != null) top = top.Parent;
            if (top.Descendants().OfType<ISimpleAssignmentOperation>()
                    .Where(a => a.Target is ILocalReferenceOperation t && SymbolEqualityComparer.Default.Equals(t.Local, l.Local) && a.Syntax.SpanStart < given.Syntax.SpanStart)
                    .MaxBy(a => a.Syntax.SpanStart) is { } last)
                made = Eval.Strip(last.Value) as IObjectCreationOperation;
        }
        if (made == null || made.Arguments.Any(a => IsCollection(a.Value.Type))) return false;
        if (made.Initializer?.Initializers.Any(x => x is not ISimpleAssignmentOperation { Target.Type: var set } || IsCollection(set)) == true) return false;
        if (local == null) return true;
        var root = given!;
        while (root.Parent != null) root = root.Parent;
        // What is done with it after the last SaveChanges (return new ArticleEnvelope(article)) is not saved.
        var lastSave = root.Descendants().OfType<IInvocationOperation>().Where(s => s.TargetMethod.Name.StartsWith("SaveChanges", StringComparison.Ordinal))
            .Select(s => s.Syntax.SpanStart).DefaultIfEmpty(int.MaxValue).Max();
        // Before the row was made, nothing was done to it.
        var madeAt = made.Syntax.SpanStart;
        foreach (var use in root.Descendants().OfType<ILocalReferenceOperation>().Where(r => SymbolEqualityComparer.Default.Equals(r.Local, local) && !ReferenceEquals(r, given) && r.Syntax.SpanStart < lastSave && r.Syntax.SpanStart > madeAt))
        {
            // A method called on it (basket.AddItem), a collection of it reached (basket.Items.Add), or handed to something else.
            if (use.Parent is IInvocationOperation { Instance: var on } && ReferenceEquals(on, use)) return false;
            if (use.Parent is IPropertyReferenceOperation p && IsCollection(p.Type)) return false;
            // Handed to code of the application or of a data library; a list of the framework (tags.Add(tag)) changes nothing in it.
            if (use.Parent is IArgumentOperation { Parent: var call } && !(call is IInvocationOperation { TargetMethod.ContainingNamespace: var ns } && (ns?.ToDisplayString() ?? "").StartsWith("System", StringComparison.Ordinal))) return false;
            if (use.Parent is ISimpleAssignmentOperation assigned && ReferenceEquals(assigned.Target, use)) return false;
        }
        return true;
    }

    public const string Holds = "holds";

    /// <summary>The collections of a saved row the code fills: set or added to where the row is made, in the method
    /// that makes it (BaseItemMapper.Map), or in this method before the save. Null when that cannot be told: the row
    /// came from elsewhere, or other code of the application was given it.</summary>
    static List<string>? Filled(IOperation? given)
    {
        given = Eval.Strip(given);
        if (given?.Type is not INamedTypeSymbol rowType || given.SemanticModel is not { } model) return null;
        var lists = new HashSet<string>(StringComparer.Ordinal);
        for (var b = rowType; b != null && b.SpecialType != SpecialType.System_Object; b = b.BaseType)
            foreach (var p in b.GetMembers().OfType<IPropertySymbol>()) if (!p.IsStatic && IsCollection(p.Type)) lists.Add(p.Name);
        if (lists.Count == 0) return null;
        var filled = new SortedSet<string>(StringComparer.Ordinal);
        bool Row(ITypeSymbol? t) { for (var b = t; b != null; b = b.BaseType) if (SymbolEqualityComparer.Default.Equals(b.OriginalDefinition, rowType.OriginalDefinition)) return true; return false; }
        // What is done to rows of this type in a body: false when other code of the application is given one.
        bool Scan(IOperation body, Func<IOperation, bool> mine)
        {
            foreach (var op in body.Descendants())
            {
                if (op is IPropertyReferenceOperation { Instance: { } on } p && lists.Contains(p.Property.Name) && mine(on)
                    && (p.Parent is ISimpleAssignmentOperation a && ReferenceEquals(a.Target, p) || p.Parent is ICompoundAssignmentOperation or ICoalesceAssignmentOperation
                        || p.Parent is IInvocationOperation { Instance: var i } && ReferenceEquals(i, p) || p.Parent is IArgumentOperation))
                    filled.Add(p.Property.Name);
                if (op is IObjectCreationOperation o && Row(o.Type))
                {
                    if (o.Arguments.Any(x => IsCollection(x.Value.Type))) return false;
                    foreach (var x in o.Initializer?.Initializers ?? [])
                        if (((x as ISimpleAssignmentOperation)?.Target ?? (x as IMemberInitializerOperation)?.InitializedMember) is IPropertyReferenceOperation set && lists.Contains(set.Property.Name))
                            filled.Add(set.Property.Name);
                }
                if (op is IArgumentOperation { Value: var v, Parent: IInvocationOperation call } && mine(Eval.Strip(v)) && !Saves(call.TargetMethod) && call.TargetMethod.Locations.Any(l => l.IsInSource)) return false;
                // A method of the row (basket.AddItem(...)) may fill any of them.
                if (op is IInvocationOperation { Instance: { } self } && mine(Eval.Strip(self))) return false;
            }
            return true;
        }
        IOperation? made = given;
        if (given is ILocalReferenceOperation l)
        {
            var root = given;
            while (root.Parent != null) root = root.Parent;
            bool Local(IOperation op) => op is ILocalReferenceOperation r && SymbolEqualityComparer.Default.Equals(r.Local, l.Local) && r.Syntax.SpanStart < given.Syntax.SpanStart;
            if (!Scan(root, Local)) return null;
            made = Eval.Strip(Eval.Initializer(l.Local, model));
        }
        switch (made)
        {
            case IObjectCreationOperation:
                break;
            case IInvocationOperation call when Row(call.TargetMethod.ReturnType):
                var m = (call.TargetMethod.ReducedFrom ?? call.TargetMethod).OriginalDefinition;
                if (m.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() is not { } syntax || !model.Compilation.ContainsSyntaxTree(syntax.SyntaxTree)) return null;
                if (model.Compilation.GetSemanticModel(syntax.SyntaxTree).GetOperation(syntax) is not { } body || !Scan(body, op => Row(op.Type))) return null;
                break;
            default:
                return null;
        }
        return [Holds, .. filled];
    }

    /// <summary>A save of Entity Framework or a repository: handing a row to it is the save itself.</summary>
    static bool Saves(IMethodSymbol m) => Writes(m.Name) && (m.ContainingType?.Name is "DbSet" or "DbContext" || m.ContainingType?.AllInterfaces.Any(i => i.Name.Contains("Repository", StringComparison.Ordinal)) == true || m.ContainingType?.Name.Contains("Repository", StringComparison.Ordinal) == true);

    static bool IsType(ITypeSymbol? t) => t is INamedTypeSymbol { TypeKind: not TypeKind.Error, IsAnonymousType: false, SpecialType: SpecialType.None };

    /// <summary>The type a factory hands out: `sp => new Foo(...)`, `sp => sp.GetRequiredService&lt;Foo&gt;()`.</summary>
    static ITypeSymbol? Produced(IOperation? factory)
    {
        if (factory == null) return null;
        foreach (var op in factory.DescendantsAndSelf())
        {
            if (op is not IReturnOperation { ReturnedValue: { } value }) continue;
            var v = Eval.Strip(value);
            if (v is IObjectCreationOperation { Type: { } created } && IsType(created)) return created;
            if (v is IInvocationOperation { TargetMethod: { Name: "GetRequiredService" or "GetService", TypeArguments: [var asked] } } && IsType(asked)) return asked;
        }
        return null;
    }

    /// <summary>Whether a method called on a set of rows changes the table: Add, Remove, Update, Attach, ExecuteDelete, ExecuteUpdate.</summary>
    /// <summary>Whether this expression is the start of a query the database itself deletes or updates: db.Items.Where(...).ExecuteDeleteAsync().</summary>
    static bool ChangedInDatabase(SyntaxNode n)
    {
        for (var x = n.Parent; x != null; x = x.Parent)
        {
            var kind = x.GetType().Name;
            if (kind == "MemberAccessExpressionSyntax")
            {
                var called = x.ChildNodes().Last().ToString();
                if (called.StartsWith("ExecuteDelete", StringComparison.Ordinal) || called.StartsWith("ExecuteUpdate", StringComparison.Ordinal)) return true;
                continue;
            }
            if (kind is "InvocationExpressionSyntax" or "AwaitExpressionSyntax" or "ParenthesizedExpressionSyntax") continue;
            return false;
        }
        return false;
    }

    static bool Writes(string name) =>
        name.StartsWith("Add", StringComparison.Ordinal) || name.StartsWith("Remove", StringComparison.Ordinal) || name.StartsWith("Update", StringComparison.Ordinal) ||
        name.StartsWith("Attach", StringComparison.Ordinal) || name.StartsWith("ExecuteDelete", StringComparison.Ordinal) || name.StartsWith("ExecuteUpdate", StringComparison.Ordinal);

    static ITypeSymbol? TypeOf(IOperation? op) => Eval.Strip(op) is ITypeOfOperation t ? t.TypeOperand : null;

    // ---------------------------------------------------------------- calls

    /// <summary>A stand-in made by a mocking library for a type: Substitute.For&lt;T&gt;() (NSubstitute), new Mock&lt;T&gt;() and
    /// Mock.Of&lt;T&gt;() (Moq), A.Fake&lt;T&gt;() (FakeItEasy), of an interface or an abstract class. The code of what implements T does not run through it.</summary>
    static void Mock(IOperation op, ISymbol owner, ConcurrentBag<Note> notes)
    {
        var (type, lib) = op switch
        {
            IInvocationOperation { TargetMethod: { IsGenericMethod: true, TypeArguments: [var a, ..], ContainingType: { } on } m } =>
                (on.Name, m.Name) switch
                {
                    ("Substitute", "For") => (a, "NSubstitute"),
                    ("A", "Fake") => (a, "FakeItEasy"),
                    ("Mock", "Of") or ("MockRepository", "Create" or "Of") => (a, "Moq"),
                    _ => (null, ""),
                },
            IObjectCreationOperation { Type: INamedTypeSymbol { Name: "Mock", TypeArguments: [var a] } } => (a, "Moq"),
            _ => ((ITypeSymbol?)null, ""),
        };
        // Only an interface or an abstract class: of a concrete class the members that are not virtual still run, so it is
        // not said to be replaced (nor is Substitute.ForPartsOf, which keeps the real code by design).
        if (type is INamedTypeSymbol { TypeKind: not TypeKind.Error } mocked && (mocked.TypeKind == TypeKind.Interface || mocked.IsAbstract)) notes.Add(new Note("mock", owner, op.Syntax.GetLocation(), mocked, Text: lib));
    }

    static void Invocation(IInvocationOperation i, ISymbol owner, ConcurrentBag<Note> notes, ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> missed)
    {
        var target = i.TargetMethod.ReducedFrom ?? i.TargetMethod;
        var name = target.Name;
        if (target.ContainingType is not { } container) return;
        var ns = Ns(container);
        var loc = i.Syntax.GetLocation();
        var types = i.TargetMethod.TypeArguments;
        void Add(string kind, ISymbol? a = null, ISymbol? b = null, string? text = null, string? extra = null, bool flag = false, int index = -1, List<string>? more = null) =>
            notes.Add(new Note(kind, owner, loc, a, b, text, extra, flag, index, more));
        // The row a save is given, when it was made just before with nothing in its collections: its child rows are not saved with it.
        // Otherwise the collections the code fills, when it can be told: only those are saved with it.
        List<string>? Fresh()
        {
            var given = i.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && !(i.TargetMethod.IsExtensionMethod && i.Instance == null && a.Parameter?.Ordinal == 0))?.Value;
            return NewAndEmpty(given) ? [NewRow] : Filled(given);
        }

        Relay(i, target, owner, notes);
        TextArguments(i.Arguments, target, owner, i.Syntax.GetLocation(), notes);
        // ChangeTracker.Entries<ISoftDeletable>(), query.OfType<ISoftDeletedEntity>()
        foreach (var softType in types.Where(SoftDeleted)) Add("soft-delete", softType.OriginalDefinition);
        // repository.DeleteAsync(cipher) on IRepository<Cipher, Guid>: which type the generic code runs for here.
        if (container is { IsGenericType: true } closed && closed.TypeArguments.All(a => a is not ITypeParameterSymbol) && target.OriginalDefinition.Locations.Any(l => l.IsInSource))
            Add("generic-call", target.OriginalDefinition, more: closed.TypeArguments.Select(a => a.Name).ToList());

        // ---- a cache: the key a value is kept under, so the place that writes it and the place that reads it meet
        if (ns.StartsWith("Microsoft.Extensions.Caching", StringComparison.Ordinal) && CacheStore(container) is { } store && CacheUse(name) is var (reads, writes, removes) && (reads || writes))
            if (CacheKey(Arg(i, "key")) is { } cacheKey)
                notes.Add(new Note("cache", owner, loc, Text: cacheKey, Extra: store, Flag: removes, Index: (reads ? 1 : 0) + (writes ? 2 : 0)));
            else missed.Add((loc, "cache key not known while reading: worked out when the program runs", owner));

        // ---- the same policy set another way: `AddAuthorizationBuilder().SetFallbackPolicy(...)`, or [Authorize] on every controller by a filter
        if (name == "SetFallbackPolicy" && container.Name == "AuthorizationBuilder")
            Add("fallback-policy", text: PolicyText(i.Arguments.FirstOrDefault()?.Value));
        if (name == "Add" && container.Name == "FilterCollection" && Eval.Strip(i.Arguments.FirstOrDefault()?.Value) is IObjectCreationOperation { Type.Name: "AuthorizeFilter" } filter)
            Add("fallback-policy", text: PolicyText(filter.Arguments.FirstOrDefault()?.Value) ?? "[Authorize]", extra: "filter");

        // ---- an authentication scheme and what checks it: AddScheme<ApiKeyOptions, ApiKeyHandler>("API", ...), also in a helper handed the
        // name (AddApiKey("API", o => o.HeaderName = "X-Api-Key")); AddJwtBearer and AddCookie by their handlers.
        if (container.Name == "AuthenticationBuilder" && ns.StartsWith("Microsoft.AspNetCore.Authentication", StringComparison.Ordinal)
            && (name == "AddScheme" && types.Length == 2 ? types[1].Name : name == "AddJwtBearer" ? "JwtBearerHandler" : name == "AddCookie" ? "CookieAuthenticationHandler" : null) is { } handler)
        {
            var given = i.Arguments.FirstOrDefault(a => a.Parameter?.Name == "authenticationScheme" && a.ArgumentKind == ArgumentKind.Explicit)?.Value;
            var scheme = given == null ? (name == "AddJwtBearer" ? "Bearer" : name == "AddCookie" ? "Cookies" : null) : Eval.Constant(given);
            if (scheme != null) Add("auth-scheme", text: scheme, extra: handler, more: HeaderIn(i.Arguments) is { } h ? [h] : null);
            else if (Eval.Strip(given) is IParameterReferenceOperation p && owner is IMethodSymbol)
                Add("auth-scheme-helper", owner.OriginalDefinition, text: p.Parameter.Name, extra: handler);
        }
        if (i.TargetMethod.ReturnType.Name == "AuthenticationBuilder" && target.Locations.Any(l => l.IsInSource))
            Add("auth-scheme-call", target.OriginalDefinition, extra: HeaderIn(i.Arguments),
                more: i.Arguments.Where(a => a.Parameter != null && Eval.Constant(a.Value) is not null).Select(a => $"{a.Parameter!.Name}={Eval.Constant(a.Value)}").ToList());

        // ---- a handler registered for a message on a bus: bus.AddSubscription<OrderPaid, OrderPaidHandler>(), x.AddConsumer<OrderPaidConsumer>().
        // The place is the call itself, not the start of the statement: in a chain of registrations each has its own line.
        foreach (var (subscriber, heard) in Subscribed(name, types))
            notes.Add(new Note("subscribe", owner, CallName(i.Syntax) ?? loc, subscriber.OriginalDefinition, heard, Extra: name, More: When(i.Syntax)));

        // ---- a request handed to a mediator: the class that handles it is found once every project is read
        if (Dispatch.Sender(container, name) is { } mediator &&
            i.Arguments.Where(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter != null && a.Parameter.Type.Name != "CancellationToken")
                .Skip(i.Instance == null && target.IsExtensionMethod ? 1 : 0).FirstOrDefault()?.Value is { } handed &&
            Eval.Strip(handed)?.Type is { TypeKind: not TypeKind.Error } request)
            Add("dispatch", request, text: mediator, flag: name is "Send" or "SendAsync", extra: name); // a request sent, not a notification published

        // ---- dependency injection
        if (ns.StartsWith("Microsoft.Extensions.DependencyInjection", StringComparison.Ordinal) || ns.StartsWith("Microsoft.Extensions.Hosting", StringComparison.Ordinal))
        {
            string? lifetime = Lifetime.Match(name) is { Success: true } m ? m.Groups[3].Value.ToLowerInvariant()
                : name == "AddHostedService" ? "hosted service"
                : name is "AddDbContext" or "AddDbContextPool" or "AddDbContextFactory" or "AddPooledDbContextFactory" ? "scoped"
                : name == "AddHttpClient" && types.Length > 0 ? "transient" : null;
            if (lifetime != null)
            {
                ITypeSymbol? service = null, impl = null;
                string? how = null;
                if (types.Length >= 2) { service = types[0]; impl = types[1]; }
                else if (types.Length == 1)
                {
                    service = types[0];
                    var given = Arg(i, "implementationFactory", "implementationInstance");
                    impl = given == null ? service
                        : Eval.Strip(given) is { Type: { } instance } direct && direct is not IAnonymousFunctionOperation and not IDelegateCreationOperation && IsType(instance) ? instance
                        : Produced(given);
                    if (impl == null) { impl = service; how = "built by a factory in the code"; }
                }
                else
                {
                    service = TypeOf(Arg(i, "serviceType", "service"));
                    impl = TypeOf(Arg(i, "implementationType")) ?? Produced(Arg(i, "implementationFactory")) ?? service;
                }
                // AddKeyedSingleton<ICache, RedisCache>("redis"): the key it is asked for with; TryAdd…: only if nothing was registered before it.
                var keyed = Lifetime.Match(name) is { Success: true } lm && lm.Groups[2].Success ? Eval.Constant(Arg(i, "serviceKey")) ?? "?" : null;
                if (IsType(service) && IsType(impl)) notes.Add(new Note("register", owner, loc, impl!.OriginalDefinition, service!.OriginalDefinition, lifetime, how, Flag: name.StartsWith("TryAdd", StringComparison.Ordinal), More: When(i.Syntax), Key: keyed));                // services.AddTransient(typeof(IPipelineBehavior<,>), typeof(LoggingBehavior<,>)) read without MediatR's package: the class is still named.
                else if (service is INamedTypeSymbol { TypeKind: TypeKind.Error, Name: "IPipelineBehavior" } && IsType(impl) && Behaviour(impl))
                    Add("behaviour-register", impl!.OriginalDefinition, text: lifetime, extra: name, more: When(i.Syntax));
            }
            // MediatR: cfg.AddOpenBehavior(typeof(LoggingBehavior<,>)), cfg.AddBehavior<IPipelineBehavior<Ping, Pong>, PingBehavior>().
            if (name is "AddOpenBehavior" or "AddBehavior" && container.Name == "MediatRServiceConfiguration"
                && types.Concat(i.Arguments.Select(a => TypeOf(a.Value)).OfType<ITypeSymbol>()).LastOrDefault(t => IsType(t) && Behaviour(t)) is INamedTypeSymbol wraps)
            {
                var life = i.Arguments.FirstOrDefault(a => a.Parameter?.Type.Name == "ServiceLifetime");
                var lives = life == null || life.ArgumentKind != ArgumentKind.Explicit ? "transient"
                    : Eval.Strip(life.Value) is IFieldReferenceOperation { Field.Name: var given } ? given.ToLowerInvariant() : "not read from the code";
                Add("behaviour-register", wraps.OriginalDefinition, wraps.OriginalDefinition.AllInterfaces.First(x => x.Name == "IPipelineBehavior").OriginalDefinition, text: lives, extra: name, more: When(i.Syntax));
            }
            if (name == "AddHttpClient" && types.Length > 0) BaseAddress(i, types, owner, notes);
            if (name == "Configure" && types.Length == 1 && i.Arguments.Select(a => Section(a.Value)).FirstOrDefault(s => s is { Length: > 0 }) is { } bound)
                Add("config-bind", types[0], text: bound);
            if (name == "BindConfiguration" && Receiver(i)?.Type is INamedTypeSymbol { TypeArguments: [var optionsType] } && Eval.Constant(Arg(i, "configSectionPath")) is { } path)
                Add("config-bind", optionsType, text: path);
            if (name == "Bind" && Receiver(i)?.Type is INamedTypeSymbol { Name: "OptionsBuilder", TypeArguments: [var built] } &&
                i.Arguments.Select(a => Section(a.Value)).FirstOrDefault(s => s is { Length: > 0 }) is { } from)
                Add("config-bind", built, text: from);
        }
        if (name == "ConfigureHttpClient" || (name == "AddRefitClient" && types.Length == 1))
        {
            // services.AddRefitClient<IApi>().ConfigureHttpClient(c => c.BaseAddress = ...)
            for (IOperation? r = i; r is IInvocationOperation chain; r = Eval.Strip(Receiver(chain)))
                if (chain.TargetMethod.Name is "AddRefitClient" or "AddHttpClient" && chain.TargetMethod.TypeArguments.Length > 0)
                {
                    if (name == "ConfigureHttpClient") BaseAddress(i, chain.TargetMethod.TypeArguments, owner, notes);
                    break;
                }
        }
        if (target.ContainingAssembly?.Name == "Scrutor" && name == "Scan") missed.Add((loc, Scanned, owner));
        if (ns.StartsWith("Autofac", StringComparison.Ordinal))
        {
            if (name == "RegisterAssemblyTypes") missed.Add((loc, Scanned, owner));
            else if (name == "RegisterType" && (types.FirstOrDefault() ?? TypeOf(i.Arguments.LastOrDefault()?.Value)) is { } registered && IsType(registered))
                Autofac(i, registered, owner, notes);
        }

        // ---- configuration
        if (IsConfiguration(Receiver(i)?.Type) || (ns.StartsWith("Microsoft.Extensions.Configuration", StringComparison.Ordinal) && IsConfiguration(i.Arguments.FirstOrDefault()?.Value.Type)))
        {
            var section = Section(Receiver(i));
            if (name is "GetSection" or "GetRequiredSection" && Section(i) is { Length: > 0 } whole) Add("config-read", text: whole, flag: true);
            else if (name is "GetValue" && section != null && Eval.Constant(Arg(i, "key")) is { } key) Add("config-read", text: Join(section, key));
            else if (name == "GetConnectionString" && Eval.Constant(Arg(i, "name")) is { } conn) Add("config-read", text: "ConnectionStrings:" + conn);
            else if (name is "Get" or "Bind" && section is { Length: > 0 })
            {
                var bound = types.FirstOrDefault() ?? Eval.Strip(Arg(i, "instance"))?.Type ?? TypeOf(Arg(i, "type"));
                if (IsType(bound)) Add("config-bind", bound, text: section);
            }
        }
        else if (name == "GetEnvironmentVariable" && container.Name == "Environment" && ns == "System" && Eval.Constant(Arg(i, "variable")) is { } variable)
            Add("config-read", text: variable.Replace("__", ":"), extra: "environment variable");

        // ---- database
        // modelBuilder.HasDefaultSchema("ordering") in a context's own code: the schema of its tables that name none.
        if (name == "HasDefaultSchema" && Derives(owner.ContainingType, "DbContext", "IdentityDbContext") && Eval.Constant(i.Arguments.FirstOrDefault(a => a.Parameter?.Type.SpecialType == SpecialType.System_String)?.Value ?? Arg(i, "schema")) is { Length: > 0 } defaultSchema)
            Add("default-schema", owner.ContainingType, text: defaultSchema);
        // builder.Property("_alias").HasColumnName("Alias"): a column the model configuration names.
        if (name == "Property" && ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) && i.Syntax is CS.InvocationExpressionSyntax propertyCall && i.SemanticModel != null
            && FirstGeneric(Receiver(i)?.Type, "EntityTypeBuilder") is { } configured && IsType(configured))
            Column(propertyCall, configured, i.SemanticModel, owner, notes);
        if (name == "ToTable" && (ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) || ns.StartsWith("System.Data.Entity", StringComparison.Ordinal)))
        {
            var builder = Receiver(i)?.Type as INamedTypeSymbol;
            if (Eval.Strip(Receiver(i)) is null or IInstanceReferenceOperation) builder = owner.ContainingType ?? owner as INamedTypeSymbol;
            ITypeSymbol? mapped = null;
            for (var b = builder; b != null && mapped == null; b = b.BaseType)
                if (b.TypeArguments.Length == 1 && b.Name is "EntityTypeBuilder" or "EntityTypeConfiguration" or "OwnedNavigationBuilder") mapped = b.TypeArguments[0];
            if (IsType(mapped) && Eval.Constant(Arg(i, "name", "tableName")) is { } table) Add("to-table", mapped, text: table, extra: Eval.Constant(Arg(i, "schema", "schemaName")));
        }
        // A table map of another kind: Radarr's `Mapper.Entity<Movie>("Movies")`, linq2db's `Entity<Person>().HasTableName("People")`,
        // Dapper.FluentMap's `ToTable("movies")` in an EntityMap<Movie>.
        else if (name == "Entity" && types is [INamedTypeSymbol entity] && entity.Locations.Any(l => l.IsInSource) && !ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal)
                 && !ns.StartsWith("System.Data.Entity", StringComparison.Ordinal) && i.Arguments.FirstOrDefault(a => a.Parameter?.Type.SpecialType == SpecialType.System_String)?.Value is { } entityTable
                 && Eval.Constant(entityTable) is { Length: > 0 } entityName)
            Add("to-table", entity, text: entityName);
        else if (name is "HasTableName" or "TableName" or "ToTable" && Receiver(i)?.Type is INamedTypeSymbol { TypeArguments: [INamedTypeSymbol held] } && held.Locations.Any(l => l.IsInSource)
                 && i.Arguments.FirstOrDefault(a => a.Parameter?.Type.SpecialType == SpecialType.System_String)?.Value is { } heldTable && Eval.Constant(heldTable) is { Length: > 0 } heldName)
            Add("to-table", held, text: heldName);
        else if (name == "ToTable" && ns.StartsWith("Dapper", StringComparison.Ordinal) && Eval.Strip(Receiver(i)) is null or IInstanceReferenceOperation
                 && FirstGeneric(owner.ContainingType, "EntityMap", "DommelEntityMap") is INamedTypeSymbol fluentRow && Eval.Constant(i.Arguments.FirstOrDefault()?.Value) is { Length: > 0 } fluentName)
            Add("to-table", fluentRow, text: fluentName);
        if (name == "OnDelete" && ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) && OnDeleteOf(i) is var (deletedWith, deletedRow, onDelete, foreignKey))
            Add("on-delete", deletedWith, deletedRow, text: onDelete, extra: foreignKey);
        // FluentValidation: RuleFor(x => x.Email).NotEmpty().EmailAddress() in a validator of the request.
        if (name is "RuleFor" or "RuleForEach" && ns.StartsWith("FluentValidation", StringComparison.Ordinal) && container is { Name: "AbstractValidator", TypeArguments: [INamedTypeSymbol validated] }
            && validated.Locations.Any(l => l.IsInSource) && RuleText(i) is { } rule)
            Add("validation-rule", validated, text: rule);
        // ASP.NET Identity: UserManager<AppUser>.FindByEmailAsync reads the user's row, UpdateAsync changes it.
        if (ns == "Microsoft.AspNetCore.Identity" && container is { Name: "UserManager" or "SignInManager" or "RoleManager", TypeArguments: [INamedTypeSymbol identityRow] }
            && identityRow.Locations.Any(l => l.IsInSource) && IdentityOp(name) is var (identityWrites, identityOp))
            Add("identity-use", identityRow, flag: identityWrites, text: identityOp, extra: $"{container.Name}.{name}", more: [container.Name == "RoleManager" ? "AspNetRoles" : "AspNetUsers"]);
        var on = Eval.Strip(Receiver(i))?.Type as INamedTypeSymbol;
        if (on is { Name: "DbSet" or "IDbSet", TypeArguments: [var row] } && IsType(row))
        {
            if (Writes(name) || !ChangedInDatabase(i.Syntax)) Add("table-use", row, flag: Writes(name), extra: name, more: Writes(name) ? Fresh() : null);
        }
        else if (on != null && Derives(on, "DbContext"))
        {
            // `public DbSet<Order> Orders => Set<Order>();` declares the table's property: reading the table is what its users do.
            if (name == "Set" && types.Length == 1 && IsType(types[0]) && owner is not IPropertySymbol { Type.Name: "DbSet" }) Add("table-use", types[0], extra: "Set");
            else if (name is "Add" or "AddAsync" or "Remove" or "Update" or "Attach" && Eval.Strip(i.Arguments.FirstOrDefault()?.Value)?.Type is { } changed && IsType(changed))
                Add("table-use", changed, flag: true, extra: name, more: Fresh());
            // `context.FindAsync<ClientRequest>(id)`: the row with that key is read from the table of the class named.
            else if (name is "Find" or "FindAsync" && types.Length == 1 && IsType(types[0])) Add("table-use", types[0], extra: name);
        }
        // db.UserData.Where(...).ExecuteDeleteAsync(), also through a local: the rows of the query are deleted or changed in the database.
        else if ((name.StartsWith("ExecuteDelete", StringComparison.Ordinal) || name.StartsWith("ExecuteUpdate", StringComparison.Ordinal)) && ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal)
                 && (on is { Name: "IQueryable", TypeArguments: [var one] } ? one : on?.AllInterfaces.FirstOrDefault(x => x is { Name: "IQueryable", TypeArguments: [_] })?.TypeArguments[0]) is { } queried && IsType(queried))
            Add("table-use", queried, flag: true, extra: name);
        // A repository of one entity: `IRepository<Basket>.AddAsync(basket)`, or one it inherits (`IMovieRepository : IBasicRepository<Movie>`).
        // The table is the entity's, when it has one.
        else if ((on is { TypeArguments: [_] } ? on : container) is { TypeArguments: [var kept] } repository && IsType(kept) && kept.Locations.Any(l => l.IsInSource) &&
                 (repository.Name.Contains("Repositor", StringComparison.Ordinal) || repository.AllInterfaces.Any(x => x.Name.Contains("Repositor", StringComparison.Ordinal))))
            Add("repository-use", kept, flag: Writes(name) || name.StartsWith("Delete", StringComparison.Ordinal) || name.StartsWith("Save", StringComparison.Ordinal) || name.StartsWith("Insert", StringComparison.Ordinal),
                extra: repository == on ? $"{on.Name}<{kept.Name}>.{name}" : $"{(on ?? container).Name}.{name}", more: Fresh());
        // A repository of a type parameter of the generic class it is used in: ProviderFactory<TProvider, TProviderDefinition> deletes through
        // IProviderRepository<TProviderDefinition>. The classes that close the generic class say which table (DownloadClientFactory).
        else if (on is { TypeArguments: [ITypeParameterSymbol { TypeParameterKind: TypeParameterKind.Type, ContainingType: { } generic } open] } openRepository &&
                 (openRepository.Name.Contains("Repositor", StringComparison.Ordinal) || openRepository.AllInterfaces.Any(x => x.Name.Contains("Repositor", StringComparison.Ordinal))))
            Add("repository-use-open", generic, flag: Writes(name) || name.StartsWith("Delete", StringComparison.Ordinal) || name.StartsWith("Save", StringComparison.Ordinal) || name.StartsWith("Insert", StringComparison.Ordinal),
                extra: $"{on.Name}<{open.Name}>.{name}", index: open.Ordinal);
        // ---- a row that was loaded, is changed here and saved here: `item.RemoveStock(2); await db.SaveChangesAsync();`
        if (name.StartsWith("SaveChanges", StringComparison.Ordinal) || name.StartsWith("SaveEntities", StringComparison.Ordinal)) Add("saves");
        if (name == "Entry" && on != null && Derives(on, "DbContext") && Eval.Strip(i.Arguments.FirstOrDefault()?.Value)?.Type is { } entered && IsType(entered) &&
            i.Syntax.Parent is CS.MemberAccessExpressionSyntax { Name.Identifier.ValueText: "State" or "CurrentValues" or "Property" or "OriginalValues" })
            Add("row-change", entered, extra: "Entry");
        if (Held(i.Instance) is ILocalReferenceOperation or IParameterReferenceOperation && Held(i.Instance)!.Type is INamedTypeSymbol acted && IsType(acted) &&
            acted.Locations.Any(l => l.IsInSource) && target.Locations.Any(l => l.IsInSource) && !Asks.Any(a => name.StartsWith(a, StringComparison.Ordinal)))
            Add("row-change", acted, extra: name + "()");
        if (name is "Include" or "ThenInclude" && (ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) || ns.StartsWith("System.Data.Entity", StringComparison.Ordinal)))
            foreach (var p in i.Arguments.SelectMany(a => a.Value.DescendantsAndSelf().OfType<IPropertyReferenceOperation>()))
            {
                var held = p.Property.Type as INamedTypeSymbol;
                var of = held?.TypeArguments.Length == 1 && held.AllInterfaces.Concat([held]).Any(x => x.Name == "IEnumerable") ? held.TypeArguments[0] : held;
                if (IsType(of) && of!.Locations.Any(l => l.IsInSource)) notes.Add(new Note("include-use", owner, loc, of));
            }
        var sqlCall = ns == "Dapper" && (name.StartsWith("Query", StringComparison.Ordinal) || name.StartsWith("Execute", StringComparison.Ordinal))
                      || name is "FromSqlRaw" or "FromSqlInterpolated" or "FromSql" or "ExecuteSqlRaw" or "ExecuteSqlRawAsync" or "ExecuteSqlInterpolated" or "ExecuteSqlInterpolatedAsync"
                          or "ExecuteSql" or "ExecuteSqlAsync" or "SqlQuery" or "SqlQueryRaw" or "ExecuteSqlCommand" or "ExecuteSqlCommandAsync"
                         && (ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) || ns.StartsWith("System.Data.Entity", StringComparison.Ordinal));
        if (sqlCall && Arg(i, "sql") is { } sql) SqlText(sql, ns == "Dapper" ? "Dapper" : "Entity Framework, SQL written out", owner, loc, notes, missed);

        var migration = on?.Name == "MigrationBuilder" || (Eval.Strip(Receiver(i)) is null or IInstanceReferenceOperation && Derives(owner.ContainingType, "DbMigration"));
        if (migration)
        {
            // Down() undoes Up(): what it drops is not a change to describe twice.
            if (owner.Name == "Down") { }
            else if (name == "Sql" && Arg(i, "sql") is { } raw) SqlText(raw, "migration", owner, loc, notes, missed);
            else if (MigrationOps.TryGetValue(name, out var what) && Eval.Constant(Arg(i, name is "CreateTable" or "DropTable" or "RenameTable" ? "name" : "table")) is { } table)
            {
                // CreateIndex(name: ..., schema: "ordering", table: "buyers"): the table is the one of that schema.
                if (!table.Contains('.') && Eval.Constant(Arg(i, "schema")) is { Length: > 0 } inSchema) table = $"{inSchema}.{table}";
                notes.Add(new Note("migration", owner, loc, Text: table, Extra: what, More: MigrationDetail(i, name, types)));
            }
        }

        // ---- views, hubs, the app model
        if (name is "View" or "PartialView" && Derives(container, "Controller", "ControllerBase"))
            Add("view", text: Eval.Constant(Arg(i, "viewName")), flag: name == "PartialView");
        // A view component shows Views/Shared/Components/<its name>/Default.cshtml, or the view it names.
        if (name == "View" && Derives(container, "ViewComponent") && owner.ContainingType != null)
            Add("view", text: Eval.Constant(Arg(i, "viewName")), extra: "component");
        // Web Forms: an address given to a page in the route table.
        if (name == "MapPageRoute" && Eval.Constant(Arg(i, "routeUrl")) is { } pageUrl && Eval.Constant(Arg(i, "physicalFile")) is { } pageFile)
            Add("page-route", text: pageUrl, extra: pageFile);
        if (name == "MapHub" && types.Length == 1 && Eval.Constant(Arg(i, "pattern")) is { } hub)
            Add("serve", types[0], text: "ANY " + hub, extra: "SignalR hub");
        if (name == "WithUrl" && ns.StartsWith("Microsoft.AspNetCore.SignalR.Client", StringComparison.Ordinal) && Eval.Text(Arg(i, "url")) is { } hubUrl)
            Add("call", text: "ANY " + hubUrl, extra: "SignalR");
        if (ns.StartsWith("Aspire.Hosting", StringComparison.Ordinal) && name.StartsWith("Add", StringComparison.Ordinal) && Eval.Constant(Arg(i, "name")) is { } resource)
        {
            if (name == "AddProject" && types.Length == 1) Add("app-project", types[0], text: resource);
            else Add("app-resource", text: resource, extra: name[3..]);
            // postgres.AddDatabase("catalogdb"): the database is on that server.
            if (AppName(Receiver(i)) is { } server && server != resource) Add("app-in", text: resource, extra: server);
        }
        if (ns.StartsWith("Aspire.Hosting", StringComparison.Ordinal) && name is "WithReference" or "WaitFor" &&
            AppName(Receiver(i)) is { } user && AppName(i.Arguments.FirstOrDefault(a => a.Parameter?.Ordinal == 1)?.Value) is { } used && user != used)
            // At the line of the call itself, not where the chain it ends starts.
            notes.Add(new Note("app-uses", owner, CallName(i.Syntax) ?? loc, Text: user, Extra: used, Flag: name == "WaitFor"));
    }

    /// <summary>What a step of a migration says about the table: its columns with their types, the name of a
    /// key or an index and the columns it is on. Names and types only, never the data a migration inserts.</summary>
    static List<string>? MigrationDetail(IInvocationOperation i, string name, System.Collections.Immutable.ImmutableArray<ITypeSymbol> types)
    {
        var list = new List<string>();
        string? Text(params string[] names) => Eval.Constant(Arg(i, names));
        string Column(IInvocationOperation c, string column, ITypeSymbol? clr)
        {
            IOperation? Of(string n) => c.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Name == n)?.Value;
            var parts = new List<string>();
            if (Eval.Constant(Of("type")) is { } sql) parts.Add(sql);
            else if (clr != null) parts.Add(clr.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat));
            if (Eval.Strip(Of("maxLength"))?.ConstantValue is { HasValue: true, Value: int max }) parts.Add($"max {max}");
            if (Eval.Strip(Of("nullable"))?.ConstantValue is { HasValue: true, Value: bool nullable }) parts.Add(nullable ? "null allowed" : "required");
            return $"{column}: {string.Join(", ", parts)}";
        }
        static IEnumerable<string> Names(IOperation? op) => op == null ? [] : op.DescendantsAndSelf().Select(x => x switch
        {
            IPropertyReferenceOperation p => p.Property.Name, ILiteralOperation { ConstantValue: { HasValue: true, Value: string s } } => s, _ => null,
        }).Where(x => x != null).Select(x => x!).Distinct();
        switch (name)
        {
            case "CreateTable":
                foreach (var made in (Arg(i, "columns")?.DescendantsAndSelf() ?? []).OfType<IAnonymousObjectCreationOperation>().Take(1))
                foreach (var set in made.Initializers.OfType<ISimpleAssignmentOperation>())
                    if (set.Target is IPropertyReferenceOperation { Property.Name: var column } &&
                        set.Value.DescendantsAndSelf().OfType<IInvocationOperation>().FirstOrDefault(x => x.TargetMethod.Name == "Column") is { TargetMethod.TypeArguments: var of } c) // also behind .Annotation(...)
                        list.Add("column " + Column(c, column, of.FirstOrDefault()));
                foreach (var k in (Arg(i, "constraints")?.DescendantsAndSelf() ?? []).OfType<IInvocationOperation>())
                {
                    IOperation? Of(string n) => k.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Name == n)?.Value;
                    var called = Eval.Constant(Of("name"));
                    if (k.TargetMethod.Name == "PrimaryKey") list.Add($"primary key {called} on {string.Join(", ", Names(Of("columns")))}");
                    else if (k.TargetMethod.Name == "UniqueConstraint") list.Add($"unique {called} on {string.Join(", ", Names(Of("columns")))}");
                    else if (k.TargetMethod.Name == "ForeignKey") list.Add($"foreign key {called} on {string.Join(", ", Names(Of("column")).Concat(Names(Of("columns"))))} to {Eval.Constant(Of("principalTable"))}");
                }
                break;
            case "AddColumn" or "AlterColumn":
                if (Text("name") is { } added) list.Add("column " + Column(i, added, types.FirstOrDefault()));
                break;
            case "DropColumn": if (Text("name") is { } dropped) list.Add($"column {dropped}"); break;
            case "RenameColumn": if (Text("name") is { } old) list.Add($"column {old} becomes {Text("newName")}"); break;
            case "RenameTable": if (Text("newName") is { } renamed) list.Add($"becomes {renamed}"); break;
            case "CreateIndex":
                list.Add($"index {Text("name")} on {string.Join(", ", Names(Arg(i, "column")).Concat(Names(Arg(i, "columns"))))}{(Eval.Strip(Arg(i, "unique"))?.ConstantValue is { HasValue: true, Value: true } ? ", unique" : "")}");
                break;
            case "DropIndex" or "DropForeignKey" or "DropPrimaryKey": if (Text("name") is { } gone) list.Add(gone); break;
            case "AddForeignKey":
                list.Add($"foreign key {Text("name")} on {string.Join(", ", Names(Arg(i, "column")).Concat(Names(Arg(i, "columns"))))} to {Text("principalTable")}");
                break;
            case "AddPrimaryKey": list.Add($"primary key {Text("name")} on {string.Join(", ", Names(Arg(i, "column")).Concat(Names(Arg(i, "columns"))))}"); break;
        }
        return list.Count > 0 ? list : null;
    }

    static readonly Dictionary<string, string> MigrationOps = new(StringComparer.Ordinal)
    {
        ["CreateTable"] = "creates", ["DropTable"] = "drops", ["RenameTable"] = "renames", ["AddColumn"] = "adds a column to",
        ["DropColumn"] = "drops a column of", ["AlterColumn"] = "changes a column of", ["RenameColumn"] = "renames a column of",
        ["CreateIndex"] = "adds an index to", ["DropIndex"] = "drops an index of", ["AddForeignKey"] = "adds a foreign key to",
        ["DropForeignKey"] = "drops a foreign key of", ["AddPrimaryKey"] = "adds a primary key to", ["DropPrimaryKey"] = "drops the primary key of",
    };

    /// <summary>The same facts as the app-model calls above, from the words of the file alone: used when the
    /// app host did not resolve (its SDK or its generated `Projects` class is not there).</summary>
    public static List<Note> AppHostWords(SyntaxTree tree, SemanticModel model)
    {
        var notes = new List<Note>();
        var root = tree.GetRoot();
        var names = new Dictionary<string, string>(StringComparer.Ordinal); // variable -> the name it was added under
        static string? First(CS.InvocationExpressionSyntax call, int at = 0) =>
            call.ArgumentList.Arguments.Where(a => a.NameColon == null).Skip(at).FirstOrDefault()?.Expression is CS.LiteralExpressionSyntax { Token.Value: string text } ? text : null;
        string? Named(SyntaxNode? x, int depth = 0)
        {
            while (x is CS.ParenthesizedExpressionSyntax or CS.AwaitExpressionSyntax) x = x.ChildNodes().LastOrDefault();
            return depth > 12 ? null : x switch
            {
                CS.IdentifierNameSyntax id => names.GetValueOrDefault(id.Identifier.ValueText),
                CS.InvocationExpressionSyntax { Expression: CS.MemberAccessExpressionSyntax m } call =>
                    m.Name.Identifier.ValueText.StartsWith("Add", StringComparison.Ordinal) && First(call) is { } name ? name : Named(m.Expression, depth + 1),
                _ => null,
            };
        }
        foreach (var d in root.DescendantNodes().OfType<CS.VariableDeclaratorSyntax>())
            if (d.Initializer != null && Named(d.Initializer.Value) is { } name) names[d.Identifier.ValueText] = name;
        foreach (var call in root.DescendantNodes().OfType<CS.InvocationExpressionSyntax>())
        {
            if (call.Expression is not CS.MemberAccessExpressionSyntax m) continue;
            ISymbol? owner = model.GetEnclosingSymbol(call.SpanStart);
            while (owner is IMethodSymbol { MethodKind: MethodKind.AnonymousFunction or MethodKind.LocalFunction }) owner = owner.ContainingSymbol;
            if (owner is not (IMethodSymbol or IPropertySymbol or INamedTypeSymbol)) continue;
            var method = m.Name.Identifier.ValueText;
            var loc = call.GetLocation();
            if (method.StartsWith("Add", StringComparison.Ordinal) && First(call) is { } resource)
            {
                var typed = (m.Name as CS.GenericNameSyntax)?.TypeArgumentList.Arguments.FirstOrDefault()?.ToString();
                if (typed != null && method.Contains("Project", StringComparison.Ordinal)) notes.Add(new Note("app-project-named", owner, loc, Text: resource, Extra: typed[(typed.LastIndexOf('.') + 1)..]));
                else if (method.Contains("Project", StringComparison.Ordinal) && First(call, 1) is { } path)
                    notes.Add(new Note("app-project-named", owner, loc, Text: resource, Extra: Path.GetFileNameWithoutExtension(path.Replace('\\', '/').TrimEnd('/').Split('/')[^1] is var last && last.EndsWith("proj", StringComparison.OrdinalIgnoreCase) ? last : last + ".x")));
                else notes.Add(new Note("app-resource", owner, loc, Text: resource, Extra: method[3..]));
                if (Named(m.Expression) is { } server && server != resource) notes.Add(new Note("app-in", owner, loc, Text: resource, Extra: server));
            }
            else if (method is "WithReference" or "WaitFor" && Named(m.Expression) is { } user &&
                     Named(call.ArgumentList.Arguments.FirstOrDefault()?.Expression) is { } used && user != used)
                notes.Add(new Note("app-uses", owner, m.Name.GetLocation(), Text: user, Extra: used, Flag: method == "WaitFor"));
        }
        return notes;
    }

    /// <summary>The condition a call sits under in its method: "if (useAzure)", "when not (isDevelopment)".</summary>
    static List<string>? When(SyntaxNode node)
    {
        var conditions = new List<string>();
        for (var n = node; n.Parent != null && n is not CS.MemberDeclarationSyntax && conditions.Count < 2; n = n.Parent)
        {
            var (test, not) = n.Parent switch
            {
                CS.IfStatementSyntax f when f.Statement == n => (f.Condition, false),
                CS.ElseClauseSyntax { Parent: CS.IfStatementSyntax f } => (f.Condition, true),
                _ => (null, false),
            };
            if (test == null) continue;
            var text = Words.MaskCode(Regex.Replace(test.ToString(), @"\s+", " "));
            conditions.Add($"{(not ? "when not" : "if")} ({(text.Length > 140 ? text[..140] + "…" : text)})");
        }
        return conditions.Count > 0 ? [string.Join(", inside ", conditions)] : null;
    }

    /// <summary>The name a part of a distributed app was added under: `builder.AddProject&lt;X&gt;("orders")` -> "orders".</summary>
    /// <summary>Where the name of a called method is written: `.WithReference(` on its own line of a chain.</summary>
    static Location? CallName(SyntaxNode call) =>
        (call as CS.InvocationExpressionSyntax)?.Expression is CS.MemberAccessExpressionSyntax m ? m.Name.GetLocation() : null;

    static string? AppName(IOperation? op, int depth = 0)
    {
        op = Eval.Strip(op);
        if (op == null || depth > 8) return null;
        switch (op)
        {
            case IInvocationOperation i when i.TargetMethod.Name.StartsWith("Add", StringComparison.Ordinal) && Eval.Constant(Arg(i, "name")) is { } name: return name;
            case IInvocationOperation chained: return AppName(Receiver(chained), depth + 1);
            case ILocalReferenceOperation local: return AppName(Eval.Initializer(local.Local, op.SemanticModel), depth + 1);
            default: return null;
        }
    }

    /// <summary>`AddHttpClient&lt;T&gt;(c => c.BaseAddress = new Uri("http://orders"))`: the address every call T makes starts with.</summary>
    static void BaseAddress(IInvocationOperation i, IEnumerable<ITypeSymbol> clients, ISymbol owner, ConcurrentBag<Note> notes)
    {
        foreach (var arg in i.Arguments)
        foreach (var set in arg.Value.DescendantsAndSelf().OfType<ISimpleAssignmentOperation>())
        {
            if (set.Target is not IPropertyReferenceOperation { Property.Name: "BaseAddress" } || Eval.Text(set.Value) is not { } address) continue;
            foreach (var c in clients.Where(IsType)) notes.Add(new Note("base-address", owner, set.Syntax.GetLocation(), c.OriginalDefinition, Text: address));
            return;
        }
    }

    /// <summary>Autofac: `builder.RegisterType&lt;Foo&gt;().As&lt;IFoo&gt;().SingleInstance()`.</summary>
    static void Autofac(IInvocationOperation start, ITypeSymbol impl, ISymbol owner, ConcurrentBag<Note> notes)
    {
        var services = new List<ITypeSymbol>();
        var lifetime = "transient (InstancePerDependency, Autofac's default)";
        // The calls chained after RegisterType are its parents in the tree.
        IOperation current = start;
        for (var depth = 0; depth < 12; depth++)
        {
            var parent = current.Parent;
            while (parent is IConversionOperation or IParenthesizedOperation or IArgumentOperation) parent = parent.Parent;
            if (parent is not IInvocationOperation next || Eval.Strip(Receiver(next)) != current) break;
            switch (next.TargetMethod.Name)
            {
                case "As": services.AddRange(next.TargetMethod.TypeArguments.Concat(next.Arguments.Select(a => TypeOf(a.Value)).OfType<ITypeSymbol>())); break;
                case "AsImplementedInterfaces": services.AddRange(impl.AllInterfaces.Where(x => x.Locations.Any(l => l.IsInSource))); break;
                case "AsSelf": services.Add(impl); break;
                // The kind of lifetime, with the call as it is written: InstancePerRequest is not the same scope as InstancePerLifetimeScope.
                case "SingleInstance": lifetime = "singleton (SingleInstance)"; break;
                case "InstancePerDependency": lifetime = "transient (InstancePerDependency)"; break;
                case "InstancePerLifetimeScope" or "InstancePerRequest" or "InstancePerMatchingLifetimeScope" or "InstancePerOwned": lifetime = $"scoped ({next.TargetMethod.Name})"; break;
            }
            current = next;
        }
        if (services.Count == 0) services.Add(impl);
        foreach (var s in services.Where(IsType).Distinct<ITypeSymbol>(SymbolEqualityComparer.Default))
            notes.Add(new Note("register", owner, start.Syntax.GetLocation(), impl.OriginalDefinition, s.OriginalDefinition, lifetime, "Autofac", More: When(start.Syntax)));
    }

    /// <summary>An argument handed to a method of this repository. If that method turns out to publish what it
    /// is given, the caller is where the message really comes from.</summary>
    static void Relay(IInvocationOperation i, IMethodSymbol target, ISymbol owner, ConcurrentBag<Note> notes)
    {
        var declared = target.OriginalDefinition;
        if (declared.DeclaringSyntaxReferences.Length == 0 || declared.MethodKind is not (MethodKind.Ordinary or MethodKind.ExplicitInterfaceImplementation)) return;
        foreach (var a in i.Arguments)
        {
            if (a.ArgumentKind != ArgumentKind.Explicit || a.Parameter is not { } parameter) continue;
            var open = parameter.OriginalDefinition.Type;
            // Only a parameter that can hold more than one kind of object: a base class, an interface, a T.
            if (open is not ({ TypeKind: TypeKind.TypeParameter or TypeKind.Interface } or { TypeKind: TypeKind.Class, IsSealed: false, SpecialType: SpecialType.None or SpecialType.System_Object })) continue;
            var value = Eval.Strip(a.Value);
            if (value is IParameterReferenceOperation { Parameter: { ContainingSymbol: IMethodSymbol { MethodKind: not (MethodKind.AnonymousFunction or MethodKind.LocalFunction) } } passed })
                notes.Add(new Note("relay", owner, i.Syntax.GetLocation(), declared, passed, Index: parameter.Ordinal));
            else if (value?.Type is INamedTypeSymbol { TypeKind: TypeKind.Class or TypeKind.Struct, IsAbstract: false, IsAnonymousType: false, SpecialType: SpecialType.None } concrete &&
                     concrete.Locations.Any(l => l.IsInSource))
                notes.Add(new Note("pass", owner, i.Syntax.GetLocation(), declared, concrete, Index: parameter.Ordinal));
        }
    }

    /// <summary>A text handed to a method of this repository (`api.Get("orders/5")`). If that method turns out
    /// to use it as an address or a queue name, the caller is where the address really comes from.</summary>
    static void TextArguments(IEnumerable<IArgumentOperation> arguments, IMethodSymbol? target, ISymbol owner, Location loc, ConcurrentBag<Note> notes)
    {
        var declared = target?.OriginalDefinition;
        if (declared == null || declared.DeclaringSyntaxReferences.Length == 0) return;
        foreach (var a in arguments)
        {
            if (a.Parameter is not { } parameter) continue;
            if (a.ArgumentKind == ArgumentKind.Explicit && parameter.Type.SpecialType == SpecialType.System_String && Eval.Text(a.Value) is { Length: > 0 } text)
                notes.Add(new Note("text-arg", owner, loc, declared, Text: text, Index: parameter.Ordinal));
            // A left-out route pattern is the empty one: Flag marks a value that comes from the parameter's default.
            else if (a.ArgumentKind == ArgumentKind.DefaultValue && parameter.Type.SpecialType == SpecialType.System_String && Eval.Text(a.Value) is { } fallback)
                notes.Add(new Note("text-arg", owner, loc, declared, Text: fallback, Flag: true, Index: parameter.Ordinal));
            // A method handed over as a delegate: the handler of a route mapped by a helper.
            else if (Eval.Strip(a.Value) is IDelegateCreationOperation { Target: IMethodReferenceOperation { Method: { MethodKind: MethodKind.Ordinary } method } })
                notes.Add(new Note("method-arg", owner, loc, declared, method.OriginalDefinition, Index: parameter.Ordinal));
        }
    }

    // ---------------------------------------------------------------- creations, properties, assignments

    static void Creation(IObjectCreationOperation c, ISymbol owner, ConcurrentBag<Note> notes, ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> missed)
    {
        if (c.Type is not INamedTypeSymbol type) return;
        var loc = c.Syntax.GetLocation();
        TextArguments(c.Arguments, c.Constructor, owner, loc, notes);
        if (type.Name == "ChannelFactory" && type.TypeArguments is [var contract] && IsType(contract))
            notes.Add(new Note("wcf-call", owner, loc, contract));
        // new SqlCommand("select ...", connection), and the same for every other database driver.
        if (type.Name.EndsWith("Command", StringComparison.Ordinal) && Derives(type, "DbCommand") &&
            c.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Type.SpecialType == SpecialType.System_String)?.Value is { } text)
            SqlText(text, "SQL command", owner, loc, notes, missed);
    }

    static void Property(IPropertyReferenceOperation p, ISymbol owner, ConcurrentBag<Note> notes)
    {
        var loc = p.Syntax.GetLocation();
        // ModelState.IsValid: whether a request whose DataAnnotations fail goes on, and where it stops if not.
        if (p.Property is { Name: "IsValid", ContainingType.Name: "ModelStateDictionary" })
        {
            notes.Add(new Note("model-state", owner, loc, Text: ValueUse(p.Syntax) ?? "read"));
            return;
        }
        if (p.Property.IsIndexer && p.Arguments.Length == 1 && Eval.Constant(p.Arguments[0].Value) is { } key)
        {
            if (IsConfiguration(p.Instance?.Type) && Section(p.Instance) is { } section)
                notes.Add(new Note("config-read", owner, loc, Text: Join(section, key)));
            // ConfigurationManager.AppSettings["key"] and .ConnectionStrings["name"]: the old web.config way.
            else if (Eval.Strip(p.Instance) is IPropertyReferenceOperation { Property: { Name: "AppSettings" or "ConnectionStrings", ContainingType.Name: "ConfigurationManager" or "WebConfigurationManager" } from })
                notes.Add(new Note("config-read", owner, loc, Text: (from.Name == "AppSettings" ? "appSettings:" : "ConnectionStrings:") + key));
            return;
        }
        // db.Items.Where(...).ExecuteUpdate(...): the database changes the rows itself and hands none back, so it is a write and not a read.
        if (p.Property.Type is INamedTypeSymbol { Name: "DbSet" or "IDbSet" } && ChangedInDatabase(p.Syntax)) return;
        if (p.Property.Type is INamedTypeSymbol { Name: "DbSet" or "IDbSet", TypeArguments: [var row] } && IsType(row) && p.Parent is not IInvocationOperation)
        {
            // `db.Orders.Add(order)` where the compiler could not resolve Add (a project read without its
            // packages): the name of what is called on the set still says whether it writes.
            var called = p.Syntax.Parent is { } access && access.GetType().Name == "MemberAccessExpressionSyntax" && access.ChildNodes().FirstOrDefault() == p.Syntax
                ? access.ChildNodes().Last().ToString() : null;
            notes.Add(new Note("table-use", owner, loc, row, Extra: p.Property.Name, Flag: called != null && Writes(called)));
        }
        else if (p.Property.Type is INamedTypeSymbol { Name: "DbSet" or "IDbSet", TypeArguments: [var used] } && IsType(used) &&
                 p.Parent is IInvocationOperation { TargetMethod.IsExtensionMethod: true })
            notes.Add(new Note("table-use", owner, loc, used, Extra: p.Property.Name));
    }

    /// <summary>`button.Click += Save_Click`: when the event is the framework's or a package's (a control, a
    /// timer), nothing in the repository raises it, so the method is a way into the code.</summary>
    static void Event(IEventAssignmentOperation e, ISymbol owner, ConcurrentBag<Note> notes)
    {
        if (!e.Adds || Eval.Strip(e.EventReference) is not IEventReferenceOperation { Event: { } raised } reference) return;
        var handler = e.HandlerValue.DescendantsAndSelf().OfType<IMethodReferenceOperation>().FirstOrDefault()?.Method;
        if (handler == null || handler.MethodKind is MethodKind.AnonymousFunction or MethodKind.LocalFunction || !handler.Locations.Any(l => l.IsInSource)) return;
        // An event the repository declares itself is raised by its own code: the method that raises it runs the handler.
        if (raised.Locations.Any(l => l.IsInSource)) { notes.Add(new Note("own-event", owner, e.Syntax.GetLocation(), handler.OriginalDefinition, raised.OriginalDefinition)); return; }
        var on = Eval.Strip(reference.Instance) switch
        {
            IFieldReferenceOperation f => f.Field.Name, IPropertyReferenceOperation p => p.Property.Name, ILocalReferenceOperation l => l.Local.Name,
            IInstanceReferenceOperation => (owner.ContainingType ?? owner as INamedTypeSymbol)?.Name ?? "this", _ => raised.ContainingType.Name,
        };
        notes.Add(new Note("ui-event", owner, e.Syntax.GetLocation(), handler.OriginalDefinition, Text: $"{on}.{raised.Name}", Extra: $"{raised.ContainingType.Name} event"));
    }

    /// <summary>`this.saveButton.Click += new EventHandler(this.Save_Click)` where the control's library is
    /// not there (Windows Forms read on another system): the words still name the control, the event and the
    /// method of this repository that it runs.</summary>
    static void EventWords(CS.AssignmentExpressionSyntax subscribed, SemanticModel model, ISymbol owner, ConcurrentBag<Note> notes)
    {
        if (subscribed.Left is not CS.MemberAccessExpressionSyntax raised || model.GetSymbolInfo(raised).Symbol != null) return;
        SyntaxNode? named = subscribed.Right is CS.ObjectCreationExpressionSyntax { ArgumentList.Arguments: [var only] } ? only.Expression : subscribed.Right;
        if (named is not (CS.MemberAccessExpressionSyntax or CS.IdentifierNameSyntax)) return;
        var info = model.GetSymbolInfo(named);
        if ((info.Symbol ?? info.CandidateSymbols.FirstOrDefault()) is not IMethodSymbol { MethodKind: MethodKind.Ordinary } handler || !handler.Locations.Any(l => l.IsInSource)) return;
        var on = raised.Expression switch
        {
            CS.MemberAccessExpressionSyntax m => m.Name.Identifier.ValueText, CS.IdentifierNameSyntax i => i.Identifier.ValueText,
            _ => (owner.ContainingType ?? owner as INamedTypeSymbol)?.Name ?? "this",
        };
        notes.Add(new Note("ui-event", owner, subscribed.GetLocation(), handler.OriginalDefinition, Text: $"{on}.{raised.Name.Identifier.ValueText}", Extra: "event of a control"));
    }

    /// <summary>`AddGrpcClient&lt;T&gt;(o => o.Address = new("http://basket-api"))`: where the service is reached.</summary>
    public static string? GrpcAddress(SyntaxNode call) =>
        call.DescendantNodes().OfType<CS.AssignmentExpressionSyntax>().Where(a => a.Left.ToString().EndsWith("Address", StringComparison.Ordinal))
            .Select(a => a.Right.DescendantTokens().FirstOrDefault(t => t.Value is string && t.Text.StartsWith('"')).Value as string).FirstOrDefault(v => !string.IsNullOrWhiteSpace(v)) is { } text
            ? Redact.Value(text) : null;

    /// <summary>Whether a method's name says it registers a handler for messages: AddSubscription, Subscribe, SubscribeAsync;
    /// AddConsumer, Consumer and ConfigureConsumer (MassTransit). Taking one away (Unsubscribe) is not a registration.</summary>
    static bool Subscribes(string name) =>
        !name.StartsWith("Un", StringComparison.Ordinal) && !name.StartsWith("Remove", StringComparison.Ordinal) &&
        (name.Contains("Subscri", StringComparison.Ordinal) || name is "AddConsumer" or "Consumer" or "ConfigureConsumer");

    /// <summary>The handler a registration names and the messages it is registered for. Said only when both the name of the
    /// call and its type arguments say so: one or two classes are named, one of them is a class of the repository that
    /// declares itself a handler of a message (IIntegrationEventHandler&lt;T&gt;, IConsumer&lt;T&gt;), and where two are named the other
    /// one is that message. A call that merely names a message and a handler together (a mapping, a test, a list) is not one.</summary>
    internal static IEnumerable<(INamedTypeSymbol Handler, INamedTypeSymbol Message)> Subscribed(string name, IEnumerable<ITypeSymbol?> types)
    {
        if (!Subscribes(name)) yield break;
        var given = types.ToList();
        if (given.Count is 0 or > 2 || given.Any(t => t is not INamedTypeSymbol { TypeKind: not TypeKind.Error })) yield break;
        foreach (var handler in given.OfType<INamedTypeSymbol>().Where(t => t.TypeKind == TypeKind.Class && t.Locations.Any(l => l.IsInSource)))
            foreach (var iface in handler.AllInterfaces)
            {
                if (iface.TypeArguments.Length != 1 || BodyDoors.HandlerBus(iface) == null || iface.TypeArguments[0] is not INamedTypeSymbol { TypeKind: not TypeKind.Error } message) continue;
                if (given.Count == 2 && !given.Any(t => !SymbolEqualityComparer.Default.Equals(t, handler) && SymbolEqualityComparer.Default.Equals(t, message))) continue;
                yield return (handler, message);
            }
    }

    /// <summary>A call the compiler could not resolve because its target is generated during the build (a gRPC
    /// client): the words of the call still say which service and which of its calls is meant.</summary>
    static void Unresolved(IInvalidOperation x, ISymbol owner, ConcurrentBag<Note> notes)
    {
        if (x.SemanticModel != null && x.Syntax is CS.AssignmentExpressionSyntax { OperatorToken.Text: "+=" } subscribed) { EventWords(subscribed, x.SemanticModel, owner, notes); return; }
        // `db.Set<Order>().Add(order)` where the database library did not resolve: the class named there is still known.
        if (x.SemanticModel != null && x.Syntax is CS.InvocationExpressionSyntax { Expression: CS.MemberAccessExpressionSyntax { Name: CS.GenericNameSyntax { Identifier.ValueText: "Set", TypeArgumentList.Arguments: [var row] } } } set &&
            x.SemanticModel.GetTypeInfo(row).Type is INamedTypeSymbol { TypeKind: TypeKind.Class } kept && kept.Locations.Any(l => l.IsInSource))
        {
            var then = (set.Parent as CS.MemberAccessExpressionSyntax)?.Name.Identifier.ValueText;
            notes.Add(new Note("repository-use", owner, set.GetLocation(), kept, Flag: then != null && Writes(then), Extra: $"Set<{kept.Name}>{(then != null ? "." + then : "")}"));
            return;
        }
        // `context.FindAsync<ClientRequest>(id)` where the database library did not resolve: said only of something whose class
        // derives from a DbContext, since Find<T> is a name other things have too.
        if (x.SemanticModel != null && x.Syntax is CS.InvocationExpressionSyntax { Expression: CS.MemberAccessExpressionSyntax { Expression: var findOn, Name: CS.GenericNameSyntax { Identifier.ValueText: "Find" or "FindAsync", TypeArgumentList.Arguments: [var foundRow] } findName } } find &&
            x.SemanticModel.GetTypeInfo(foundRow).Type is INamedTypeSymbol { TypeKind: TypeKind.Class } found && found.Locations.Any(l => l.IsInSource) &&
            x.SemanticModel.GetTypeInfo(findOn).Type is { } context && Derives(context.BaseType, "DbContext", "IdentityDbContext"))
        {
            notes.Add(new Note("repository-use", owner, find.GetLocation(), found, Extra: $"{findName.Identifier.ValueText}<{found.Name}>"));
            return;
        }
        // A save, or a change to a row, in code whose database library did not resolve.
        if (x.SemanticModel != null && x.Syntax is CS.InvocationExpressionSyntax unresolvedCall)
        {
            var (calledName, on) = unresolvedCall.Expression switch
            {
                CS.MemberAccessExpressionSyntax m => (m.Name.Identifier.ValueText, (CS.ExpressionSyntax?)m.Expression),
                CS.MemberBindingExpressionSyntax b => (b.Name.Identifier.ValueText, (unresolvedCall.Parent as CS.ConditionalAccessExpressionSyntax)?.Expression),
                _ => ("", null),
            };
            if (calledName.StartsWith("SaveChanges", StringComparison.Ordinal) || calledName.StartsWith("SaveEntities", StringComparison.Ordinal))
                notes.Add(new Note("saves", owner, unresolvedCall.GetLocation()));
            else if (calledName.Length > 0 && !Asks.Any(a => calledName.StartsWith(a, StringComparison.Ordinal)) && RowOf(on, x.SemanticModel) is { } changed)
                notes.Add(new Note("row-change", owner, unresolvedCall.GetLocation(), changed, Extra: calledName + "()"));
        }
        if (x.Syntax is not Microsoft.CodeAnalysis.CSharp.Syntax.InvocationExpressionSyntax { Expression: Microsoft.CodeAnalysis.CSharp.Syntax.MemberAccessExpressionSyntax access } call || x.SemanticModel == null) return;
        var loc = call.GetLocation();
        // bus.AddSubscription<OrderPaid, OrderPaidHandler>() where the bus's own library did not resolve: the two classes named are
        // still known, and the handler says itself that it handles that message.
        if (access.Name is CS.GenericNameSyntax { TypeArgumentList.Arguments: var registered } registering &&
            Subscribed(registering.Identifier.ValueText, registered.Select(t => x.SemanticModel.GetTypeInfo(t).Type)).ToList() is { Count: > 0 } subscriptions)
        {
            foreach (var (subscriber, heard) in subscriptions)
                notes.Add(new Note("subscribe", owner, access.Name.GetLocation(), subscriber.OriginalDefinition, heard, Extra: registering.Identifier.ValueText, Flag: true, More: When(call)));
            return;
        }
        // `builder.Entity<Order>(b => b.ToTable("orders"))`, or the same inside a class that configures Order.
        if (access.Name.Identifier.ValueText == "ToTable" && call.ArgumentList.Arguments.FirstOrDefault()?.Expression is CS.LiteralExpressionSyntax { Token.Value: string table })
        {
            var of = call.AncestorsAndSelf().OfType<CS.InvocationExpressionSyntax>().SelectMany(i => i.DescendantNodesAndSelf().OfType<CS.GenericNameSyntax>().Where(g => g.Identifier.ValueText == "Entity"))
                         .Concat(call.Ancestors().OfType<CS.ClassDeclarationSyntax>().Take(1).SelectMany(c => c.BaseList?.DescendantNodes().OfType<CS.GenericNameSyntax>().Where(g => g.Identifier.ValueText.EndsWith("TypeConfiguration", StringComparison.Ordinal)) ?? []))
                         .Select(g => g.TypeArgumentList.Arguments is [var only] ? x.SemanticModel.GetTypeInfo(only).Type : null)
                         .FirstOrDefault(t => t is INamedTypeSymbol { TypeKind: TypeKind.Class } && t.Locations.Any(l => l.IsInSource));
            if (of != null) notes.Add(new Note("to-table", owner, loc, of, Text: table));
            return;
        }
        // cfg.AddOpenBehavior(typeof(LoggingBehavior<,>)) where MediatR did not resolve: the class named is of the repository and
        // says itself that it is a pipeline behaviour.
        if (access.Name.Identifier.ValueText is "AddOpenBehavior" or "AddBehavior")
        {
            var named = (access.Name is CS.GenericNameSyntax { TypeArgumentList.Arguments: var generic } ? generic.AsEnumerable() : [])
                .Concat(call.ArgumentList.Arguments.Select(a => a.Expression).OfType<CS.TypeOfExpressionSyntax>().Select(t => t.Type));
            if (named.Select(t => x.SemanticModel.GetTypeInfo(t).Type).LastOrDefault(t => IsType(t) && t!.Locations.Any(l => l.IsInSource) && Behaviour(t)) is { } wraps)
            {
                var life = call.ArgumentList.Arguments.Select(a => a.Expression).OfType<CS.MemberAccessExpressionSyntax>().FirstOrDefault(m => m.Expression.ToString().EndsWith("ServiceLifetime", StringComparison.Ordinal));
                var lives = life != null ? life.Name.Identifier.ValueText.ToLowerInvariant()
                    : call.ArgumentList.Arguments.Count(a => a.Expression is not CS.TypeOfExpressionSyntax) == 0 ? "transient" : "not read from the code";
                notes.Add(new Note("behaviour-register", owner, loc, wraps.OriginalDefinition, Text: lives, Extra: access.Name.Identifier.ValueText, Flag: true, More: When(call)));
            }
            return;
        }
        // builder.Property("_alias").HasColumnName("Alias") where Entity Framework did not resolve: only on a builder whose class the code names.
        if (access.Name.Identifier.ValueText == "Property")
        {
            if (BuiltRow(access.Expression, x.SemanticModel) is { } built) Column(call, built, x.SemanticModel, owner, notes);
            return;
        }
        if (access.Name is Microsoft.CodeAnalysis.CSharp.Syntax.GenericNameSyntax { Identifier.ValueText: "AddGrpcClient", TypeArgumentList.Arguments: [var asked] })
        {
            if (x.SemanticModel.GetTypeInfo(asked).Type is { TypeKind: TypeKind.Error } client)
                notes.Add(new Note("grpc-syntax", owner, loc, Text: client.Name, More: GrpcAddress(call) is { } address ? [address] : null));
            return;
        }
        if (x.SemanticModel.GetTypeInfo(access.Expression).Type is not { TypeKind: TypeKind.Error, Name: { Length: > 6 } typeName } || !typeName.EndsWith("Client", StringComparison.Ordinal)) return;
        var method = access.Name.Identifier.ValueText;
        notes.Add(new Note("grpc-syntax", owner, loc, Text: typeName, Extra: method.EndsWith("Async", StringComparison.Ordinal) && method.Length > 5 ? method[..^5] : method));
    }

    /// <summary>A class that says it is a MediatR pipeline behaviour, also when MediatR's own interface did not resolve.
    /// An interface that did not resolve, written first after the colon, is taken by the compiler for the base class.</summary>
    static bool Behaviour(ITypeSymbol? t) => t?.OriginalDefinition is INamedTypeSymbol d &&
        d.AllInterfaces.Concat(d.BaseType is { TypeKind: TypeKind.Error } unresolved ? [unresolved] : []).Any(x => x.Name == "IPipelineBehavior" && x.TypeArguments.Length == 2);

    /// <summary>The class an entity builder is for, read from the words when its type did not resolve: a parameter declared
    /// as EntityTypeBuilder&lt;T&gt;, the parameter of a lambda given to Entity&lt;T&gt;(...), or Entity&lt;T&gt;() itself, also after
    /// ToTable. Anything else (a builder of an owned type, a local, a field) is not told.</summary>
    static INamedTypeSymbol? BuiltRow(CS.ExpressionSyntax on, SemanticModel model)
    {
        INamedTypeSymbol? Row(CS.TypeSyntax t) => model.GetTypeInfo(t).Type is INamedTypeSymbol { TypeKind: TypeKind.Class } row && row.Locations.Any(l => l.IsInSource) ? row : null;
        while (on is CS.InvocationExpressionSyntax { Expression: CS.MemberAccessExpressionSyntax made } chained)
        {
            if (made.Name is CS.GenericNameSyntax { Identifier.ValueText: "Entity", TypeArgumentList.Arguments: [var entity] }) return chained.ArgumentList.Arguments.Count == 0 ? Row(entity) : null;
            if (made.Name.Identifier.ValueText != "ToTable") return null;
            on = made.Expression;
        }
        if (on is not CS.IdentifierNameSyntax name || model.GetSymbolInfo(name).Symbol is not IParameterSymbol parameter ||
            parameter.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() is not CS.ParameterSyntax declared) return null;
        if (declared.Type is { } type && type.DescendantNodesAndSelf().OfType<CS.GenericNameSyntax>().LastOrDefault() is { Identifier.ValueText: "EntityTypeBuilder", TypeArgumentList.Arguments: [var of] } outer
            && (type == outer || type is CS.QualifiedNameSyntax { Right: var right } && right == outer)) return Row(of);
        var lambda = declared.Parent is CS.SimpleLambdaExpressionSyntax simple ? (SyntaxNode)simple : declared.Parent is CS.ParameterListSyntax { Parameters.Count: 1, Parent: CS.ParenthesizedLambdaExpressionSyntax wide } ? wide : null;
        return lambda?.Parent is CS.ArgumentSyntax { Parent: CS.ArgumentListSyntax { Arguments.Count: 1, Parent: CS.InvocationExpressionSyntax { Expression: CS.MemberAccessExpressionSyntax { Name: CS.GenericNameSyntax { Identifier.ValueText: "Entity", TypeArgumentList.Arguments: [var given] } } } } }
            ? Row(given) : null;
    }

    public const string NameNotRead = "column name not read from the code";

    /// <summary>A column the model configuration names for a class: builder.Property(x => x.PaymentId).HasColumnName("PaymentMethodId"),
    /// builder.Property&lt;int&gt;("BuyerId"), builder.Property("_alias").HasColumnName("Alias").HasMaxLength(200).IsRequired().
    /// Read from the words of the chain, so it is the same with and without Entity Framework's package.</summary>
    static void Column(CS.InvocationExpressionSyntax call, ITypeSymbol row, SemanticModel model, ISymbol owner, ConcurrentBag<Note> notes)
    {
        string? Constant(CS.ExpressionSyntax? e) => e == null ? null : e is CS.LiteralExpressionSyntax { Token.Value: string s } ? s : model.GetConstantValue(e) is { HasValue: true, Value: string c } ? c : null;
        if (call.Expression is not CS.MemberAccessExpressionSyntax access || call.ArgumentList.Arguments is not [var first]) return;
        var property = first.Expression switch
        {
            CS.SimpleLambdaExpressionSyntax { Body: CS.MemberAccessExpressionSyntax { Expression: CS.IdentifierNameSyntax of, Name: var member } } l when of.Identifier.ValueText == l.Parameter.Identifier.ValueText => member.Identifier.ValueText,
            CS.LambdaExpressionSyntax => null,
            var e => Constant(e),
        };
        if (string.IsNullOrEmpty(property)) return;
        var type = access.Name is CS.GenericNameSyntax { TypeArgumentList.Arguments: [var typed] } ? typed.ToString() : null;
        string? column = null;
        var said = new List<string>();
        for (SyntaxNode at = call; at.Parent is CS.MemberAccessExpressionSyntax then && then.Expression == at && then.Parent is CS.InvocationExpressionSyntax next; at = next)
        {
            var given = next.ArgumentList.Arguments.FirstOrDefault()?.Expression;
            switch (then.Name.Identifier.ValueText)
            {
                case "HasColumnName": column = Constant(given); if (column == null) said.Add(NameNotRead); break;
                case "HasMaxLength": if (given != null && model.GetConstantValue(given) is { HasValue: true, Value: int max }) said.Add($"max {max}"); break;
                case "IsRequired": if (given == null || model.GetConstantValue(given) is { HasValue: true, Value: true }) said.Add("required"); break;
            }
        }
        notes.Add(new Note("column", owner, call.GetLocation(), row.OriginalDefinition, Text: property, Extra: column, More: said, Key: type));
    }

    /// <summary>Method names that ask a row something and leave it as it is.</summary>
    static readonly string[] Asks = ["Get", "Is", "Has", "To", "Can", "Equals", "Find", "Calculate", "Total", "Compare", "Contains", "Validate", "Check"];

    /// <summary>`item.Price = 5` on a row held in a local or a parameter: a change, if the method also saves.</summary>
    /// <summary>What a call is made on, through `?.` too: `item?.RemoveStock(2)` is made on item.</summary>
    static IOperation? Held(IOperation? instance)
    {
        instance = Eval.Strip(instance);
        if (instance is not IConditionalAccessInstanceOperation) return instance;
        for (var up = instance.Parent; up != null; up = up.Parent)
            if (up is IConditionalAccessOperation access) return Eval.Strip(access.Operation);
        return null;
    }

    /// <summary>The class of the rows a variable holds when its own type did not resolve (a project read without
    /// its packages): `var item = db.CatalogItems.Find(id)` or `db.Set&lt;LogEntry&gt;().Single(...)` holds rows of that class.</summary>
    static INamedTypeSymbol? RowOf(CS.ExpressionSyntax? held, SemanticModel model)
    {
        if (held is not CS.IdentifierNameSyntax name || model.GetSymbolInfo(name).Symbol is not ILocalSymbol local ||
            local.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() is not CS.VariableDeclaratorSyntax { Initializer.Value: { } from }) return null;
        if (local.Type is INamedTypeSymbol { TypeKind: not TypeKind.Error } known) return IsType(known) && known.Locations.Any(l => l.IsInSource) ? known : null;
        foreach (var node in from.DescendantNodesAndSelf())
        {
            if (node is CS.GenericNameSyntax { Identifier.ValueText: "Set", TypeArgumentList.Arguments: [var arg] } &&
                model.GetTypeInfo(arg).Type is INamedTypeSymbol { TypeKind: TypeKind.Class } set && set.Locations.Any(l => l.IsInSource)) return set;
            if (node is CS.SimpleNameSyntax && model.GetSymbolInfo(node).Symbol is IPropertySymbol { Type: INamedTypeSymbol { Name: "DbSet" or "IDbSet", TypeArguments: [INamedTypeSymbol row] } } &&
                row.TypeKind == TypeKind.Class && row.Locations.Any(l => l.IsInSource)) return row;
        }
        return null;
    }

    static void RowChange(IOperation target, ISymbol owner, ConcurrentBag<Note> notes)
    {
        // `entry.State = status` on a variable whose type did not resolve: the set it was read from says which rows.
        if (target is IInvalidOperation { Syntax: CS.MemberAccessExpressionSyntax access, SemanticModel: { } model } && RowOf(access.Expression, model) is { } unresolvedRow)
        {
            notes.Add(new Note("row-change", owner, target.Syntax.GetLocation(), unresolvedRow, Extra: access.Name.Identifier.ValueText));
            return;
        }
        if (target is IPropertyReferenceOperation { Instance: { } held } p && Eval.Strip(held) is ILocalReferenceOperation or IParameterReferenceOperation &&
            held.Type is INamedTypeSymbol row && IsType(row) && row.Locations.Any(l => l.IsInSource))
            notes.Add(new Note("row-change", owner, target.Syntax.GetLocation(), row, Extra: p.Property.Name));
    }

    static void Assignment(ISimpleAssignmentOperation a, ISymbol owner, ConcurrentBag<Note> notes, ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> missed)
    {
        RowChange(a.Target, owner, notes);
        // FastEndpoints puts this in front of every endpoint: `c.Endpoints.RoutePrefix = "api"`.
        if (a.Target is IPropertyReferenceOperation { Property: { Name: "RoutePrefix" } prefix } && prefix.ContainingNamespace?.ToDisplayString() == "FastEndpoints" &&
            Eval.Plain(Eval.Text(a.Value)) is { } text)
            notes.Add(new Note("fastendpoints-prefix", owner, a.Syntax.GetLocation(), Text: text));
        if (a.Target is IPropertyReferenceOperation { Property.Name: "CommandText" } p && Derives(p.Property.ContainingType, "DbCommand", "IDbCommand"))
            SqlText(a.Value, "SQL command", owner, a.Syntax.GetLocation(), notes, missed);
        // The policy of every endpoint that sets none of its own: `options.FallbackPolicy = new AuthorizationPolicyBuilder("API").RequireAuthenticatedUser().Build()`.
        if (a.Target is IPropertyReferenceOperation { Property: { Name: "FallbackPolicy", ContainingType.Name: "AuthorizationOptions" } })
            notes.Add(new Note("fallback-policy", owner, a.Syntax.GetLocation(), Text: PolicyText(a.Value)));
    }

    /// <summary>The header a scheme's options name: `options.HeaderName = "X-Api-Key"` in a lambda handed to the call.</summary>
    static string? HeaderIn(IEnumerable<IArgumentOperation> args) =>
        args.SelectMany(a => a.Value.Descendants().OfType<ISimpleAssignmentOperation>())
            .Where(x => x.Target is IPropertyReferenceOperation { Property.Name: var n } && n.EndsWith("HeaderName", StringComparison.Ordinal))
            .Select(x => Eval.Constant(x.Value)).FirstOrDefault(v => v is { Length: > 0 and < 60 }) is { } header ? Redact.Value(header) : null;

    /// <summary>What a policy built in place asks for: "RequireAuthenticatedUser, for the scheme API". Null when it is built elsewhere.</summary>
    static string? PolicyText(IOperation? value)
    {
        // options.GetPolicy(RequiredPermissionDefaults.PolicyName): a policy added by its name.
        if (Eval.Strip(value) is IInvocationOperation { TargetMethod.Name: "GetPolicy" } named && Eval.Constant(named.Arguments.FirstOrDefault()?.Value) is { Length: > 0 } policyName)
            return $"the policy {policyName}";
        var asks = new List<string>();
        List<string> schemes = [];
        static IEnumerable<string> Words(IEnumerable<IArgumentOperation> args) => args.SelectMany(x => Eval.Strip(x.Value) is IArrayCreationOperation { Initializer: { } init }
            ? init.ElementValues.Select(Eval.Constant) : [Eval.Constant(x.Value)]).OfType<string>();
        for (var op = Eval.Strip(value); op != null;)
        {
            if (op is IInvocationOperation call)
            {
                if (call.TargetMethod.Name.StartsWith("Require", StringComparison.Ordinal))
                    asks.Insert(0, call.TargetMethod.Name + (Words(call.Arguments).ToList() is { Count: > 0 } said ? $"({string.Join(", ", said)})" : ""));
                else if (call.TargetMethod.Name == "AddAuthenticationSchemes") schemes.AddRange(Words(call.Arguments));
                op = Eval.Strip(call.Instance);
            }
            else
            {
                if (op is IObjectCreationOperation { Type.Name: "AuthorizationPolicyBuilder" } made) schemes.InsertRange(0, Words(made.Arguments));
                break;
            }
        }
        if (asks.Count == 0) return null;
        return string.Join(", ", asks) + (schemes.Count > 0 ? $", for the scheme{(schemes.Count == 1 ? "" : "s")} {string.Join(" and ", schemes)}" : "");
    }

    // ---------------------------------------------------------------- SQL

    [GeneratedRegex(@"^\s*[\[""`]?[A-Za-z_][\w.\[\]""`]*\s*$")]
    private static partial Regex SqlName();
    [GeneratedRegex(@"(?i)\b(create|alter|drop)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?((?:[\[""`]?[A-Za-z_#@][\w$#@]*[\]""`]?\s*\.\s*){0,2}[\[""`]?[A-Za-z_#][\w$#]*[\]""`]?)")]
    private static partial Regex SqlDdl();
    [GeneratedRegex(@"(?s)/\*.*?\*/|--[^\n]*")]
    private static partial Regex SqlComment();
    [GeneratedRegex(@"(?i)\bnext\s+value\s+for\s+([\[\]\w.""`]+)|\bnextval\s*\(\s*'([\w.""]+)'")]
    private static partial Regex SqlSequence();

    static readonly HashSet<string> NotTables = new(StringComparer.OrdinalIgnoreCase)
        { "select", "set", "where", "values", "dual", "openjson", "unnest", "lateral", "only", "if", "exists", "as", "on", "into", "table", "sp_executesql" };

    /// <summary>The tables a piece of SQL touches, as "reads Orders;writes:delete OrderItems". Only the table names
    /// and what is done to them are kept: the SQL itself can hold data, so it stays in the code. Read the same way
    /// as .sql files (aliases, CTEs, the kind of change), with tables made or dropped by a migration as writes.</summary>
    public static string? Tables(string sql)
    {
        sql = SqlComment().Replace(sql, " ");
        if (SqlName().IsMatch(sql)) return "calls " + Table(sql); // a stored procedure named on its own
        var found = new List<string>();
        void Add(string entry) { if (!found.Contains(entry)) found.Add(entry); }
        // A number taken from a sequence: `SELECT NEXT VALUE FOR catalog_hilo`.
        foreach (Match m in SqlSequence().Matches(sql))
            if (Table(m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value) is { Length: > 0 } sequence) Add($"takes {sequence}");
        var text = SqlFiles.Blank(sql);
        foreach (Match m in SqlDdl().Matches(text))
            if (Table(m.Groups[2].Value) is { Length: > 0 } table && table[0] is not ('#' or '@') && !NotTables.Contains(table)) Add($"writes:{m.Groups[1].Value.ToLowerInvariant()} {table}");
        foreach (var u in SqlFiles.Uses(text).Uses)
        {
            var name = u.Schema != null && !u.Schema.Equals("dbo", StringComparison.OrdinalIgnoreCase) ? $"{u.Schema}.{u.Name}" : u.Name;
            Add(u.Op == null ? $"{u.What} {name}" : $"{u.What}:{u.Op} {name}");
        }
        return found.Count == 0 ? null : string.Join(";", found);
    }

    /// <summary>A table name without quotes and without the default schema: [dbo].[Orders] -> Orders.</summary>
    public static string Table(string raw)
    {
        var parts = raw.Split('.').Select(p => p.Trim().Trim('[', ']', '"', '`')).Where(p => p.Length > 0).ToList();
        if (parts.Count > 1 && parts[^2].Equals("dbo", StringComparison.OrdinalIgnoreCase)) return parts[^1];
        return parts.Count > 1 ? parts[^2] + "." + parts[^1] : parts.FirstOrDefault() ?? "";
    }

    static void SqlText(IOperation text, string via, ISymbol owner, Location loc, ConcurrentBag<Note> notes, ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> missed)
    {
        var raw = Eval.Text(text);
        // $"[{Schema}].[{Table}_DeleteById]", Table = typeof(T).Name: a procedure for each type the class is used with.
        if (Eval.HasTypeName(raw)) { notes.Add(new Note("sql-template", owner, loc, Text: raw, Extra: via)); return; }
        var sql = Eval.Plain(raw);
        var tables = sql == null ? null : Tables(sql);
        if (tables == null) { if (sql == null || sql.Trim().Length < 3 || sql.Contains("{}", StringComparison.Ordinal)) missed.Add((loc, NoSql, owner)); return; }
        notes.Add(new Note("sql", owner, loc, Text: tables, Extra: via));
    }
}
