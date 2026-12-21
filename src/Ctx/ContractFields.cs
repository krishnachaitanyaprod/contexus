using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Operations;

namespace Ctx;

// The content of a contract: the fields of what a call sends, of what a route answers and of what the calling code
// reads of an answer. Names only, never values, and only what the compiler's symbols and operations show. A reader
// harvests: whether two sides agree is for the code after the readers.
//   sends*    on calls_http, publishes     the body or the message given at the call
//   reads*    on calls_http                the members read of the deserialised answer
//   answers*  on serves_http               what the handler returns
//   wire_name on a property or field       the name an attribute writes for it

/// <summary>The fields of one body, message or answer. Names are the declared ones, sorted; Wire holds the names
/// attributes write. Open: a name that is missing says nothing.</summary>
sealed record Shape(List<string> Names, SortedDictionary<string, string> Wire, bool Open, string? Type)
{
    public const int Most = 40;

    /// <summary>Something is given, and what it holds is not in sight: built elsewhere, a dictionary, an object.</summary>
    public static Shape Unseen(string? type = null) => new([], new(StringComparer.Ordinal), true, type);

    public static Shape Of(IEnumerable<ISymbol> members, bool open, string? type)
    {
        var wire = new SortedDictionary<string, string>(StringComparer.Ordinal);
        var names = new SortedSet<string>(StringComparer.Ordinal);
        // The nearest declaration first: an override's attribute is the one that counts.
        foreach (var m in members)
            if (names.Add(m.Name) && ContractFields.WireName(m) is { } written) wire[m.Name] = written;
        var kept = names.Take(Most).ToList();
        foreach (var dropped in names.Skip(Most)) wire.Remove(dropped);
        return new Shape(kept, wire, open || names.Count > Most, type);
    }

    /// <summary>Written on an edge as `sends`, `sends_named`, `sends_wire`, `sends_open`, `sends_type` (or `answers…`, `reads…`).</summary>
    public void Put(Edge edge, string attr)
    {
        // Every name written by an attribute: the list holds the names as they go on the wire.
        var written = Names.Count > 0 && Wire.Count == Names.Count;
        edge.Attrs[attr] = written ? Wire.Values.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList() : Names.ToList();
        if (Names.Count > 0) edge.Attrs[attr + "_named"] = written ? "wire" : "declared";
        if (!written && Wire.Count > 0) edge.Attrs[attr + "_wire"] = new SortedDictionary<string, string>(Wire, StringComparer.Ordinal);
        if (Open) edge.Attrs[attr + "_open"] = true;
        if (Type != null) edge.Attrs[attr + "_type"] = Type;
    }
}

static class ContractFields
{
    static bool InSource(ISymbol s) => s.Locations.Any(l => l.IsInSource);

    /// <summary>The name an attribute writes for a member on the wire: [JsonPropertyName("x")], [JsonProperty("x")],
    /// [JsonProperty(PropertyName = "x")], [DataMember(Name = "x")]. Null when none does.</summary>
    public static string? WireName(ISymbol member)
    {
        foreach (var a in member.GetAttributes())
        {
            if (a.AttributeClass is not { } c) continue;
            var (positional, named) = c.Name switch
            {
                "JsonPropertyNameAttribute" or "JsonPropertyName" => (true, null),
                "JsonPropertyAttribute" or "JsonProperty" => (true, "PropertyName"),
                "DataMemberAttribute" or "DataMember" => (false, "Name"),
                _ => (false, (string?)""),
            };
            if (named == "") continue;
            if (positional && a.ConstructorArguments is [{ Kind: TypedConstantKind.Primitive, Value: string first }, ..]) return first;
            if (named != null && a.NamedArguments.FirstOrDefault(n => n.Key == named).Value.Value is string given) return given;
            // The attribute's library is not there, so the compiler has no values for it: the literal is read from the source.
            if (c.TypeKind != TypeKind.Error || a.ApplicationSyntaxReference?.GetSyntax() is not AttributeSyntax { ArgumentList: { } list }) continue;
            for (var n = 0; n < list.Arguments.Count; n++)
            {
                var arg = list.Arguments[n];
                var here = arg.NameEquals == null ? positional && n == 0 && arg.NameColon == null : arg.NameEquals.Name.Identifier.ValueText == named;
                if (here && arg.Expression is LiteralExpressionSyntax { Token.Value: string literal }) return literal;
            }
        }
        return null;
    }

