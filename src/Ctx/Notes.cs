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
                   string? Text = null, string? Extra = null, bool Flag = false, int Index = -1, List<string>? More = null);

/// <summary>Finds those things. Runs inside the same pass over the code as the core reader.</summary>
static partial class BodyNotes
{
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
                case IInvocationOperation i: Invocation(i, owner, notes, missed); break;
                case IObjectCreationOperation c: Creation(c, owner, notes, missed); break;
                case IPropertyReferenceOperation p: Property(p, owner, notes); break;
                case ISimpleAssignmentOperation a: Assignment(a, owner, notes, missed); break;
                case IEventAssignmentOperation e: Event(e, owner, notes); break;
                case IInvalidOperation x: Unresolved(x, owner, notes); break;
                case IThrowOperation t when Eval.Strip(t.Exception) is IObjectCreationOperation { Type: INamedTypeSymbol thrown }:
                    notes.Add(new Note("throws", owner, t.Syntax.GetLocation(), thrown.OriginalDefinition));
                    break;
                case IIsTypeOperation it: Catches(it.TypeOperand, it, owner, notes); break;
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
        if (given is ILocalReferenceOperation l) { local = l.Local; made = Eval.Strip(Eval.Initializer(l.Local, given.SemanticModel)) as IObjectCreationOperation; }
        if (made == null || made.Arguments.Any(a => IsCollection(a.Value.Type))) return false;
        if (made.Initializer?.Initializers.Any(x => x is not ISimpleAssignmentOperation { Target.Type: var set } || IsCollection(set)) == true) return false;
        if (local == null) return true;
        var root = given!;
        while (root.Parent != null) root = root.Parent;
        foreach (var use in root.Descendants().OfType<ILocalReferenceOperation>().Where(r => SymbolEqualityComparer.Default.Equals(r.Local, local) && !ReferenceEquals(r, given)))
        {
            // A method called on it (basket.AddItem), a collection of it reached (basket.Items.Add), or handed to something else.
            if (use.Parent is IInvocationOperation { Instance: var on } && ReferenceEquals(on, use)) return false;
            if (use.Parent is IPropertyReferenceOperation p && IsCollection(p.Type)) return false;
            if (use.Parent is IArgumentOperation) return false;
            if (use.Parent is ISimpleAssignmentOperation assigned && ReferenceEquals(assigned.Target, use)) return false;
        }
        return true;
    }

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
    static bool Writes(string name) =>
        name.StartsWith("Add", StringComparison.Ordinal) || name.StartsWith("Remove", StringComparison.Ordinal) || name.StartsWith("Update", StringComparison.Ordinal) ||
        name.StartsWith("Attach", StringComparison.Ordinal) || name.StartsWith("ExecuteDelete", StringComparison.Ordinal) || name.StartsWith("ExecuteUpdate", StringComparison.Ordinal);

    static ITypeSymbol? TypeOf(IOperation? op) => Eval.Strip(op) is ITypeOfOperation t ? t.TypeOperand : null;

    // ---------------------------------------------------------------- calls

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
        List<string>? Fresh() => NewAndEmpty(i.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && !(i.TargetMethod.IsExtensionMethod && i.Instance == null && a.Parameter?.Ordinal == 0))?.Value) ? [NewRow] : null;

        Relay(i, target, owner, notes);
        TextArguments(i.Arguments, target, owner, i.Syntax.GetLocation(), notes);

        // ---- a cache: the key a value is kept under, so the place that writes it and the place that reads it meet
        if (ns.StartsWith("Microsoft.Extensions.Caching", StringComparison.Ordinal) && CacheStore(container) is { } store && CacheUse(name) is var (reads, writes, removes) && (reads || writes))
            if (CacheKey(Arg(i, "key")) is { } cacheKey)
                notes.Add(new Note("cache", owner, loc, Text: cacheKey, Extra: store, Flag: removes, Index: (reads ? 1 : 0) + (writes ? 2 : 0)));
            else missed.Add((loc, "cache key not known while reading: worked out when the program runs", owner));

        // ---- a request handed to a mediator: the class that handles it is found once every project is read
        if (Dispatch.Sender(container, name) is { } mediator &&
            i.Arguments.Where(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter != null && a.Parameter.Type.Name != "CancellationToken")
                .Skip(i.Instance == null && target.IsExtensionMethod ? 1 : 0).FirstOrDefault()?.Value is { } handed &&
            Eval.Strip(handed)?.Type is { TypeKind: not TypeKind.Error } request)
            Add("dispatch", request, text: mediator, flag: name is "Send" or "SendAsync"); // a request sent, not a notification published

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
                if (IsType(service) && IsType(impl)) notes.Add(new Note("register", owner, loc, impl!.OriginalDefinition, service!.OriginalDefinition, lifetime, how, More: When(i.Syntax)));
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
        if (name == "ToTable" && (ns.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal) || ns.StartsWith("System.Data.Entity", StringComparison.Ordinal)))
        {
            var builder = Receiver(i)?.Type as INamedTypeSymbol;
            if (Eval.Strip(Receiver(i)) is null or IInstanceReferenceOperation) builder = owner.ContainingType ?? owner as INamedTypeSymbol;
            ITypeSymbol? mapped = null;
            for (var b = builder; b != null && mapped == null; b = b.BaseType)
                if (b.TypeArguments.Length == 1 && b.Name is "EntityTypeBuilder" or "EntityTypeConfiguration" or "OwnedNavigationBuilder") mapped = b.TypeArguments[0];
            if (IsType(mapped) && Eval.Constant(Arg(i, "name", "tableName")) is { } table) Add("to-table", mapped, text: table, extra: Eval.Constant(Arg(i, "schema", "schemaName")));
        }
        var on = Eval.Strip(Receiver(i))?.Type as INamedTypeSymbol;
        if (on is { Name: "DbSet" or "IDbSet", TypeArguments: [var row] } && IsType(row))
        {
            Add("table-use", row, flag: Writes(name), extra: name, more: Writes(name) ? Fresh() : null);
        }
        else if (on != null && Derives(on, "DbContext"))
        {
            if (name == "Set" && types.Length == 1 && IsType(types[0])) Add("table-use", types[0], extra: "Set");
            else if (name is "Add" or "AddAsync" or "Remove" or "Update" or "Attach" && Eval.Strip(i.Arguments.FirstOrDefault()?.Value)?.Type is { } changed && IsType(changed))
                Add("table-use", changed, flag: true, extra: name, more: Fresh());
        }
        // A repository of one entity: `IRepository<Basket>.AddAsync(basket)`. The table is the entity's, when it has one.
        else if (on is { TypeArguments: [var kept] } && IsType(kept) && kept.Locations.Any(l => l.IsInSource) &&
                 (on.Name.Contains("Repositor", StringComparison.Ordinal) || on.AllInterfaces.Any(x => x.Name.Contains("Repositor", StringComparison.Ordinal))))
            Add("repository-use", kept, flag: Writes(name) || name.StartsWith("Delete", StringComparison.Ordinal) || name.StartsWith("Save", StringComparison.Ordinal) || name.StartsWith("Insert", StringComparison.Ordinal), extra: $"{on.Name}<{kept.Name}>.{name}", more: Fresh());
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
                notes.Add(new Note("migration", owner, loc, Text: table, Extra: what, More: MigrationDetail(i, name, types)));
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
            var text = Query.MaskCode(Regex.Replace(test.ToString(), @"\s+", " "));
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
        if (p.Property.IsIndexer && p.Arguments.Length == 1 && Eval.Constant(p.Arguments[0].Value) is { } key)
        {
            if (IsConfiguration(p.Instance?.Type) && Section(p.Instance) is { } section)
                notes.Add(new Note("config-read", owner, loc, Text: Join(section, key)));
            // ConfigurationManager.AppSettings["key"] and .ConnectionStrings["name"]: the old web.config way.
            else if (Eval.Strip(p.Instance) is IPropertyReferenceOperation { Property: { Name: "AppSettings" or "ConnectionStrings", ContainingType.Name: "ConfigurationManager" or "WebConfigurationManager" } from })
                notes.Add(new Note("config-read", owner, loc, Text: (from.Name == "AppSettings" ? "appSettings:" : "ConnectionStrings:") + key));
            return;
        }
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
    }

    // ---------------------------------------------------------------- SQL

    [GeneratedRegex(@"(?is)\b(from|join|into|update|table|truncate\s+table|merge(?:\s+into)?|exec|execute|call)\s+((?:[\[""`]?[A-Za-z_#@][\w$#@]*[\]""`]?\s*\.\s*){0,2}[\[""`]?[A-Za-z_#][\w$#]*[\]""`]?)")]
    private static partial Regex SqlTable();
    [GeneratedRegex(@"^\s*[\[""`]?[A-Za-z_][\w.\[\]""`]*\s*$")]
    private static partial Regex SqlName();
    [GeneratedRegex(@"(?is)^\s*(\w+)")]
    private static partial Regex FirstWord();
    [GeneratedRegex(@"(?s)/\*.*?\*/|--[^\n]*")]
    private static partial Regex SqlComment();
    [GeneratedRegex(@"(?i)\bnext\s+value\s+for\s+([\[\]\w.""`]+)|\bnextval\s*\(\s*'([\w.""]+)'")]
    private static partial Regex SqlSequence();

    static readonly HashSet<string> NotTables = new(StringComparer.OrdinalIgnoreCase)
        { "select", "set", "where", "values", "dual", "openjson", "unnest", "lateral", "only", "if", "exists", "as", "on", "into", "table", "sp_executesql" };

    /// <summary>The tables a piece of SQL touches, as "reads Orders;writes OrderItems". Only the table names
    /// and what is done to them are kept: the SQL itself can hold data, so it stays in the code.</summary>
    public static string? Tables(string sql)
    {
        sql = SqlComment().Replace(sql, " ");
        if (SqlName().IsMatch(sql)) return "calls " + Table(sql); // a stored procedure named on its own
        var verb = FirstWord().Match(sql).Groups[1].Value.ToLowerInvariant();
        var found = new List<string>();
        // A number taken from a sequence: `SELECT NEXT VALUE FOR catalog_hilo`.
        foreach (Match m in SqlSequence().Matches(sql))
            if (Table(m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value) is { Length: > 0 } sequence && !found.Contains($"takes {sequence}")) found.Add($"takes {sequence}");
        foreach (Match m in SqlTable().Matches(sql))
        {
            var word = Regex.Replace(m.Groups[1].Value.ToLowerInvariant(), @"\s+", " ");
            var table = Table(m.Groups[2].Value);
            if (table.Length == 0 || NotTables.Contains(table) || table.StartsWith('@') || table.StartsWith('#')) continue;
            var what = word switch
            {
                "exec" or "execute" or "call" => "calls",
                "into" or "update" or "truncate table" or "merge" or "merge into" => "writes",
                "table" => verb is "create" or "alter" or "drop" ? "writes" : "reads",
                "from" => verb == "delete" && found.Count == 0 ? "writes" : "reads",
                _ => "reads",
            };
            if (!found.Contains($"{what} {table}")) found.Add($"{what} {table}");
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
        var sql = Eval.Plain(Eval.Text(text));
        var tables = sql == null ? null : Tables(sql);
        if (tables == null) { if (sql == null || sql.Trim().Length < 3 || sql.Contains("{}", StringComparison.Ordinal)) missed.Add((loc, NoSql, owner)); return; }
        notes.Add(new Note("sql", owner, loc, Text: tables, Extra: via));
    }
}