    /// <summary>[JsonIgnore] with nothing said about when, or [IgnoreDataMember]: the member never goes on the wire.</summary>
    static bool Ignored(ISymbol member) => member.GetAttributes().Any(a => a.AttributeClass?.Name switch
    {
        "IgnoreDataMemberAttribute" or "IgnoreDataMember" => true,
        "JsonIgnoreAttribute" or "JsonIgnore" => a.ApplicationSyntaxReference?.GetSyntax() is AttributeSyntax { ArgumentList: null or { Arguments.Count: 0 } },
        _ => false,
    });

    /// <summary>The fields of a type that is sent or answered: its public instance properties and fields, with
    /// those of its bases. Null when the type has none to speak of (a string, a number, a date).</summary>
    public static Shape? Of(ITypeSymbol? type)
    {
        if (type is INamedTypeSymbol { OriginalDefinition.SpecialType: SpecialType.System_Nullable_T, TypeArguments: [var inner] }) type = inner;
        type = type?.WithNullableAnnotation(NullableAnnotation.None);
        switch (type)
        {
            case null or IErrorTypeSymbol: return null;
            case IDynamicTypeSymbol or ITypeParameterSymbol or { SpecialType: SpecialType.System_Object }: return Shape.Unseen();
            // A list is sent as its items: their fields, and the type says it is a list.
            case IArrayTypeSymbol array: return Of(array.ElementType) is { } item ? item with { Type = Text(type) } : null;
        }
        if (type is not INamedTypeSymbol { IsTupleType: false, TypeKind: TypeKind.Class or TypeKind.Struct or TypeKind.Interface } named || named.SpecialType != SpecialType.None) return null;
        if (named.IsAnonymousType) return Shape.Of(named.GetMembers().OfType<IPropertySymbol>(), false, null);
        var all = named.AllInterfaces.Prepend(named).ToList();
        if (all.Any(i => i.Name is "IDictionary" or "IReadOnlyDictionary")) return Shape.Unseen(Text(named));
        if (all.FirstOrDefault(i => i is { Name: "IEnumerable" or "IAsyncEnumerable", TypeArguments.Length: 1 }) is { } items)
            return Of(items.TypeArguments[0]) is { } item ? item with { Type = Text(named) } : null;
        // From a package: its members are not this repository's to list. A value of the base library (a date, an id) has no fields.
        if (!InSource(named)) return named.ContainingNamespace?.ToDisplayString() == "System" ? null : Shape.Unseen(Text(named));
        // What is declared as an interface or an abstract class is sent as whatever stands behind it.
        var open = named.TypeKind == TypeKind.Interface || named.IsAbstract;
        var members = new List<ISymbol>();
        var from = named.TypeKind == TypeKind.Interface ? all : Bases(named).ToList();
        foreach (var t in from)
        {
            if (!InSource(t)) { open = true; continue; }
            members.AddRange(t.GetMembers().Where(m => !m.IsStatic && m.DeclaredAccessibility == Accessibility.Public &&
                                                       m is IPropertySymbol { IsIndexer: false, GetMethod: not null } or IFieldSymbol && !Ignored(m)));
        }
        return Shape.Of(members, open, Text(named));
    }

    static IEnumerable<INamedTypeSymbol> Bases(INamedTypeSymbol type)
    {
        for (var b = type; b != null && b.SpecialType is not (SpecialType.System_Object or SpecialType.System_ValueType); b = b.BaseType) yield return b;
    }

    static string Text(ITypeSymbol type) => type.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat);

    /// <summary>The shape of a value that is serialised: by its type before any conversion to object.</summary>
    public static Shape? Value(IOperation? value) => Eval.Strip(value) is { ConstantValue.HasValue: false } v ? Of(v.Type) : null;

    static IOperation? First(IEnumerable<IArgumentOperation> arguments) =>
        arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Ordinal == 0)?.Value;

    /// <summary>The shape of a body given as content: JsonContent.Create(x), or new StringContent(JsonSerializer.Serialize(x)),
    /// also through a local. Null when it is not JSON the code builds from an object (a form, a stream, a text written out).</summary>
    public static Shape? Content(IOperation? content, int depth = 0)
    {
        content = Eval.Strip(content);
        if (content == null || content.ConstantValue.HasValue) return null;
        switch (content)
        {
            case IInvocationOperation { TargetMethod: { Name: "Create", ContainingType.Name: "JsonContent" } } made: return Value(First(made.Arguments));
            case IInvocationOperation { TargetMethod: { Name: "Serialize" or "SerializeObject", ContainingType.Name: "JsonSerializer" or "JsonConvert" } } text: return Value(First(text.Arguments));
            case IObjectCreationOperation { Type.Name: "StringContent" } made: return Content(First(made.Arguments), depth + 1);
            case IObjectCreationOperation or IInterpolatedStringOperation or IBinaryOperation or ILiteralOperation: return null;
            case ILocalReferenceOperation local when depth < 4 && Eval.Initializer(local.Local, content.SemanticModel) is { } start: return Content(start, depth + 1);
            // Built elsewhere: a parameter, a field, what a method gives.
            default: return Shape.Unseen();
        }
    }

    /// <summary>A call's value as it is handed on: through await, ConfigureAwait, a conversion, brackets and `?? throw`.</summary>
    static IOperation Whole(IOperation op)
    {
        while (op.Parent is IAwaitOperation or IConversionOperation or IParenthesizedOperation ||
               op.Parent is ICoalesceOperation c && c.Value == op ||
               op.Parent is IInvocationOperation { TargetMethod.Name: "ConfigureAwait" } wait && wait.Instance == op) op = op.Parent!;
        return op;
    }

    /// <summary>The local a call's value is kept in.</summary>
    static ILocalSymbol? Kept(IOperation op) => Whole(op) is var whole && whole.Parent is IVariableInitializerOperation { Parent: IVariableDeclaratorOperation declared } ? declared.Symbol
        : whole.Parent is ISimpleAssignmentOperation { Target: ILocalReferenceOperation target } set && set.Value == whole ? target.Local : null;

    static IEnumerable<ILocalReferenceOperation> Uses(IOperation within, ILocalSymbol local) => BodyDoors.Root(within).Descendants().OfType<ILocalReferenceOperation>()
        .Where(r => SymbolEqualityComparer.Default.Equals(r.Local, local) && !r.IsDeclaration && !(r.Parent is ISimpleAssignmentOperation set && set.Target == r));

    /// <summary>The body put on a request made with `new HttpRequestMessage(...)`: `Content = …` where it is made, or set on its local afterwards.</summary>
    public static Shape? RequestBody(IObjectCreationOperation request, IOperation? set)
    {
        if (set != null) return Content(set);
        if (Kept(request) is not { } local) return null;
        return Uses(request, local).Select(r => r.Parent is IPropertyReferenceOperation { Property.Name: "Content", Parent: ISimpleAssignmentOperation later } content && later.Target == content ? later.Value : null)
            .FirstOrDefault(v => v != null) is { } given ? Content(given) : null;
    }

    /// <summary>What the calling code reads of the answer to an HTTP call: the members read of what GetFromJsonAsync&lt;T&gt;
    /// gives, or of what ReadFromJsonAsync&lt;T&gt; gives for the response the call is kept in. Null when it is not read so.</summary>
    public static Shape? Reads(IOperation call)
    {
        if (call is IInvocationOperation { TargetMethod: { Name: "GetFromJsonAsync", TypeArguments: [var direct] } }) return ReadsOf(call, direct);
        // A request made first: the call is where it is sent.
        if (call is IObjectCreationOperation && Kept(call) is { } request)
            call = BodyDoors.Root(call).Descendants().OfType<IInvocationOperation>().FirstOrDefault(s => s.TargetMethod.Name is "SendAsync" or "Send" &&
                s.Arguments.Any(a => Eval.Strip(a.Value) is ILocalReferenceOperation r && SymbolEqualityComparer.Default.Equals(r.Local, request))) ?? call;
        if (call is not IInvocationOperation) return null;
        var response = Kept(call);
        foreach (var read in BodyDoors.Root(call).Descendants().OfType<IInvocationOperation>())
        {
            if (read.TargetMethod is not { Name: "ReadFromJsonAsync", TypeArguments: [var t] } || Eval.Strip(BodyDoors.Receiver(read)) is not IPropertyReferenceOperation { Property.Name: "Content", Instance: { } of }) continue;
            while (of is IParenthesizedOperation or IConversionOperation or IAwaitOperation || of is IInvocationOperation { TargetMethod.Name: "ConfigureAwait" })
                of = of switch { IParenthesizedOperation p => p.Operand, IConversionOperation c => c.Operand, IAwaitOperation a => a.Operation, _ => ((IInvocationOperation)of).Instance! };
            if (of == call || response != null && of is ILocalReferenceOperation kept && SymbolEqualityComparer.Default.Equals(kept.Local, response)) return ReadsOf(read, t);
        }
        return null;
    }

    static Shape ReadsOf(IOperation produced, ITypeSymbol type)
    {
        var read = new List<ISymbol>();
        var open = false;
        void Use(IOperation at)
        {
            while (at.Parent is IConversionOperation or IParenthesizedOperation) at = at.Parent;
            switch (at.Parent)
            {
                case IMemberReferenceOperation { Member: IPropertySymbol or IFieldSymbol } member when member.Instance == at: read.Add(member.Member); break;
                // `order?.Total`: the member read stands on the other side of the question mark.
                case IConditionalAccessOperation maybe when maybe.Operation == at:
                    if (maybe.WhenNotNull.DescendantsAndSelf().OfType<IMemberReferenceOperation>().FirstOrDefault(m => m.Instance is IConditionalAccessInstanceOperation) is { Member: IPropertySymbol or IFieldSymbol } first) read.Add(first.Member);
                    else open = true;
                    break;
                // Asked whether it is there, or thrown away: nothing of it is read.
                case IBinaryOperation { OperatorKind: BinaryOperatorKind.Equals or BinaryOperatorKind.NotEquals } or IExpressionStatementOperation: break;
                case IIsPatternOperation { Pattern: IConstantPatternOperation or INegatedPatternOperation { Pattern: IConstantPatternOperation } }: break;
                // Returned, stored or given whole to other code.
                default: open = true; break;
            }
        }
        if (Kept(produced) is { } local) foreach (var use in Uses(produced, local)) Use(use);
        else Use(Whole(produced));
        return Shape.Of(read, open, Of(type)?.Type ?? Text(type.WithNullableAnnotation(NullableAnnotation.None)));
    }

    // ---------------------------------------------------------------- what a handler answers

    static bool IsResult(ITypeSymbol type)
    {
        static bool Named(ITypeSymbol t) => t.Name is "IActionResult" or "IResult" or "IHttpActionResult" or "IConvertToActionResult" or "ActionResult" or "HttpResponseMessage" or "HttpResponseData";
        for (var b = type; b != null; b = b.BaseType) if (Named(b)) return true;
        return type.AllInterfaces.Any(Named);
    }

    /// <summary>TypedResults: Ok&lt;T&gt;, Created&lt;T&gt; and the like say what they hold.</summary>
    static ITypeSymbol? Typed(ITypeSymbol type) =>
        type is INamedTypeSymbol { TypeArguments: [var of], Name: "Ok" or "Created" or "CreatedAtRoute" or "Accepted" or "AcceptedAtRoute" or "JsonHttpResult", ContainingNamespace.Name: "HttpResults" } ? of : null;

    /// <summary>What a handler answers with when all goes well: its declared type when that is the data itself,
    /// otherwise what its returns give to Ok(…), Json(…), Created(…) and the like. Other statuses, views and files
    /// are not the answer's fields. Null when nothing of it is in sight.</summary>
    public static Shape? Answers(IMethodSymbol method, Func<IOperation?> body)
    {
        var declared = method.ReturnType;
        while (declared is INamedTypeSymbol { TypeArguments: [var of], Name: "Task" or "ValueTask" or "ActionResult" }) declared = of;
        var shapes = new List<Shape>();
        var unknown = false;
        if (Typed(declared) is { } typed) return Of(typed);
        if (declared is INamedTypeSymbol { Name: "Results", TypeArguments.Length: > 1 } either && either.TypeArguments.Select(Typed).OfType<ITypeSymbol>().ToList() is { Count: > 0 } held)
            shapes.AddRange(held.Select(Of).OfType<Shape>());
        else if (!method.ReturnsVoid && declared is not (IDynamicTypeSymbol or INamedTypeSymbol { Name: "Task" or "ValueTask", Arity: 0 }) && declared.SpecialType != SpecialType.System_Object && !IsResult(declared))
            return Of(declared);
        else if (body() is { } block)
            foreach (var returned in Returned(block)) Take(returned);
        if (shapes.Count == 0) return null;
        var one = shapes[0];
        if (shapes.All(s => s.Type == one.Type && s.Names.SequenceEqual(one.Names))) return one with { Open = one.Open || unknown };
        // Several answers of different shapes: which one a caller gets is not in sight, so the list is of them all, and open.
        var wire = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var s in shapes) foreach (var (name, written) in s.Wire) wire.TryAdd(name, written);
        var names = shapes.SelectMany(s => s.Names).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).Take(Shape.Most).ToList();
        foreach (var gone in wire.Keys.Except(names).ToList()) wire.Remove(gone);
        return new Shape(names, wire, true, null);

        void Take(IOperation? value)
        {
            for (value = Eval.Strip(value); value is IAwaitOperation waited; value = Eval.Strip(waited.Operation)) { }
            // A task handed back as it is (`return service.FindAsync(id)`) answers with what it holds.
            var type = value?.Type;
            while (type is INamedTypeSymbol { TypeArguments: [var held], Name: "Task" or "ValueTask" }) type = held;
            switch (value)
            {
                case null: return;
                case IConditionalOperation choice: Take(choice.WhenTrue); Take(choice.WhenFalse); return;
                case { ConstantValue.HasValue: true } or { Type: null }: return;
                case IInvocationOperation or IObjectCreationOperation when IsResult(type!):
                    var (name, arguments, own) = value is IInvocationOperation call ? (call.TargetMethod.Name, call.Arguments, InSource(call.TargetMethod))
                        : (type!.Name, ((IObjectCreationOperation)value).Arguments, InSource(type));
                    // A helper of the repository's own that builds the answer: what it gives is not followed.
                    if (own) { unknown = true; return; }
                    if (!name.StartsWith("Ok", StringComparison.Ordinal) && !name.StartsWith("Json", StringComparison.Ordinal) && !name.StartsWith("Created", StringComparison.Ordinal) && !name.StartsWith("Accepted", StringComparison.Ordinal)) return;
                    if (Value(arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Name is "value" or "data" or "content")?.Value) is { } given) shapes.Add(given);
                    return;
                default:
                    if (IsResult(type!)) unknown = true;
                    else if (Of(type) is { } plain) shapes.Add(plain);
                    return;
            }
        }
    }

    /// <summary>The values a body returns, not those of the lambdas and local functions written in it.</summary>
    static IEnumerable<IOperation> Returned(IOperation body)
    {
        foreach (var child in body.ChildOperations)
        {
            if (child is IReturnOperation { ReturnedValue: { } value }) yield return value;
            if (child is IAnonymousFunctionOperation or ILocalFunctionOperation) continue;
            foreach (var deeper in Returned(child)) yield return deeper;
        }
    }
}
