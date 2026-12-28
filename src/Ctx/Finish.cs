using Microsoft.CodeAnalysis;

namespace Ctx;

// What can only be said once every project has been read: an address needs the config files and the client
// registrations, a table needs the model and its fluent configuration, a message handed to a wrapper needs
// the wrapper's callers.
public sealed partial class CoreReader
{
    readonly List<(Seen S, bool Test)> _seen = [];
    readonly List<(Note N, bool Test)> _notes = [];
    readonly List<(string Owner, string Target, string File, int From, int To, int Start, int End)> _nullBranches = [];
    /// <summary>Where in its file each use behind a fact is written (start and end, in characters): a line can hold a null check's
    /// block and code after it, and only what is inside the block does not run.</summary>
    readonly Dictionary<Edge, List<(int Start, int End)>> _written = new(ReferenceEqualityComparer.Instance);
    readonly HashSet<string> _neverNull = new(StringComparer.Ordinal), _maybeNull = new(StringComparer.Ordinal);
    readonly List<(INamedTypeSymbol Context, IPropertySymbol Set, INamedTypeSymbol Row)> _dbSets = [];
    internal readonly List<(string Owner, string Controller, string? Name, bool Partial, string File, int Line)> ViewCalls = [];
    /// <summary>Addresses given to pages in code: `routes.MapPageRoute("x", "Catalog/Edit/{id}", "~/Catalog/Edit.aspx")`.</summary>
    internal readonly List<(string Template, string Page, string File, int Line)> PageRoutes = [];
    ConfigStore _config = new();

    static readonly SymbolEqualityComparer Same = SymbolEqualityComparer.Default;

    // ---------------------------------------------------------------- what the declarations say about data and WCF

    static bool Derives(ITypeSymbol? type, params string[] names)
    {
        for (var b = type?.BaseType; b != null; b = b.BaseType) if (names.Contains(b.Name)) return true;
        return false;
    }

    static string? Contract(INamedTypeSymbol iface) =>
        iface.GetAttributes().FirstOrDefault(a => a.AttributeClass?.Name is "ServiceContractAttribute" or "ServiceContract") is { } a
            ? a.NamedArguments.FirstOrDefault(n => n.Key == "Name").Value.Value as string ?? iface.Name : null;

    void ReadShape(INamedTypeSymbol type)
    {
        if (type.TypeKind != TypeKind.Class) return;
        if (Derives(type, "DbContext", "IdentityDbContext", "ObjectContext"))
            foreach (var p in type.GetMembers().OfType<IPropertySymbol>())
                if (p.Type is INamedTypeSymbol { Name: "DbSet" or "IDbSet" or "ObjectSet", TypeArguments: [INamedTypeSymbol row] }) _dbSets.Add((type, p, row));
        if (Derives(type, "Migration", "DbMigration"))
        {
            var e = facts.Entities[DeclareSymbol(type)];
            e.Attrs["migration"] = type.GetAttributes().FirstOrDefault(a => a.AttributeClass?.Name is "MigrationAttribute" or "Migration") is { } m && AttrArg(m) is { } id ? id : type.Name;
        }
        // WCF: a class behind a service contract serves it; a generated proxy (ClientBase<T>) calls it.
        var entity = new Lazy<Entity>(() => facts.Entities[DeclareSymbol(type)]);
        var proxy = false;
        for (var b = type.BaseType; b != null; b = b.BaseType)
            // gRPC clients derive from a ClientBase too: only the one of WCF counts here.
            if (b.Name == "ClientBase" && b.TypeArguments is [INamedTypeSymbol called] &&
                (Contract(called) != null || (b.ContainingNamespace?.ToDisplayString() ?? "") is "System.ServiceModel" or "CoreWCF") && (Contract(called) ?? called.Name) is { } name)
            {
                Wcf(entity.Value.Id, "calls_wcf", name, entity.Value.File, entity.Value.LineStart);
                Operations(called, name, "calls_wcf");
                proxy = true;
            }
        if (!proxy && !type.IsAbstract)
            foreach (var iface in type.AllInterfaces)
                if (Contract(iface) is { } served)
                {
                    Wcf(entity.Value.Id, "serves_wcf", served, entity.Value.File, entity.Value.LineStart);
                    Written(facts.Entities[$"wcf:service:{served}"], iface);
                    Operations(iface, served, "serves_wcf");
                }

        // A service and its calls are where the contract declares them (the first one read, when two applications share a contract).
        void Written(Entity e, ISymbol declared)
        {
            if (e.File != null || declared.Locations.FirstOrDefault(l => l.IsInSource) is not { } at || RepoPath(at.SourceTree?.FilePath) is not { } file) return;
            e.File = file;
            e.LineStart = e.LineEnd = at.GetLineSpan().StartLinePosition.Line + 1;
        }

        // Each operation of the contract by itself, so a call of one is followed to the method that answers it.
        void Operations(INamedTypeSymbol contract, string name, string rel)
        {
            var all = contract.GetMembers().OfType<IMethodSymbol>().Where(m => m.MethodKind == MethodKind.Ordinary).ToList();
            foreach (var op in all)
            {
                if (type.FindImplementationForInterfaceMember(op) is not IMethodSymbol with || !Same.Equals(with.ContainingType, type) || !InRepo(with)) continue;
                var bare = op.Name.EndsWith("Async", StringComparison.Ordinal) && all.Any(o => o.Name == op.Name[..^5]) ? op.Name[..^5] : op.Name;
                var method = facts.Entities[DeclareSymbol(with)];
                var operation = facts.Entity($"wcf:operation:{name}/{bare}", "wcf_operation", $"{name}/{bare}");
                if (rel == "serves_wcf") Written(operation, op);
                Door(facts.Edge(method.Id, rel, operation.Id, method.File, method.LineStart), "WCF");
            }
        }
    }

    // ---------------------------------------------------------------- finishing

    (string File, int Line, string Src)? Site(ISymbol owner, Location location)
    {
        if (RazorSite(location) is { } razor) return razor;
        var file = RepoPath(location.SourceTree?.FilePath);
        if (file == null || !InRepo(owner)) return null; // generated during the build
        return (file, location.GetLineSpan().StartLinePosition.Line + 1, DeclareSymbol(owner));
    }

    Entity ConfigKey(string key) => facts.Entity(ConfigFiles.KeyId(key), "config_key", key);

    /// <summary>The kind of change a method makes to its rows: RemoveRange and ExecuteDeleteAsync delete, AddAsync inserts.</summary>
    /// <summary>SQL a generic class names after the type it is used with: Repository&lt;Cipher, Guid&gt;.DeleteAsync runs
    /// [dbo].[Cipher_DeleteById]. Each call through a closed type, or through an interface the class implements, gets
    /// the procedure of its own type. One with no .sql file is dropped once the .sql files are read (SqlFiles.Prune).</summary>
    void NamedAfterType(List<(Note N, bool Test)> notes)
    {
        var templates = new Dictionary<IMethodSymbol, List<(string Text, string? Via)>>(SymbolEqualityComparer.Default);
        foreach (var (n, _) in notes)
            if (n.Kind == "sql-template" && n.Owner is IMethodSymbol m)
            {
                if (!templates.TryGetValue(m.OriginalDefinition, out var list)) templates[m.OriginalDefinition] = list = [];
                list.Add((n.Text!, n.Extra));
            }
        if (templates.Count == 0) return;
        // An interface method a generic method answers for, with where each type parameter of its class sits among the interface's.
        var through = new Dictionary<IMethodSymbol, (IMethodSymbol Impl, int[] At)>(SymbolEqualityComparer.Default);
        foreach (var m in templates.Keys)
            foreach (var iface in m.ContainingType.AllInterfaces)
                foreach (var im in iface.GetMembers(m.Name).OfType<IMethodSymbol>())
                    if (SymbolEqualityComparer.Default.Equals(m.ContainingType.FindImplementationForInterfaceMember(im)?.OriginalDefinition, m))
                        through.TryAdd(im.OriginalDefinition, (m, m.ContainingType.TypeParameters.Select(tp => iface.TypeArguments.ToList().FindIndex(a => SymbolEqualityComparer.Default.Equals(a, tp))).ToArray()));
        foreach (var (n, test) in notes)
        {
            if (n.Kind != "generic-call" || n.A is not IMethodSymbol def || n.More is not { } given) continue;
            IMethodSymbol? impl = null;
            List<string>? args = null;
            if (templates.ContainsKey(def)) (impl, args) = (def, given);
            else if (through.TryGetValue(def, out var t)) (impl, args) = (t.Impl, t.At.Select(j => j >= 0 && j < given.Count ? given[j] : "{}").ToList());
            if (impl == null || args == null || Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            _inTests = test;
            foreach (var (text, via) in templates[impl])
            {
                if (Eval.Plain(Eval.Close(text, args)) is not { } sql || BodyNotes.Tables(sql) is not { } found) continue;
                foreach (var part in found.Split(';').Where(p => p.StartsWith("calls ", StringComparison.Ordinal)))
                {
                    var name = part[6..];
                    var edge = facts.Edge(src, "calls_procedure", facts.Entity($"db:procedure:{name.ToLowerInvariant()}", "db_procedure", name).Id, file, line);
                    edge.Attrs["via"] = via ?? "SQL in code";
                    edge.Attrs["named_after"] = string.Join(", ", Eval.NamedAfter(text, args));
                }
            }
        }
    }

    static string? OpOf(string? method) => method switch
    {
        null => null,
        _ when method.StartsWith("Remove", StringComparison.Ordinal) || method.StartsWith("Delete", StringComparison.Ordinal) || method.StartsWith("ExecuteDelete", StringComparison.Ordinal) => "delete",
        _ when method.StartsWith("Add", StringComparison.Ordinal) || method.StartsWith("Insert", StringComparison.Ordinal) || method.StartsWith("Create", StringComparison.Ordinal) => "insert",
        _ when method.StartsWith("Update", StringComparison.Ordinal) || method.StartsWith("ExecuteUpdate", StringComparison.Ordinal) || method.StartsWith("Attach", StringComparison.Ordinal) => "update",
        _ => null,
    };

    /// <summary>A class of the application's entities: it derives from a BaseEntity or Entity of the application, or implements IEntity.</summary>
    static bool EntityKind(INamedTypeSymbol t)
    {
        for (var b = t.BaseType; b != null; b = b.BaseType)
            if (b.Locations.Any(l => l.IsInSource) && b.Name.EndsWith("Entity", StringComparison.Ordinal)) return true;
        return t.AllInterfaces.Any(i => i.Name is "IEntity" or "IAggregateRoot");
    }

    Entity Table(string name, string? schema = null, string provenance = "parsed")
    {
        // Keyed by its schema when one is named: two modules can each have a Members table. SqlFiles.Unify makes
        // one table again of a name found in one schema only, so Orders and ordering.Orders stay one.
        var dot = name.LastIndexOf('.');
        if (dot > 0) { schema ??= name[..dot]; name = name[(dot + 1)..]; }
        if (schema != null) schema = schema[(schema.LastIndexOf('.') + 1)..];
        if (string.IsNullOrEmpty(schema) || SqlFiles.DefaultSchemas.Contains(schema)) schema = null;
        var e = facts.Entity($"db:table:{(schema != null ? $"{schema}.{name}" : name).ToLowerInvariant()}", "db_table", name, provenance: provenance);
        if (schema != null) e.Attrs["schema"] = schema;
        return e;
    }

    void Finish()
    {
        var notes = _notes.OrderBy(x => x.N.Location.SourceTree?.FilePath, StringComparer.Ordinal).ThenBy(x => x.N.Location.SourceSpan.Start)
            .ThenBy(x => x.N.Kind, StringComparer.Ordinal).ThenBy(x => x.N.Text, StringComparer.Ordinal).ThenBy(x => x.N.Index).ToList();
        IEnumerable<(Note N, bool Test)> Of(string kind) => notes.Where(x => x.N.Kind == kind);

        // ---- which options class is filled from which config section
        var binds = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var (n, _) in Of("config-bind"))
        {
            if (!binds.TryGetValue(IdOf(n.A!), out var sections)) binds[IdOf(n.A!)] = sections = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            sections.Add(n.Text!);
        }
        string? Option(string type, string property, string file) =>
            binds.TryGetValue(type, out var sections) && sections.Count == 1 ? _config.Get(sections.First() + ":" + property, file) : null;
        string Fill(string text, string file, List<string>? used = null) =>
            Eval.Resolve(text, k => _config.Get(k, file), (t, p) => Option(t, p, file), used);

        // ---- the address a typed HTTP client starts every call with
        var bases = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var (n, _) in Of("base-address"))
        {
            if (RepoPath(n.Location.SourceTree?.FilePath) is not { } file) continue;
            var address = Redact.Value(Fill(n.Text!, file));
            if (Routes.CallPath(address) is (null, null)) continue;
            if (!bases.TryGetValue(IdOf(n.A!), out var set)) bases[IdOf(n.A!)] = set = new HashSet<string>(StringComparer.Ordinal);
            set.Add(address);
        }

        // ---- an address or a name that a method is given by its callers
        var allTextArgs = notes.Where(x => x.N.Kind == "text-arg").ToLookup(x => (IdOf(x.N.A!), x.N.Index));
        var textArgs = notes.Where(x => x.N.Kind == "text-arg" && !x.N.Flag).ToLookup(x => (IdOf(x.N.A!), x.N.Index));
        var methodArgs = notes.Where(x => x.N.Kind == "method-arg").ToLookup(x => (IdOf(x.N.A!), x.N.Index));
        var declaredBy = facts.Edges.Values.Where(e => e.Rel is "implements" or "overrides").ToLookup(e => e.Src, e => e.Dst, StringComparer.Ordinal);
        List<(string Text, Note? At, bool Test)> Expand(string text, Note? at, bool test, int depth)
        {
            if (Eval.Parameter(text) is not var (start, length, method, ordinal)) return [(text, at, test)];
            string With(string value) => text[..start] + value + text[(start + length)..];
            // Callers may hold the interface or the base class rather than the class the call is written in.
            var callers = new[] { method }.Concat(declaredBy[method]).SelectMany(m => textArgs[(m, ordinal)]).Take(200).ToList();
            if (callers.Count == 0 || depth >= 3) return Expand(With("{}"), at, test, depth);
            return callers.SelectMany(c => Expand(With(c.N.Text!), c.N, c.Test, depth + 1)).Take(500).ToList();
        }

        // ---- ways in and out
        var guardsOn = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        // The groups a mapping helper is called on: their prefixes go in front of what it maps on the builder it is given.
        var groupsOf = _seen.Where(x => x.S.Kind == "prefix" && x.S.Handler != null).GroupBy(x => IdOf(x.S.Handler!.OriginalDefinition), StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Select(x => (Prefix: x.S.Text, x.S.Version, x.S.Partial)).Distinct().ToList(), StringComparer.Ordinal);
        var fastPrefixes = Of("fastendpoints-prefix").Select(x => x.N.Text!.Trim('/')).Where(t => t.Length > 0).Distinct(StringComparer.Ordinal).ToList();
        foreach (var (s, test) in _seen.OrderBy(x => x.S.Location.SourceTree?.FilePath, StringComparer.Ordinal).ThenBy(x => x.S.Location.SourceSpan.Start)
                     .ThenBy(x => x.S.Rel, StringComparer.Ordinal).ThenBy(x => x.S.Text, StringComparer.Ordinal))
        {
            if (Site(s.Owner, s.Location) is not var (file, line, src)) continue;
            _inTests = test;
            switch (s.Kind)
            {
                case "guard" when s.Handler != null && InRepo(s.Handler):
                    var guarded = DeclareSymbol(s.Handler);
                    if (!guardsOn.TryGetValue(guarded, out var given)) guardsOn[guarded] = given = [];
                    given.AddRange(s.Text.Split('\n'));
                    break;
                case "http" when s.Rel == "serves_http":
                    var space = s.Text.IndexOf(' ');
                    var named = s.Handler != null && InRepo(s.Handler);
                    var (path, partial) = (s.Text[(space + 1)..], s.Partial);
                    // One prefix for every endpoint; with several apps that set different ones, which applies is not known.
                    if (s.Via == "FastEndpoints" && fastPrefixes.Count > 0)
                        (path, partial) = fastPrefixes.Count == 1 ? ("/" + fastPrefixes[0] + "/" + path.TrimStart('/'), partial) : (path, true);
                    // Mapped by a helper with the pattern its callers give it: the route is served at each caller.
                    if (Eval.Parameter(path) is var (pStart, pLength, pMethod, pOrdinal) &&
                        new[] { pMethod }.Concat(declaredBy[pMethod]).SelectMany(m => allTextArgs[(m, pOrdinal)]).Take(200).ToList() is { Count: > 0 } mappers)
                    {
                        foreach (var c in mappers)
                        {
                            if (Site(c.N.Owner, c.N.Location) is not var (cFile, cLine, caller)) continue;
                            _inTests = c.Test;
                            var handler = s.HandlerParam < 0 ? null
                                : methodArgs[(IdOf(c.N.A!), s.HandlerParam)].FirstOrDefault(m => m.N.Location.Equals(c.N.Location)).N?.B;
                            var inRepo = handler != null && InRepo(handler);
                            Serve(inRepo ? DeclareSymbol(handler!) : caller, s.Text[..space], Eval.Plain(path[..pStart] + c.N.Text + path[(pStart + pLength)..])!,
                                  $"{s.Via}, mapped through {s.Owner.Name}", cFile, cLine, partial, mappedIn: inRepo ? facts.Entities[caller].Name : null, answers: Answers(handler), takes: BodyType(handler));
                        }
                        break;
                    }
                    path = Eval.Plain(path)!;
                    // A lambda's answer was read where it is written; a method's is read now.
                    var answers = s.Gives ?? Answers(s.HandsTo) ?? Answers(s.Handler);
                    if (partial && groupsOf.TryGetValue(IdOf(s.Owner.OriginalDefinition), out var groups))
                    {
                        foreach (var g in groups)
                            Serve(named ? DeclareSymbol(s.Handler!) : src, s.Text[..space], g.Prefix.TrimEnd('/') + "/" + path.TrimStart('/'), s.Via, file, line, g.Partial,
                                  mappedIn: named ? facts.Entities[src].Name : null, body: s.Body,
                                  handsTo: s.HandsTo != null && InRepo(s.HandsTo) ? DeclareSymbol(s.HandsTo) : null, version: s.Version ?? g.Version, checks: s.Checks, answers: answers, takes: BodyType(s.Handler ?? s.Lambda ?? s.HandsTo));
                        break;
                    }
                    Serve(named ? DeclareSymbol(s.Handler!) : src, s.Text[..space], path, s.Via, file, line, partial,
                          mappedIn: named ? facts.Entities[src].Name : null, body: s.Body,
                          // A lambda that only hands the request over: the method it hands it to answers the route.
                          handsTo: s.HandsTo != null && InRepo(s.HandsTo) ? DeclareSymbol(s.HandsTo) : null, version: s.Version, checks: s.Checks, answers: answers, takes: BodyType(s.Handler ?? s.Lambda ?? s.HandsTo));
                    break;
                case "http":
                    var holder = (s.Owner as INamedTypeSymbol ?? s.Owner.ContainingType)?.OriginalDefinition;
                    var start = holder != null && bases.TryGetValue(IdOf(holder), out var known) && known.Count == 1 ? known.First() : null;
                    foreach (var x in Expand(s.Text, null, test, 0))
                    {
                        if (x.At == null) { HttpCall(src, x.Text, s.Via, file, line, Fill, start, s.Gives, s.Reads); continue; }
                        if (Site(x.At.Owner, x.At.Location) is not var (callerFile, callerLine, caller)) continue;
                        _inTests = x.Test;
                        HttpCall(caller, x.Text, $"{s.Via}, sent through {s.Owner.Name}", callerFile, callerLine, Fill, start, s.Gives, s.Reads);
                    }
                    break;
                case "queue":
                    foreach (var x in Expand(s.Text, null, test, 0))
                    {
                        var (qFile, qLine, qSrc, through) = (file, line, src, "");
                        if (x.At != null)
                        {
                            if (Site(x.At.Owner, x.At.Location) is not var (callerFile, callerLine, caller)) continue;
                            (qFile, qLine, qSrc, through) = (callerFile, callerLine, caller, $", sent through {s.Owner.Name}");
                            _inTests = x.Test;
                        }
                        var used = new List<string>();
                        var name = Fill(x.Text, qFile, used);
                        var queued = Queue(qSrc, s.Rel, name, s.Via + through + (used.Count > 0 ? $", name from config ({string.Join(", ", used.Distinct())})" : ""), qFile, qLine, inferred: used.Count > 0);
                        if (queued != null) s.Gives?.Put(queued, "sends");
                    }
                    break;
                case "message":
                    if (Target(s.Type!, allowSystem: true) is { } message)
                    {
                        var sent = facts.Edge(src, s.Rel, message, file, line, s.Via == BodyDoors.OwnBusLabel ? "inferred" : "parsed").Rule("bus.own-wrapper");
                        Door(sent, s.Via);
                        s.Gives?.Put(sent, "sends");
                    }
                    else facts.Gap(BodyDoors.NoMessageType, src, file, line);
                    break;
                case "grpc":
                    var wire = Grpc(src, s.Rel, GrpcName((INamedTypeSymbol)s.Type!) + (s.Key.Length > 0 ? "/" + s.Key : ""), file, line);
                    if (s.Host != null) wire.Attrs["host"] = s.Host;
                    break;
            }
        }
        // Guards given to a mapping helper: on every route it maps, by a lambda in it or by a method it names.
        foreach (var (helper, given) in guardsOn)
        {
            var helperName = facts.Entities[helper].Name;
            foreach (var e in facts.Edges.Values.Where(e => e.Rel == "serves_http" && (e.Src == helper || e.Attrs.GetValueOrDefault("mapped_in") as string == helperName)))
            {
                var checks = e.Attrs.GetValueOrDefault("checks") as List<string> ?? [];
                e.Attrs["checks"] = checks.Concat(given).Distinct().ToList();
            }
        }

        // ---- tables: the model first, so uses of a class can be turned into uses of its table
        var toTable = new Dictionary<string, (string Name, string? Schema)>(StringComparer.Ordinal);
        var namedAt = new Dictionary<string, (string File, int Line)>(StringComparer.Ordinal); // where ToTable gives the name
        foreach (var (n, _) in Of("to-table"))
            if (toTable.TryAdd(IdOf(n.A!), (n.Text!, n.Extra)) && Site(n.Owner, n.Location) is var (toFile, toLine, _)) namedAt[IdOf(n.A!)] = (toFile, toLine);
        // The schema a context gives the tables that name none (HasDefaultSchema), when its code names one and only one.
        var defaultSchemas = Of("default-schema").Where(x => x.N.A != null).GroupBy(x => IdOf(x.N.A!.OriginalDefinition), StringComparer.Ordinal)
            .Where(g => g.Select(x => x.N.Text).Distinct(StringComparer.Ordinal).Count() == 1).ToDictionary(g => g.Key, g => g.First().N.Text!, StringComparer.Ordinal);
        // Columns the model configuration names (Property(...).HasColumnName(...)), by the class they are of, in the order written.
        var fluentColumns = Of("column").Where(x => x.N.A != null).OrderBy(x => x.N.Location.SourceTree?.FilePath, StringComparer.Ordinal).ThenBy(x => x.N.Location.SourceSpan.Start)
            .ToLookup(x => IdOf(x.N.A!.OriginalDefinition), x => x.N, StringComparer.Ordinal);
        var mapped = new Dictionary<string, string>(StringComparer.Ordinal); // row type id -> table id
        var rows = new List<INamedTypeSymbol>();
        void Map(INamedTypeSymbol row, string fallback, string? file, int? line, string? context, string? property, string? defaultSchema = null)
        {
            row = row.OriginalDefinition;
            var id = IdOf(row);
            if (mapped.ContainsKey(id) || Target(row, allowSystem: true) is not { } typeId) return;
            var attr = row.GetAttributes().FirstOrDefault(a => a.AttributeClass?.Name is "TableAttribute" or "Table");
            var (name, schema) = toTable.TryGetValue(id, out var fluent) ? fluent
                : attr != null && AttrArg(attr) is { } named ? (named, attr.NamedArguments.FirstOrDefault(x => x.Key == "Schema").Value.Value as string)
                : (fallback, null);
            name = BodyNotes.Table(name);
            if (schema == null && !name.Contains('.')) schema = defaultSchema;
            var table = Table(name, schema);
            mapped[id] = table.Id;
            rows.Add(row);
            var type = facts.Entities[typeId];
            table.File ??= type.File;
            table.LineStart ??= type.LineStart;
            table.LineEnd ??= type.LineStart;
            // The line that gives the table its name is the proof, when there is one; the DbSet is said beside it.
            if (namedAt.TryGetValue(id, out var at)) (file, line) = (at.File, at.Line);
            var edge = facts.Edge(typeId, "maps_to", table.Id, file ?? type.File, line ?? type.LineStart);
            if (namedAt.ContainsKey(id)) edge.Attrs["named_by"] = "ToTable";
            if (context != null) edge.Attrs["context"] = context;
            if (property != null) edge.Attrs["property"] = property;
            var columns = Columns(row, fluentColumns[id]);
            if (columns.Count > 0) table.Attrs["columns"] = columns;
        }
        foreach (var (context, set, row) in _dbSets.OrderBy(d => IdOf(d.Set), StringComparer.Ordinal))
        {
            var at = RepoLocation(set)?.GetLineSpan();
            Map(row, set.Name, RepoPath(at?.Path), at?.StartLinePosition.Line + 1, context.Name, set.Name, defaultSchemas.GetValueOrDefault(IdOf(context.OriginalDefinition)));
        }
        foreach (var (n, _) in Of("to-table"))
            if (n.A is INamedTypeSymbol configured && Site(n.Owner, n.Location) is var (file, line, _)) Map(configured, configured.Name, file, line, null, null);
        // Relations: a property whose type is another mapped class, or a collection of one.
        // A collection is saved with the row that holds it: Order.OrderItems goes into OrderItems when the order is saved.
        var held = new Dictionary<string, List<(string Table, string By)>>(StringComparer.Ordinal);
        foreach (var row in rows)
        foreach (var p in Properties(row))
        {
            var one = p.Type as INamedTypeSymbol;
            var many = one?.TypeArguments.Length == 1 && one.AllInterfaces.Concat([one]).Any(i => i.Name == "IEnumerable") ? one.TypeArguments[0] as INamedTypeSymbol
                : (p.Type as IArrayTypeSymbol)?.ElementType as INamedTypeSymbol;
            var other = many ?? one;
            if (other == null || !mapped.ContainsKey(IdOf(other.OriginalDefinition)) || Target(row) is not { } from || Target(other.OriginalDefinition) is not { } to) continue;
            var at = RepoLocation(p)?.GetLineSpan();
            var edge = facts.Edge(from, "relates_to", to, RepoPath(at?.Path), at?.StartLinePosition.Line + 1);
            edge.Attrs["property"] = p.Name;
            edge.Attrs["kind"] = many != null ? "many" : "one";
            if (many == null || mapped[IdOf(row)] == mapped[IdOf(other.OriginalDefinition)]) continue;
            if (!held.TryGetValue(mapped[IdOf(row)], out var below)) held[mapped[IdOf(row)]] = below = [];
            if (!below.Any(x => x.Table == mapped[IdOf(other.OriginalDefinition)])) below.Add((mapped[IdOf(other.OriginalDefinition)], $"{row.Name}.{p.Name}"));
        }
        // What the database does to a row's rows when it is deleted: OnDelete(DeleteBehavior.Cascade) in the model snapshot or the configuration.
        foreach (var (n, _) in Of("on-delete").OrderBy(x => x.N.Location.SourceTree?.FilePath, StringComparer.Ordinal).ThenBy(x => x.N.Location.SourceSpan.Start))
        {
            if (!mapped.TryGetValue(IdOf(n.A!.OriginalDefinition), out var principalTable) || !mapped.TryGetValue(IdOf(n.B!.OriginalDefinition), out var dependentTable)
                || principalTable == dependentTable || Site(n.Owner, n.Location) is not var (deleteFile, deleteLine, _)) continue;
            var link = facts.Edge(dependentTable, "relates_to", principalTable, deleteFile, deleteLine);
            link.Attrs.TryAdd("on_delete", n.Text!);
            if (n.Extra != null) link.Attrs.TryAdd("property", n.Extra);
        }
        // Rows of a kind the code marks deleted instead of removing (entity is ISoftDeletable): their deletes are soft.
        var softKinds = notes.Where(x => x.N.Kind == "soft-delete").Select(x => IdOf(x.N.A!)).ToHashSet(StringComparer.Ordinal);
        string? SoftBy(ISymbol row)
        {
            if (softKinds.Count == 0 || row is not INamedTypeSymbol t) return null;
            for (var b = t; b != null; b = b.BaseType)
            {
                if (softKinds.Contains(IdOf(b.OriginalDefinition))) return b.Name;
                if (b.Interfaces.FirstOrDefault(i => softKinds.Contains(IdOf(i.OriginalDefinition))) is { } i) return i.Name;
            }
            return t.AllInterfaces.FirstOrDefault(i => softKinds.Contains(IdOf(i.OriginalDefinition)))?.Name;
        }
        void Soft(Edge e, ISymbol row)
        {
            if (e.Attrs.GetValueOrDefault("op") as string == "delete" && SoftBy(row) is { } by) { e.Attrs["op"] = "soft delete"; e.Attrs["soft"] = by; }
        }

        // Only the collections the code fills, when it shows which (Holds): a row mapped from a DTO saves none it leaves empty.
        void WithHeld(string src, string table, string file, int line, List<string>? more, int depth = 0)
        {
            if (depth > 2 || !held.TryGetValue(table, out var below)) return;
            var only = depth == 0 && more is [BodyNotes.Holds, .. var lists] ? lists : null;
            foreach (var (child, by) in below)
            {
                if (only != null && !only.Contains(by[(by.LastIndexOf('.') + 1)..], StringComparer.Ordinal)) continue;
                var known = facts.Edges.Count;
                var edge = facts.Edge(src, "writes_table", child, file, line, "inferred").Rule("ef.saved-with-parent");
                if (facts.Edges.Count == known) continue;
                // Without Holds the reader did not see the collection filled: the child rows are saved only if it is.
                edge.Attrs["via"] = only != null ? $"saved together with {facts.Entities[table].Name}, through {by}"
                    : $"saved together with {facts.Entities[table].Name} if {by} holds rows: the reader did not see where the row is filled";
                if (only == null) edge.Attrs["possible"] = true;
                edge.Attrs["with"] = facts.Entities[table].Name;
                WithHeld(src, child, file, line, null, depth + 1);
            }
        }

        // Where each options class is filled, and by which method: each application binds its own.
        var bindSites = new List<(string Options, string Section, string By, string File, int Line)>();
        var ruleSets = new Dictionary<(string Validator, string Request), (string File, int Line, bool Test, List<string> Rules)>();
        var behaviourSites = new List<(Edge Edge, Note N, string In, bool Test)>();
        foreach (var (n, test) in notes)
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            _inTests = test;
            switch (n.Kind)
            {
                case "register":
                    var impl = Target(n.A!, allowSystem: true);
                    var service = Target(n.B!, allowSystem: true);
                    if (impl == null || service == null || (!InRepo(Canon(n.A!)) && !InRepo(Canon(n.B!)))) break;
                    var reg = facts.Edge(impl, "registered_as", service, file, line);
                    reg.Attrs["lifetime"] = n.Text;
                    reg.Attrs["in"] = facts.Entities[src].Name;
                    if (n.Extra != null) reg.Attrs["how"] = n.Extra;
                    if (n.More is [var when]) reg.Attrs["when"] = when;
                    if (n.Key != null) reg.Attrs["key"] = n.Key;
                    if (n.Flag) reg.Attrs["only_if_none"] = true;
                    if (n.B!.Name == "IPipelineBehavior") behaviourSites.Add((reg, n, src, test));
                    break;
                case "behaviour-register":
                    // A MediatR pipeline behaviour the code registers by name. Without MediatR's package the interface it is asked for
                    // by is not there to point at: the class is then registered as itself, and the fact is marked as read from the words.
                    if (!InRepo(Canon(n.A!)) || Target(n.A!, allowSystem: true) is not { } behaviour) break;
                    var askedFor = n.B != null ? Target(n.B, allowSystem: true) : null;
                    var wraps = facts.Edge(behaviour, "registered_as", askedFor ?? behaviour, file, line, n.Flag ? "inferred" : "parsed");
                    if (n.Flag) wraps.Rule("mediator.behaviour-registration");
                    wraps.Attrs["lifetime"] = n.Text;
                    wraps.Attrs["in"] = facts.Entities[src].Name;
                    if (n.More is [var only]) wraps.Attrs["when"] = only;
                    behaviourSites.Add((wraps, n, src, test));
                    break;
                case "subscribe":
                    // A handler registered for a message on a bus: where the registration is written, from the method that makes it
                    // to the message, with the handler's class beside it. Read from the words when the bus's library did not resolve.
                    if (!InRepo(Canon(n.A!)) || Target(n.A!, allowSystem: true) is not { } subscriber || Target(n.B!, allowSystem: true) is not { } heard) break;
                    var subscription = facts.Edge(src, "subscribes", heard, file, line, n.Flag ? "inferred" : "parsed");
                    if (n.Flag) subscription.Rule("bus.subscription-registration");
                    subscription.Attrs["subscriber"] = subscriber;
                    subscription.Attrs["registers"] = facts.Entities[subscriber].Name;
                    subscription.Attrs["how"] = n.Extra;
                    if (n.More is [var unless]) subscription.Attrs["when"] = unless;
                    if (test) subscription.Attrs["test"] = true;
                    break;
                case "table-use":
                    var row = (INamedTypeSymbol)n.A!.OriginalDefinition;
                    string? table = null;
                    for (var b = row; b != null && table == null; b = b.BaseType) mapped.TryGetValue(IdOf(b.OriginalDefinition), out table);
                    table ??= Table(row.Name, provenance: "inferred").Id; // used as a table, but no DbSet or mapping was found for it
                    var efUse = facts.Edge(src, n.Flag ? "writes_table" : "reads_table", table, file, line);
                    if (n.Flag && BodyNotes.Conditional(n.Location)) efUse.Attrs["cond"] = true;
                    efUse.Attrs["via"] = "Entity Framework";
                    if (n.Flag && BodyNotes.InCatch(n.Location)) efUse.Attrs["on_failure"] = true;
                    if (n.Flag && OpOf(n.Extra) is { } efOp) { efUse.Attrs["op"] = efOp; Soft(efUse, row); }
                    // A removed row takes its children along only by cascade, not by being saved together; a query changed in
                    // the database (ExecuteUpdate) changes only its own table.
                    if (n.Flag && n.More is not [BodyNotes.NewRow] && OpOf(n.Extra) != "delete" && n.Extra?.StartsWith("Execute", StringComparison.Ordinal) != true) WithHeld(src, table, file, line, n.More);
                    break;
                case "validation-rule":
                    // A validator's rules, kept on one edge to the request it checks, at its first rule.
                    if ((n.Owner.ContainingType ?? n.Owner as INamedTypeSymbol) is not { } validatorType || Target(validatorType) is not { } validatorId || Target(n.A!) is not { } requestId) break;
                    if (!ruleSets.TryGetValue((validatorId, requestId), out var set)) ruleSets[(validatorId, requestId)] = set = (file, line, test, []);
                    if (!set.Rules.Contains(n.Text!)) set.Rules.Add(n.Text!);
                    break;
                case "identity-use":
                    // The user's (or role's) row: in the table the model names, else ASP.NET Identity's own, placed at the class.
                    var identityRow = (INamedTypeSymbol)n.A!.OriginalDefinition;
                    string? identityTable = null;
                    for (var b = identityRow; b != null && identityTable == null; b = b.BaseType) mapped.TryGetValue(IdOf(b.OriginalDefinition), out identityTable);
                    if (identityTable == null)
                    {
                        var own = Table(n.More![0], provenance: "inferred");
                        identityTable = own.Id;
                        if (Target(identityRow, allowSystem: false) is { } identityId && facts.Entities.TryGetValue(identityId, out var identityType) && identityType.File != null)
                        {
                            own.File ??= identityType.File;
                            own.LineStart ??= identityType.LineStart;
                            own.LineEnd ??= identityType.LineStart;
                            facts.Edge(identityId, "maps_to", own.Id, identityType.File, identityType.LineStart, "inferred").Rule("identity.default-table").Attrs["via"] = "ASP.NET Identity's default table";
                        }
                    }
                    var identityUse = facts.Edge(src, n.Flag ? "writes_table" : "reads_table", identityTable, file, line, "inferred").Rule("identity.manager-call");
                    if (n.Flag && BodyNotes.Conditional(n.Location)) identityUse.Attrs["cond"] = true;
                    identityUse.Attrs["via"] = $"ASP.NET Identity, {n.Extra}";
                    if (n.Flag && BodyNotes.InCatch(n.Location)) identityUse.Attrs["on_failure"] = true;
                    if (n.Text != null) { identityUse.Attrs["op"] = n.Text; Soft(identityUse, identityRow); }
                    break;
                case "include-use":
                    // `.Include(o => o.OrderItems)`: the rows of that table are read along.
                    if (mapped.TryGetValue(IdOf(n.A!.OriginalDefinition), out var along)) facts.Edge(src, "reads_table", along, file, line).Attrs["via"] = "Entity Framework, Include";
                    break;
                case "repository-use":
                    // Only for an entity that is mapped: a repository of something else says nothing about tables. An entity of the
                    // application's own kind (Customer : BaseEntity) with no mapping the reader found (LinqToDB, a migration tool) is named after its class.
                    string? kept = null;
                    var kept_row = (INamedTypeSymbol)n.A!.OriginalDefinition;
                    for (var b = kept_row; b != null && kept == null; b = b.BaseType) mapped.TryGetValue(IdOf(b.OriginalDefinition), out kept);
                    var unmapped = kept == null && EntityKind(kept_row);
                    if (unmapped)
                    {
                        // Placed at the class it is named after, not at a script that only alters it.
                        var named = Table(kept_row.Name, provenance: "inferred");
                        kept = named.Id;
                        if (Target(kept_row, allowSystem: false) is { } rowId && facts.Entities.TryGetValue(rowId, out var rowType) && rowType.File != null)
                        {
                            named.File ??= rowType.File;
                            named.LineStart ??= rowType.LineStart;
                            named.LineEnd ??= rowType.LineStart;
                            facts.Edge(rowId, "maps_to", named.Id, rowType.File, rowType.LineStart, "inferred").Rule("ef.table-named-after-class").Attrs["via"] = "named after the class: the reader found no table mapping";
                        }
                    }
                    if (kept != null)
                    {
                        var repoUse = facts.Edge(src, n.Flag ? "writes_table" : "reads_table", kept, file, line, "inferred").Rule("ef.repository-call");
                        if (n.Flag && BodyNotes.Conditional(n.Location)) repoUse.Attrs["cond"] = true;
                        repoUse.Attrs["via"] = n.Extra!.StartsWith("Set<", StringComparison.Ordinal) || n.Extra.StartsWith("Find<", StringComparison.Ordinal) || n.Extra.StartsWith("FindAsync<", StringComparison.Ordinal) ? $"Entity Framework, read from the words {n.Extra}"
                            : $"the repository call {n.Extra}{(unmapped ? $" (no table mapping found: named after the class {kept_row.Name})" : "")}";
                        if (n.Flag && OpOf(n.Extra[(n.Extra.LastIndexOf('.') + 1)..]) is { } repoOp) { repoUse.Attrs["op"] = repoOp; Soft(repoUse, kept_row); }
                        if (n.Flag && BodyNotes.InCatch(n.Location)) repoUse.Attrs["on_failure"] = true;
                    }
                    if (kept != null && n.Flag && n.More is not [BodyNotes.NewRow] && OpOf(n.Extra![(n.Extra!.LastIndexOf('.') + 1)..]) != "delete") WithHeld(src, kept, file, line, n.More);
                    break;
                case "repository-use-open":
                    // One table for each class that closes the generic class with a mapped row type; a brief keeps the one its route binds.
                    var genericId = IdOf(((INamedTypeSymbol)n.A!).OriginalDefinition);
                    foreach (var closing in facts.Edges.Values.Where(e => e.Rel == "inherits" && e.Dst == genericId).ToList())
                    {
                        if (!closing.Attrs.TryGetValue("type_argument_ids", out var ids) || ids is not List<string> argIds || argIds.Count <= n.Index) continue;
                        if (!mapped.TryGetValue(argIds[n.Index], out var closedTable)) continue;
                        var openUse = facts.Edge(src, n.Flag ? "writes_table" : "reads_table", closedTable, file, line, "inferred").Rule("ef.generic-repository");
                        if (n.Flag && BodyNotes.Conditional(n.Location)) openUse.Attrs["cond"] = true;
                        openUse.Attrs["via"] = $"the repository call {n.Extra}, for {facts.Entities[closing.Src].Name.Split('.')[^1]}";
                        openUse.Attrs["closed_with"] = argIds[n.Index];
                        if (n.Flag && OpOf(n.Extra![(n.Extra.LastIndexOf('.') + 1)..]) is { } openOp) openUse.Attrs["op"] = openOp;
                        if (n.Flag && BodyNotes.InCatch(n.Location)) openUse.Attrs["on_failure"] = true;
                    }
                    break;
                case "sql":
                    foreach (var part in n.Text!.Split(';'))
                    {
                        var cut = part.IndexOf(' ');
                        var (what, name) = (part[..cut], part[(cut + 1)..]);
                        string? op = null;
                        if (what.IndexOf(':') is var colon and > 0) (what, op) = (what[..colon], what[(colon + 1)..]);
                        var dst = what == "calls" ? facts.Entity($"db:procedure:{name.ToLowerInvariant()}", "db_procedure", name).Id
                            : what == "takes" ? facts.Entity($"db:sequence:{name.ToLowerInvariant()}", "db_sequence", name).Id : Table(name).Id;
                        var edge = facts.Edge(src, what switch { "calls" => "calls_procedure", "takes" => "uses_sequence", "writes" => "writes_table", _ => "reads_table" }, dst, file, line);
                        edge.Attrs["via"] = n.Extra;
                        if (op != null) edge.Attrs["op"] = op;
                    }
                    break;
                case "migration":
                    var change = facts.Edge(src, "migrates", Table(BodyNotes.Table(n.Text!)).Id, file, line);
                    change.Attrs["change"] = n.Extra;
                    if (n.More is { Count: > 0 }) change.Attrs["detail"] = n.More;
                    break;
                case "config-read":
                    var read = facts.Edge(src, "reads_config", ConfigKey(n.Text!).Id, file, line);
                    if (n.Flag) read.Attrs["section"] = true;
                    if (n.Extra != null) read.Attrs["via"] = n.Extra;
                    break;
                case "config-bind":
                    if (Target(n.A!) is { } options && InRepo(Canon(n.A!)))
                    {
                        facts.Edge(options, "binds_config", ConfigKey(n.Text!).Id, file, line);
                        bindSites.Add((options, ConfigKey(n.Text!).Id, src, file, line));
                    }
                    break;
                case "view":
                    if (n.Owner.ContainingType is { } controller)
                        ViewCalls.Add((src, n.Extra == "component" ? "Components/" + ComponentName(controller.Name) : controller.Name, n.Text ?? (n.Extra == "component" ? "Default" : null), n.Flag, file, line));
                    break;
                case "serve":
                    var gap = n.Text!.IndexOf(' ');
                    Serve(src, n.Text[..gap], n.Text[(gap + 1)..], n.Extra!, file, line);
                    break;
                case "call":
                    HttpCall(src, n.Text!, n.Extra!, file, line, Fill, null);
                    break;
                case "grpc-syntax":
                    // The generated client was not there to resolve against: the name written in the code and a
                    // .proto file of the repository that declares that service (and that call) stand in for it.
                    if (n.Text!.EndsWith("Client", StringComparison.Ordinal) && ProtoServices().TryGetValue(n.Text[..^6], out var proto) &&
                        (n.Extra == null || ProtoCalls().Contains($"{proto}/{n.Extra}")))
                    {
                        var called = Grpc(src, "calls_grpc", proto + (n.Extra != null ? "/" + n.Extra : ""), file, line);
                        if (n.More is [var address]) called.Attrs["host"] = address;
                    }
                    break;
                case "ui-event":
                    // Of the screen in its project: two applications of one repository can have a screen of the same name.
                    var happens = facts.Entity($"ui:event:{src[(src.IndexOf(':', src.IndexOf(':') + 1) + 1)..]}:{n.Text}", "ui_event", $"{n.Text} ({n.Extra})", file, line);
                    if (Target(n.A!) is { } handler) Door(facts.Edge(handler, "handles_event", happens.Id, file, line), n.Extra!);
                    break;
                case "page-route":
                    PageRoutes.Add((n.Text!, n.Extra!, file, line));
                    break;
                case "wcf-call":
                    if (n.A is INamedTypeSymbol contract) Wcf(src, "calls_wcf", Contract(contract) ?? contract.Name, file, line);
                    break;
                case "app-project" or "app-resource" or "app-uses" or "app-in" or "app-project-named" when test:
                    break; // a test that builds its own small app host does not describe the application
                case "app-project":
                    var wanted = n.A!.Name;
                    var project = facts.Entities.Values.FirstOrDefault(e => e.Kind == "project" && new string(e.Name.Select(c => char.IsLetterOrDigit(c) ? c : '_').ToArray()) == wanted);
                    var part2 = AppPart(n.Text!, "Project", file, line);
                    if (project != null)
                    {
                        facts.Edge(part2.Id, "runs", project.Id, file, line);
                        var names = project.Attrs.GetValueOrDefault("service_names") as List<string> ?? [];
                        if (!names.Contains(n.Text!)) names.Add(n.Text!);
                        project.Attrs["service_names"] = names;
                    }
                    break;
                case "app-project-named":
                    // Read from the words alone (the app host did not resolve): the project is the one named or the one in that folder.
                    var hint = new string(n.Extra!.Select(c => char.IsLetterOrDigit(c) ? c : '_').ToArray());
                    var meant = facts.Entities.Values.Where(e => e.Kind == "project").OrderBy(e => e.Id, StringComparer.Ordinal)
                        .FirstOrDefault(e => new string(e.Name.Select(c => char.IsLetterOrDigit(c) ? c : '_').ToArray()).Equals(hint, StringComparison.OrdinalIgnoreCase));
                    var part3 = AppPart(n.Text!, "Project", file, line);
                    part3.Provenance = "inferred";
                    if (meant != null)
                    {
                        facts.Edge(part3.Id, "runs", meant.Id, file, line, "inferred").Rule("host.project-by-name");
                        var runsAs = meant.Attrs.GetValueOrDefault("service_names") as List<string> ?? [];
                        if (!runsAs.Contains(n.Text!)) runsAs.Add(n.Text!);
                        meant.Attrs["service_names"] = runsAs;
                    }
                    break;
                case "app-resource":
                    AppPart(n.Text!, n.Extra!, file, line);
                    break;
                case "app-in":
                    facts.Edge(AppPart(n.Text!, null, null, null).Id, "hosted_by", AppPart(n.Extra!, null, null, null).Id, file, line);
                    break;
                case "app-uses":
                    // WaitFor only orders the start; WithReference hands the address over.
                    facts.Edge(AppPart(n.Text!, null, null, null).Id, n.Flag ? "waits_for" : "uses_resource", AppPart(n.Extra!, null, null, null).Id, file, line);
                    break;
            }
        }
        // MediatR runs its behaviours in the order they are registered, the first outermost. The order is said only when the code
        // settles it: every registration of the assembly in one method, none under a condition.
        foreach (var g in behaviourSites.GroupBy(b => (b.N.Owner.ContainingAssembly?.Name, b.Test)))
        {
            var inOrder = g.OrderBy(b => b.N.Location.SourceTree?.FilePath, StringComparer.Ordinal).ThenBy(b => b.N.Location.SourceSpan.Start).ToList();
            var settled = inOrder.Select(b => b.In).Distinct(StringComparer.Ordinal).Count() == 1 && inOrder.All(b => b.N.More == null && !BodyNotes.Conditional(b.N.Location));
            for (var k = 0; k < inOrder.Count; k++)
            {
                var e = inOrder[k].Edge;
                e.Attrs["behaviour"] = "MediatR"; // every one registered runs, where of other registrations for one type the last is handed out
                if (settled) e.Attrs["order"] = k + 1;
                e.Attrs["how"] = settled ? $"MediatR pipeline behaviour, {k + 1} of {inOrder.Count} in the order they are registered, the first outermost"
                    : "MediatR pipeline behaviour; the order is not settled by the code read: registered in more than one method, or under a condition";
            }
        }
        NamedAfterType(notes);
        // ---- a row that is loaded, changed and saved in one method is a write to its table, though no
        // call says "update": Entity Framework writes what changed when SaveChanges runs.
        // A lambda is taken by itself: in a Program.cs of minimal-API routes every route is in one method, and a save or
        // an Update in one route says nothing about a row changed in another.
        static (int From, int To)? LambdaOf(Location at)
        {
            if (at.SourceTree is not { } tree) return null;
            var lambda = tree.GetRoot().FindNode(at.SourceSpan, getInnermostNodeForTie: true).AncestorsAndSelf()
                .FirstOrDefault(x => x is Microsoft.CodeAnalysis.CSharp.Syntax.AnonymousFunctionExpressionSyntax or Microsoft.CodeAnalysis.CSharp.Syntax.LocalFunctionStatementSyntax);
            if (lambda == null) return null;
            var span = lambda.GetLocation().GetLineSpan();
            return (span.StartLinePosition.Line + 1, span.EndLinePosition.Line + 1);
        }
        var saves = Of("saves").Select(x => Site(x.N.Owner, x.N.Location)).Where(x => x != null).Select(x => x!.Value).ToList();
        var saving = saves.Select(x => x.Src).ToHashSet(StringComparer.Ordinal);
        var writes = facts.Edges.Values.Where(e => e.Rel == "writes_table").Select(e => (e.Src, e.Dst, e.File, e.Line)).ToList();
        var written = writes.Select(e => (e.Src, e.Dst)).ToHashSet();
        var writtenIn = new HashSet<(string, string, string, int)>();
        foreach (var (n, test) in Of("row-change"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src) || !saving.Contains(src)) continue;
            string? table = null;
            for (var b = (INamedTypeSymbol)n.A!.OriginalDefinition; b != null && table == null; b = b.BaseType) mapped.TryGetValue(IdOf(b.OriginalDefinition), out table);
            if (table == null) continue;
            if (LambdaOf(n.Location) is var (from, to))
            {
                bool Inside(string? f, int? l) => f == file && l >= from && l <= to;
                if (!saves.Any(x => x.Src == src && Inside(x.File, x.Line))) continue;
                if (writes.Any(e => e.Src == src && e.Dst == table && Inside(e.File, e.Line)) || !writtenIn.Add((src, table, file, from))) continue;
            }
            else if (!written.Add((src, table))) continue;
            _inTests = test;
            var saved = facts.Edge(src, "writes_table", table, file, line, "inferred").Rule("ef.changed-then-saved");
            saved.Attrs["via"] = $"a row is changed here ({n.Extra}) and saved in the same method";
            saved.Attrs["op"] = "update";
        }
        // ---- an event declared in the repository: where it is raised, its subscribers run
        var subscribedAt = Of("own-event").Select(x => Site(x.N.Owner, x.N.Location)).Where(x => x != null).Select(x => (x!.Value.File, x.Value.Line)).ToHashSet();
        foreach (var (n, test) in Of("own-event"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, _) || Target(n.A!) is not { } handler || Target(n.B!) is not { } raised) continue;
            // The subscriber often holds the interface; the class that implements the event is the one that raises it.
            var family = new[] { raised }.Concat(facts.Edges.Values.Where(e => e.Rel is "implements" or "overrides" && (e.Dst == raised || e.Src == raised)).Select(e => e.Dst == raised ? e.Src : e.Dst)).Distinct().ToList();
            foreach (var one in family)
            {
                var holder = facts.Edges.Values.FirstOrDefault(e => e.Rel == "has_member" && e.Dst == one)?.Src;
                if (holder == null) continue;
                var members = facts.Edges.Values.Where(m => m.Rel == "has_member" && m.Src == holder).Select(m => m.Dst).ToHashSet(StringComparer.Ordinal);
                foreach (var use in facts.Edges.Values.Where(e => e.Rel == "uses" && e.Dst == one && e.File != null && members.Contains(e.Src) && !subscribedAt.Contains((e.File, e.Line ?? 0))).OrderBy(e => e.Id, StringComparer.Ordinal).ToList())
                {
                    _inTests = test;
                    facts.Edge(use.Src, "calls", handler, use.File, use.Line, "inferred").Rule("event.subscription").Attrs["via"] = $"the event {facts.Entities[raised].Name.Split('.')[^1]}, which this method is subscribed to at {file}:{line}";
                }
            }
        }
        // ---- a cache key: one place writes it, another reads it
        foreach (var (n, test) in Of("cache"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            _inTests = test;
            var key = facts.Entity($"cache:{n.Extra}:{n.Text}", "cache_key", n.Text!);
            key.Attrs["store"] = n.Extra!;
            if ((n.Index & 1) != 0) facts.Edge(src, "reads_cache", key.Id, file, line);
            if ((n.Index & 2) != 0) { var w = facts.Edge(src, "writes_cache", key.Id, file, line); if (n.Flag) w.Attrs["removes"] = true; }
        }
        // ---- an exception thrown here, and the middleware, handler or filter that turns it into a response
        var handled = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (n, test) in Of("catches"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src) || Target(n.A!, allowSystem: true) is not { } caught) continue;
            _inTests = test;
            var edge = facts.Edge(src, "handles_exception", caught, file, line);
            edge.Attrs["via"] = n.Extra!;
            if (n.Text != null) edge.Attrs["status"] = n.Text;
            if (((INamedTypeSymbol)n.A!).Name != "Exception") handled.Add(caught);
        }
        // An ordinary try/catch, with the lines of the try it covers: an exception thrown below those lines stops there.
        foreach (var (n, test) in Of("caught"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src) || Target(n.A!, allowSystem: true) is not { } caught) continue;
            _inTests = test;
            var edge = facts.Edge(src, "catches", caught, file, line);
            edge.Attrs["try_lines"] = n.Text!;
            if (n.Flag) edge.Attrs["throws_again"] = true;
        }
        foreach (var (n, test) in Of("throws"))
        {
            // The repository's own exceptions, and the ones a handler of the repository looks for by name.
            if (Site(n.Owner, n.Location) is not var (file, line, src) || Target(n.A!, allowSystem: true) is not { } thrown) continue;
            // Any exception: a check that returns nothing stops the work this way, or not at all.
            if (facts.Entities.TryGetValue(src, out var thrower) && !test) thrower.Attrs["throws"] = true;
            // A framework's exception is kept when a handler looks for it, or when it is thrown under a condition the code
            // writes (`if (userCount == 1) throw new InvalidOperationException(...)`): that is a check the method makes.
            var outside = !InRepo(n.A!) && !handled.Contains(thrown);
            if (outside && n.More is not [_]) continue;
            _inTests = test;
            var thrownEdge = facts.Edge(src, "throws", thrown, file, line);
            if (outside) thrownEdge.Attrs["framework"] = true;
            if (n.Extra != null) thrownEdge.Attrs["says"] = n.Extra;
            // The condition it is thrown under, as written; a value written in it is masked.
            if (n.More is [var when] && Redact.Value(when) is var shown) thrownEdge.Attrs["when"] = shown.Length > 80 ? shown[..80] : shown;
            if (n.Text != null)
            {
                var codes = (thrownEdge.Attrs.GetValueOrDefault("statuses") as string)?.Split(", ").ToList() ?? [];
                if (!codes.Contains(n.Text)) thrownEdge.Attrs["statuses"] = string.Join(", ", codes.Append(n.Text));
            }
        }
        // A rule a value must meet, as a guard clause: the method checks it where it is written.
        foreach (var (n, test) in Of("guard-clause"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            _inTests = test;
            facts.Edge(src, "guards", src, file, line).Attrs["text"] = n.Text!;
        }
        // Where a handler looks at ModelState.IsValid, and what it does with it (stops at a line, decides, ...).
        foreach (var (n, test) in Of("model-state"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            _inTests = test;
            facts.Edge(src, "checks_model_state", src, file, line).Attrs["result"] = n.Text!;
        }
        // A handler that stops before its work under a condition: a redirect, the page again, or nothing.
        foreach (var (n, test) in Of("early-exit"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            _inTests = test;
            var edge = facts.Edge(src, "exits", src, file, line);
            edge.Attrs["what"] = n.Text!;
            edge.Attrs["text"] = n.More![0];
            edge.Attrs["when"] = n.More[1];
        }
        // An answer with an error status given instead of the work (return NotFound()): the request is refused there.
        foreach (var (n, test) in Of("error-answer"))
        {
            if (Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            _inTests = test;
            var edge = facts.Edge(src, "refuses", facts.Entity($"http:status:{n.Text}", "http_status", n.Text!).Id, file, line);
            edge.Attrs["error"] = n.More![0];
            if (n.Extra != null) edge.Attrs["message"] = n.Extra;
            if (n.More is [_, var when] && Redact.Value(when) is var shown) edge.Attrs["when"] = shown.Length > 80 ? shown[..80] : shown;
        }
        // ---- a setting read through an options class: reading CatalogOptions.PicBaseUrl reads the setting Catalog:PicBaseUrl
        var memberOf = facts.Edges.Values.Where(e => e.Rel == "has_member").ToLookup(e => e.Src, e => e.Dst, StringComparer.Ordinal);
        var projectsOf = Graph.Projects(facts);
        var usedBy = facts.Edges.Values.Where(e => e.Rel == "uses").ToLookup(e => e.Dst, StringComparer.Ordinal);
        // The binding that fills the class for a reader is the one of the application its code runs in: its own
        // project's, or else those of the projects that use its project. A binding in another application says nothing.
        var usersOf = facts.Edges.Values.Where(e => e.Rel == "references_project").ToLookup(e => e.Dst, e => e.Src, StringComparer.Ordinal);
        List<string> RunIn(string project)
        {
            var seen = new List<string> { project };
            for (var i = 0; i < seen.Count && seen.Count < 200; i++)
                foreach (var user in usersOf[seen[i]].Order(StringComparer.Ordinal)) if (!seen.Contains(user)) seen.Add(user);
            return seen;
        }
        foreach (var ((validator, request), set) in ruleSets)
        {
            _inTests = set.Test;
            // Cited at the validator's declaration, the line that names what it validates (AbstractValidator<Request>);
            // where its rules start is kept beside it.
            var declared = facts.Entities.TryGetValue(validator, out var v) && v.File == set.File && v.LineStart > 0 ? v.LineStart : set.Line;
            var validates = facts.Edge(validator, "validates", request, set.File, declared);
            validates.Attrs["rules"] = string.Join("; ", set.Rules);
            if (declared != set.Line) validates.Attrs["rules_from"] = set.Line;
        }
        foreach (var group in bindSites.GroupBy(b => b.Options).OrderBy(g => g.Key, StringComparer.Ordinal))
        {
            if (!facts.Entities.TryGetValue(group.Key, out var options)) continue;
            var sites = group.Select(b => (b.Section, Project: projectsOf.GetValueOrDefault(b.By), b.File, b.Line))
                .OrderBy(b => b.File, StringComparer.Ordinal).ThenBy(b => b.Line).DistinctBy(b => (b.Section, b.Project)).ToList();
            var own = memberOf[group.Key].ToHashSet(StringComparer.Ordinal);
            foreach (var property in own.Where(m => facts.Entities.TryGetValue(m, out var p) && p.Kind == "property").Order(StringComparer.Ordinal))
                foreach (var use in usedBy[property].Where(u => !own.Contains(u.Src) && u.Src != group.Key).ToList())
                {
                    var mine = projectsOf.GetValueOrDefault(use.Src);
                    var chosen = mine == null ? [] : sites.Where(s => s.Project == mine).ToList();
                    var through = "";
                    if (chosen.Count == 0 && mine != null)
                    {
                        var running = RunIn(mine);
                        chosen = sites.Where(s => s.Project != null && running.Contains(s.Project)).ToList();
                        through = " in the applications that use this project";
                    }
                    if (chosen.Count == 0) continue;
                    _inTests = mine != null && _testProjects.GetValueOrDefault(mine);
                    foreach (var bySection in chosen.GroupBy(s => s.Section))
                    {
                        if (!facts.Entities.TryGetValue(bySection.Key, out var section)) continue;
                        var key = ConfigKey($"{section.Name}:{facts.Entities[property].Name.Split('.')[^1]}");
                        var where = string.Join(", ", bySection.Select(s => through.Length > 0 && s.Project != null && facts.Entities.TryGetValue(s.Project, out var p)
                            ? $"{p.Name} at {s.File}:{s.Line}" : $"{s.File}:{s.Line}"));
                        facts.Edge(use.Src, "reads_config", key.Id, use.File, use.Line, "inferred").Rule("config.options-class").Attrs["via"] =
                            $"through the options class {options.Name.Split('.')[^1]}, filled from {section.Name}{through} ({where})";
                    }
                }
        }
        // ---- a settings class no binding fills that the reader saw: nopCommerce's ISettings classes, a GlobalSettings
        // bound by hand. Reading OrderSettings.DeactivateGiftCardsAfterDeletingOrder reads that setting.
        var boundTypes = bindSites.Select(b => b.Options).ToHashSet(StringComparer.Ordinal);
        var rowTypes = facts.Edges.Values.Where(e => e.Rel == "maps_to").Select(e => e.Src).ToHashSet(StringComparer.Ordinal);
        foreach (var type in facts.Entities.Values.Where(e => e.Kind is "class" or "interface" or "record" && !boundTypes.Contains(e.Id) && !rowTypes.Contains(e.Id)).OrderBy(e => e.Id, StringComparer.Ordinal).ToList())
        {
            var typeName = type.Name.Split('<')[0].Split('.')[^1];
            if (!typeName.EndsWith("Settings", StringComparison.Ordinal) || typeName.Length <= "Settings".Length) continue;
            var own = memberOf[type.Id].ToHashSet(StringComparer.Ordinal);
            var props = own.Where(m => facts.Entities.TryGetValue(m, out var p) && p.Kind == "property").Order(StringComparer.Ordinal).ToList();
            // It holds values: a class with more methods than values does work of its own.
            if (props.Count == 0 || own.Count(m => facts.Entities.TryGetValue(m, out var x) && x.Kind == "method") > props.Count) continue;
            var said = type.Kind == "interface" && typeName.Length > 1 && typeName[0] == 'I' && char.IsUpper(typeName[1]) ? typeName[1..] : typeName;
            foreach (var property in props)
                foreach (var use in usedBy[property].Where(u => !own.Contains(u.Src) && u.Src != type.Id && u.Attrs.GetValueOrDefault("write") is not true).ToList())
                {
                    _inTests = projectsOf.GetValueOrDefault(use.Src) is { } project && _testProjects.GetValueOrDefault(project);
                    var key = ConfigKey($"{said}.{facts.Entities[property].Name.Split('.')[^1]}");
                    facts.Edge(use.Src, "reads_config", key.Id, use.File, use.Line, "inferred").Rule("config.settings-class").Attrs["via"] = $"through the settings class {typeName}";
                }
        }
        _inTests = false;
        Wrappers(notes);
        Dispatches(notes);
        Resolve();
        GenericDispatch();
        DropDeadBranches();
        // ---- the policy of every endpoint that sets none of its own, on the routes of its application: those of its project
        // and of the projects it references (the host's policy covers the controllers of a library it loads).
        var referenced = facts.Edges.Values.Where(e => e.Rel == "references_project").ToLookup(e => e.Src, e => e.Dst, StringComparer.Ordinal);
        var homes = Graph.Projects(facts);
        // What checks each authentication scheme a policy names: "for the scheme API, checked by ApiKeyAuthenticationHandler from the header X-Api-Key".
        var schemes = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (n, _) in Of("auth-scheme")) schemes.TryAdd(n.Text!, $"checked by {n.Extra}{(n.More is [var header] ? $" from the header {header}" : "")}");
        foreach (var (h, _) in Of("auth-scheme-helper"))
            foreach (var (c, _) in Of("auth-scheme-call").Where(x => SymbolEqualityComparer.Default.Equals(x.N.A, h.A)))
                if (c.More?.FirstOrDefault(m => m.StartsWith(h.Text + "=", StringComparison.Ordinal)) is { } given)
                    schemes.TryAdd(given[(h.Text!.Length + 1)..], $"checked by {h.Extra}{(c.Extra != null ? $" from the header {c.Extra}" : "")}");
        string? Schemed(string? text) => text == null || schemes.Count == 0 || text.IndexOf(", for the scheme", StringComparison.Ordinal) is var at && at < 0 ? text
            : text[..at] + System.Text.RegularExpressions.Regex.Replace(text[at..], @"(?<= )([^\s,]+)(?= and |$)", m => schemes.TryGetValue(m.Value, out var by) ? $"{m.Value}, {by}" : m.Value);
        foreach (var (n, test) in Of("fallback-policy"))
        {
            if (test || Site(n.Owner, n.Location) is not var (file, line, src) || homes.GetValueOrDefault(src) is not { } home) continue;
            var covered = new HashSet<string>(StringComparer.Ordinal) { home };
            var todo = new Queue<string>([home]);
            while (todo.TryDequeue(out var at)) foreach (var r in referenced[at]) if (covered.Add(r)) todo.Enqueue(r);
            foreach (var e in facts.Edges.Values.Where(e => e.Rel == "serves_http" && !e.Attrs.ContainsKey("fallback_policy") && homes.GetValueOrDefault(e.Src) is { } p && covered.Contains(p)))
            {
                e.Attrs["fallback_policy"] = Schemed(n.Text) ?? "a policy built elsewhere";
                e.Attrs["fallback_at"] = $"{file}:{line}";
                if (n.Extra == "filter") e.Attrs["fallback_by"] = "filter";
            }
        }
        _inTests = false;
    }

    /// <summary>if (x is null) { ... } after a method that never returns null, nor does any method that stands
    /// behind it: what that block calls and throws is kept and marked `unreachable` with that reason (see NullChecks).</summary>
    void DropDeadBranches()
    {
        if (_nullBranches.Count == 0) return;
        var behind = facts.Edges.Values.Where(e => e.Rel is "implements" or "overrides").ToLookup(e => e.Dst, e => e.Src, StringComparer.Ordinal);
        bool Never(string id)
        {
            if (_maybeNull.Contains(id)) return false;
            var all = behind[id].ToList();
            return (_neverNull.Contains(id) || all.Count > 0) && all.All(_neverNull.Contains);
        }
        var dead = _nullBranches.Where(b => Never(b.Target)).ToLookup(b => b.Owner, StringComparer.Ordinal);
        if (dead.Count == 0) return;
        // Kept, and marked with what the claim rests on: a fact is not taken away because of an analysis.
        foreach (var e in facts.Edges.Values.Where(e => e.Line is { } l && dead.Contains(e.Src)).ToList())
            if (dead[e.Src].FirstOrDefault(b => b.File == e.File && e.Line >= b.From && e.Line <= b.To
                    // Every place the fact was read from is inside the block; a fact with no place kept is taken by its line.
                    && (!_written.TryGetValue(e, out var at) || at.All(w => w.Start >= b.Start && w.End <= b.End))) is { Target: not null } block)
                e.Attrs["unreachable"] = $"inside a check for null of what {(facts.Entities.TryGetValue(block.Target, out var t) ? t.Name : "a method")} returns, and no return of it, nor of what implements or overrides it, gives null by the compiler's nullable analysis";
    }

    /// <summary>BasketViewComponent is the view component "Basket".</summary>
    internal static string ComponentName(string type) => type.EndsWith("ViewComponent", StringComparison.Ordinal) && type.Length > 13 ? type[..^13] : type;

    /// <summary>A part of a distributed application declared in code (an Aspire app host): a project, a
    /// database, a message broker.</summary>
    Entity AppPart(string name, string? kind, string? file, int? line)
    {
        var e = facts.Entity($"infra:app:{name}", "app_part", name, file, line);
        if (kind != null) e.Attrs["type"] = kind;
        return e;
    }

    void HttpCall(string src, string text, string via, string file, int line, Func<string, string, List<string>?, string> fill, string? baseAddress, Shape? sends = null, Shape? reads = null)
    {
        var space = text.IndexOf(' ');
        var verb = text[..space];
        var used = new List<string>();
        var raw = Redact.Value(fill(text[(space + 1)..], file, used));
        var (host, path) = Routes.CallPath(raw);
        // A relative address on a client that was registered with a base address: the two belong together.
        if (host == null && baseAddress != null)
        {
            var rest = raw.StartsWith("{}", StringComparison.Ordinal) ? raw[2..] : raw;
            raw = baseAddress.TrimEnd('/') + "/" + rest.TrimStart('/');
            (host, path) = Routes.CallPath(raw);
            via += ", base address from its registration";
        }
        if (path == null)
        {
            if (Routes.RootHost(raw) is { } root) facts.Gap(BodyDoors.RootCall, src, file, line, $"{via}, to {root}");
            else facts.Gap(BodyDoors.NoAddress, src, file, line);
            return;
        }
        if (used.Count > 0) via += $", address from config ({string.Join(", ", used.Distinct())})";
        var edge = facts.Edge(src, "calls_http", RouteEntity($"{verb} {path}"), file, line, used.Count > 0 ? "inferred" : "parsed").Rule("http.address-from-config");
        edge.Attrs["text"] = $"{verb} {raw}";
        Door(edge, via);
        if (host != null) edge.Attrs["host"] = host;
        sends?.Put(edge, "sends");
        reads?.Put(edge, "reads");
    }

    // ---------------------------------------------------------------- columns

    static readonly HashSet<string> ValueTypes = new(StringComparer.Ordinal)
        { "DateTime", "DateTimeOffset", "DateOnly", "TimeOnly", "TimeSpan", "Guid", "Decimal" };

    static bool IsColumn(ITypeSymbol t)
    {
        if (t is INamedTypeSymbol { Name: "Nullable", TypeArguments: [var inner] }) t = inner;
        return t.SpecialType is not (SpecialType.None or SpecialType.System_Object) || t.TypeKind == TypeKind.Enum || ValueTypes.Contains(t.Name) ||
               t is IArrayTypeSymbol { ElementType.SpecialType: SpecialType.System_Byte };
    }

    static IEnumerable<IPropertySymbol> Properties(INamedTypeSymbol row)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (var b = row; b != null && b.SpecialType != SpecialType.System_Object; b = b.BaseType)
            foreach (var p in b.GetMembers().OfType<IPropertySymbol>())
                if (!p.IsStatic && !p.IsIndexer && p.DeclaredAccessibility == Accessibility.Public && seen.Add(p.Name) &&
                    !p.GetAttributes().Any(a => a.AttributeClass?.Name is "NotMappedAttribute" or "NotMapped"))
                    yield return p;
    }

    /// <summary>The columns a mapped class says its table has: "Id: int (key)", "Name: string (max 100)".</summary>
    static List<string> Columns(INamedTypeSymbol row, IEnumerable<Note>? configured = null)
    {
        var list = new List<(string Property, string Column, string? Type, List<string> Notes)>();
        foreach (var p in Properties(row).Where(p => IsColumn(p.Type) && p.SetMethod != null))
        {
            var attrs = p.GetAttributes().Where(a => a.AttributeClass != null).ToList();
            var column = attrs.FirstOrDefault(a => AttrName(a) == "Column") is { } c && AttrArg(c) is { } renamed ? renamed : p.Name;
            var notes = new List<string>();
            if (attrs.Any(a => AttrName(a) == "Key") || p.Name.Equals("Id", StringComparison.OrdinalIgnoreCase) || p.Name.Equals(row.Name + "Id", StringComparison.OrdinalIgnoreCase)) notes.Add("key");
            if (attrs.Any(a => AttrName(a) == "Required")) notes.Add("required");
            if (attrs.FirstOrDefault(a => AttrName(a) is "MaxLength" or "StringLength") is { ConstructorArguments: [{ Value: int max }, ..] }) notes.Add($"max {max}");
            list.Add((p.Name, column, p.Type.ToDisplayString(Short), notes));
        }
        // What the model configuration says of a column: its name, its length, that it is required; and the columns it names
        // that no public property with a setter gives: a field, a property without a setter, one the class does not have.
        foreach (var n in configured ?? [])
        {
            var at = list.FindIndex(x => x.Property == n.Text);
            if (at < 0)
            {
                ISymbol? member = null;
                for (var b = row; b != null && member == null; b = b.BaseType) member = b.GetMembers(n.Text!).FirstOrDefault(m => m is IFieldSymbol or IPropertySymbol);
                var type = n.Key ?? (member switch { IFieldSymbol f => f.Type, IPropertySymbol p => p.Type, _ => null })?.ToDisplayString(Short);
                list.Add((n.Text!, n.Text!, type, [member switch { IFieldSymbol => $"field {n.Text}", null => "not a member of the class", _ => "" }]));
                at = list.Count - 1;
            }
            var (property, name, kind, said) = list[at];
            if (n.Extra != null) name = n.Extra;
            foreach (var more in n.More ?? []) if (!said.Contains(more)) said.Add(more);
            list[at] = (property, name, kind, said);
        }
        return list.Select(x =>
        {
            var notes = x.Notes.Where(t => t.Length > 0).ToList();
            if (x.Column != x.Property && !notes.Contains($"field {x.Property}")) notes.Add($"property {x.Property}");
            return $"{x.Column}{(x.Type != null ? $": {x.Type}" : "")}{(notes.Count > 0 ? $" ({string.Join(", ", notes)})" : "")}";
        }).ToList();
    }

    // ---------------------------------------------------------------- messages sent through a wrapper

    /// <summary>
    /// Most code does not call the message bus directly: it calls its own method (`PublishThroughEventBus(evt)`),
    /// which calls the bus with whatever it was given. The method is found where it hands its parameter to the
    /// bus; the real message is the type its callers pass in. Messages that are saved first and sent later (an
    /// outbox) cannot be followed that way, so a class derived from the type the bus takes counts as published
    /// where it is created, and the fact is marked as worked out.
    /// </summary>
    /// <summary>
    /// Code that holds an interface calls the interface's member. Which class answers is decided by the
    /// registrations: interface member --resolves_to--> the member of the class registered for the interface.
    /// With no registration found, a single implementing class outside the tests is taken to be the one.
    /// </summary>
    /// <summary>
    /// A dispatcher of the repository's own: a call binds a generic method to a type (PublishAsync of UserDeleted), and
    /// that method, or the one registered behind it, calls a member of a generic interface of the repository
    /// (IEventConsumer of T, OnEvent). What runs is then the implementations that close the interface with the same
    /// type, not every implementation. Recognised by this shape, not by any name. Inferred: that the method passes its
    /// own type parameter to the interface is not checked.
    /// </summary>
    static readonly System.Text.RegularExpressions.Regex TypeParameter = new("^T([A-Z][A-Za-z0-9]*)?$");

    void GenericDispatch()
    {
        static string? One(Edge e) => e.Attrs.GetValueOrDefault("type_arguments") is List<string> { Count: 1 } a ? a[0] : null;
        var typeOf = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var e in facts.Edges.Values.Where(e => e.Rel == "has_member")) typeOf.TryAdd(e.Dst, e.Src);
        var closed = facts.Edges.Values.Where(e => e.Rel == "implements" && One(e) != null && facts.Entities.TryGetValue(e.Src, out var c) && c.Kind is "class" or "record" or "struct" && facts.Entities.TryGetValue(e.Dst, out var i) && i.Kind == "interface" && i.File != null)
            .ToLookup(e => e.Dst, e => (Class: e.Src, Arg: One(e)!), StringComparer.Ordinal);
        if (closed.Count == 0) return;
        var behind = facts.Edges.Values.Where(e => e.Rel is "implements" or "resolves_to" && typeOf.ContainsKey(e.Src) && typeOf.ContainsKey(e.Dst))
            .ToLookup(e => e.Rel == "implements" ? e.Dst : e.Src, e => e.Rel == "implements" ? e.Src : e.Dst, StringComparer.Ordinal);
        var calls = facts.Edges.Values.Where(e => e.Rel == "calls").ToLookup(e => e.Src, StringComparer.Ordinal);
        var found = new List<(Edge Call, string Member, string Via)>();
        foreach (var c in facts.Edges.Values.Where(e => e.Rel == "calls" && e.Provenance == "parsed" && One(e) is { } t && !TypeParameter.IsMatch(t))
                     .OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line).ThenBy(e => e.Dst, StringComparer.Ordinal))
        {
            var bound = One(c)!;
            // The method called, what is registered behind it, and the methods those hand their type parameter on to (Publish<T> calling Send<T>), three steps at most.
            var bodies = behind[c.Dst].Prepend(c.Dst).Distinct().Order(StringComparer.Ordinal).ToList();
            var step = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var b in bodies) step[b] = 0;
            for (var k = 0; k < bodies.Count && bodies.Count < 40; k++)
            {
                if (step[bodies[k]] >= 3) continue;
                foreach (var on in calls[bodies[k]].Where(x => One(x) is { } passed && passed != bound && TypeParameter.IsMatch(passed) && facts.Entities.TryGetValue(x.Dst, out var to) && to.File != null).OrderBy(x => x.Dst, StringComparer.Ordinal))
                    foreach (var next in behind[on.Dst].Prepend(on.Dst).Distinct().Order(StringComparer.Ordinal))
                        if (step.TryAdd(next, step[bodies[k]] + 1)) bodies.Add(next);
            }
            foreach (var body in bodies)
                foreach (var inner in calls[body].Where(x => typeOf.TryGetValue(x.Dst, out var iface) && closed.Contains(iface)).OrderBy(x => x.Dst, StringComparer.Ordinal))
                {
                    var iface = typeOf[inner.Dst];
                    foreach (var (cls, _) in closed[iface].Where(k => k.Arg == bound).OrderBy(k => k.Class, StringComparer.Ordinal))
                        foreach (var member in behind[inner.Dst].Where(m => typeOf[m] == cls).Distinct().Order(StringComparer.Ordinal))
                            found.Add((c, member, $"{facts.Entities[c.Dst].Name} runs {facts.Entities[inner.Dst].Name} of what implements {facts.Entities[iface].Name}; the type here is {bound}, and {facts.Entities[cls].Name} implements it for {bound}"));
                }
        }
        foreach (var (call, member, via) in found)
        {
            if (call.Src == member) continue;
            var edge = facts.Edge(call.Src, "calls", member, call.File, call.Line, "inferred").Rule("generic.dispatch-by-type-argument");
            edge.Attrs["via"] = via;
            if (call.Attrs.ContainsKey("test")) edge.Attrs["test"] = true;
        }
    }

    void Resolve()
    {
        var typeOf = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var e in facts.Edges.Values.Where(e => e.Rel == "has_member")) typeOf.TryAdd(e.Dst, e.Src);
        var registered = facts.Edges.Values.Where(e => e.Rel == "registered_as").ToLookup(e => e.Dst, StringComparer.Ordinal);
        var projectOf = Graph.Projects(facts);
        bool InTests(string id) => projectOf.TryGetValue(id, out var pid) && _testProjects.GetValueOrDefault(pid);
        var links = facts.Edges.Values.Where(e => e.Rel == "implements" && typeOf.ContainsKey(e.Src) && typeOf.TryGetValue(e.Dst, out var t) && facts.Entities[t].Kind == "interface")
            .GroupBy(e => e.Dst, StringComparer.Ordinal).OrderBy(g => g.Key, StringComparer.Ordinal).ToList();
        foreach (var g in links)
        {
            var iface = typeOf[g.Key];
            var members = g.Select(e => e.Src).Distinct().Order(StringComparer.Ordinal).ToList();
            var chosen = new List<(string Member, string Why, Edge? By)>();
            foreach (var m in members)
                if (registered[iface].Where(r => r.Src == typeOf[m]).OrderBy(r => r.File, StringComparer.Ordinal).ThenBy(r => r.Line).ToList() is [var r, .. var others])
                {
                    // Two applications of one repository each register it: both places are named, so neither reads as the other's.
                    var also = others.Where(o => o.File != r.File).Select(o => $"{o.File}:{o.Line}").Distinct().ToList();
                    chosen.Add((m, $"registered for {facts.Entities[iface].Name}{(r.Attrs.GetValueOrDefault("lifetime") is string life && life.Length > 0 ? $" ({life})" : "")} at {r.File}:{r.Line}{(r.Attrs.GetValueOrDefault("when") is string when ? ", " + when : "")}{(also.Count > 0 ? $"; also registered at {string.Join(", ", also.Take(4))}{(also.Count > 4 ? ", …" : "")}" : "")}", r));
                }
            if (chosen.Count == 0 && members.Where(m => !InTests(m)).ToList() is [var only] && !InTests(g.Key))
                chosen.Add((only, "no registration was found; it is the only class outside the tests that implements the interface", null));
            // Several classes registered for one interface without a key: one injection gets the last one registered, and
            // IEnumerable<T> gets them all. The order is known only for registrations written in one method; a condition
            // around one, or TryAdd, leaves it open. What is not decided is said as possible, never as what runs.
            var plain = chosen.Where(c => c.By != null && !c.By.Attrs.ContainsKey("key") && !InTests(c.Member)).ToList();
            var open = new Dictionary<string, string>(StringComparer.Ordinal);
            if (plain.Select(c => typeOf[c.Member]).Distinct(StringComparer.Ordinal).Count() > 1)
            {
                var ordered = plain.Select(c => c.By!).Distinct().ToList();
                var sure = ordered.All(x => x.File == ordered[0].File && Equals(x.Attrs.GetValueOrDefault("in"), ordered[0].Attrs.GetValueOrDefault("in"))
                                            && !x.Attrs.ContainsKey("when") && !x.Attrs.ContainsKey("only_if_none"));
                var last = sure ? ordered.OrderBy(x => x.Line).Last() : null;
                foreach (var c in plain)
                    if (c.By != last)
                        open[c.Member] = last != null
                            ? $"; registered before {facts.Entities[last.Src].Name} ({last.File}:{last.Line}), which is the one a single injection gets: this one runs only where every registration is asked for (IEnumerable<{facts.Entities[iface].Name.Split('.')[^1]}>)"
                            : $"; one of {ordered.Count} registrations for it whose order the reader cannot tell (other files or methods, a condition, TryAdd): which one an injection gets is not known";
            }
            foreach (var (member, why, by) in chosen)
            {
                var target = facts.Entities[member];
                var edge = facts.Edge(g.Key, "resolves_to", member, target.File, target.LineStart, "inferred").Rule(why.StartsWith("no registration", StringComparison.Ordinal) ? "di.only-implementation" : "di.registration");
                edge.Attrs["via"] = why + open.GetValueOrDefault(member, "");
                if (open.ContainsKey(member)) edge.Attrs["possible"] = true;
                if (by?.Attrs.GetValueOrDefault("key") is string key) edge.Attrs["key"] = key;
            }
        }
    }

    void Wrappers(List<(Note N, bool Test)> notes)
    {
        var bases = notes.Where(x => x.N.Kind == "message-base").Select(x => Target(x.N.A!)).Where(id => id != null).ToHashSet(StringComparer.Ordinal);
        var forwards = new Dictionary<(string Method, int Parameter), string>(); // -> the bus
        var names = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (n, _) in notes.Where(x => x.N.Kind == "forward"))
        {
            forwards.TryAdd((IdOf(n.A!), n.Index), n.Text!);
            names.TryAdd(IdOf(n.A!), n.A!.Name);
        }
        var hit = new HashSet<(string, int)>();
        if (forwards.Count > 0)
        {
            var declaredBy = facts.Edges.Values.Where(e => e.Rel is "implements" or "overrides").ToLookup(e => e.Src, e => e.Dst, StringComparer.Ordinal);
            var relays = notes.Where(x => x.N.Kind == "relay" && x.N.B is IParameterSymbol { ContainingSymbol: IMethodSymbol })
                .Select(x => (Target: (IdOf(x.N.A!), x.N.Index), Caller: (IdOf(((IParameterSymbol)x.N.B!).ContainingSymbol.OriginalDefinition), ((IParameterSymbol)x.N.B!).Ordinal),
                              Name: x.N.B!.ContainingSymbol.Name)).Distinct().ToList();
            var links = new List<((string, int) From, (string, int) To)>(); // a hit on From is a hit on To
            for (var round = 0; round < 8; round++)
            {
                var before = forwards.Count;
                // Callers hold the interface, not the class: the interface's method forwards too.
                foreach (var key in forwards.Keys.ToList())
                foreach (var above in declaredBy[key.Method])
                    if (forwards.TryAdd((above, key.Parameter), forwards[key])) { links.Add(((above, key.Parameter), key)); names.TryAdd(above, names[key.Method]); }
                // A method that hands its own parameter to a forwarding method forwards as well.
                foreach (var r in relays)
                    if (forwards.TryGetValue(r.Target, out var bus) && forwards.TryAdd(r.Caller, bus)) { links.Add((r.Caller, r.Target)); names.TryAdd(r.Caller.Item1, r.Name); }
                if (forwards.Count == before) break;
            }
            foreach (var (n, test) in notes.Where(x => x.N.Kind == "pass"))
            {
                var key = (IdOf(n.A!), n.Index);
                if (!forwards.TryGetValue(key, out var bus) || Site(n.Owner, n.Location) is not var (file, line, src)) continue;
                // Handed over as the very type the bus takes: still not a message, only the kind of thing a message is.
                if (Target(n.B!, allowSystem: true) is not { } message || bases.Contains(message)) continue;
                hit.Add(key);
                _inTests = test;
                var sent = facts.Edge(src, "publishes", message, file, line, "inferred").Rule("bus.wrapper");
                Door(sent, $"{bus}, sent through {names.GetValueOrDefault(key.Item1, n.A!.Name)}");
                ContractFields.Of(n.B as ITypeSymbol)?.Put(sent, "sends");
            }
            for (var changed = true; changed;)
            {
                changed = false;
                foreach (var (from, to) in links) if (hit.Contains(from) && hit.Add(to)) changed = true;
            }
        }
        // A wrapper nobody was seen calling with a concrete message stays a gap.
        foreach (var (n, _) in notes.Where(x => x.N.Kind == "forward"))
            if (!hit.Contains((IdOf(n.A!), n.Index)) && Site(n.Owner, n.Location) is var (file, line, src))
                facts.Gap(BodyDoors.NoMessageType, src, file, line);

        // The outbox case: classes derived from what the bus takes, published where they are created.
        var roots = notes.Where(x => x.N.Kind == "message-base").Select(x => (Id: Target(x.N.A!), Bus: x.N.Text!)).Where(x => x.Id != null)
            .GroupBy(x => x.Id!).ToDictionary(g => g.Key, g => g.First().Bus, StringComparer.Ordinal);
        if (roots.Count == 0) return;
        var children = facts.Edges.Values.Where(e => e.Rel is "inherits" or "implements").ToLookup(e => e.Dst, e => e.Src, StringComparer.Ordinal);
        var messages = new Dictionary<string, string>(StringComparer.Ordinal);
        var queue = new Queue<(string Id, string Bus)>(roots.Select(r => (r.Key, r.Value)));
        while (queue.Count > 0)
        {
            var (id, bus) = queue.Dequeue();
            foreach (var child in children[id])
                if (messages.TryAdd(child, bus)) queue.Enqueue((child, bus));
        }
        var published = facts.Edges.Values.Where(e => e.Rel == "publishes").Select(e => (e.Src, e.Dst)).ToHashSet();
        var projects = Graph.Projects(facts);
        foreach (var e in facts.Edges.Values.Where(e => e.Rel == "creates" && messages.ContainsKey(e.Dst)).OrderBy(e => e.Id, StringComparer.Ordinal).ToList())
        {
            if (published.Contains((e.Src, e.Dst)) || facts.Entities[e.Dst].Kind is not ("class" or "record" or "struct")) continue;
            _inTests = projects.TryGetValue(e.Src, out var project) && _testProjects.GetValueOrDefault(project);
            Door(facts.Edge(e.Src, "publishes", e.Dst, e.File, e.Line, "inferred").Rule("message.created-not-followed"), $"{messages[e.Dst]}: the message is created here, where it is sent was not followed");
        }
    }
}

/// <summary>Questions about the facts as a graph.</summary>
public static class Graph
{
    /// <summary>The project every type and member belongs to: entity id -> project id.</summary>
    public static Dictionary<string, string> Projects(Facts facts)
    {
        var owner = new Dictionary<string, string>(StringComparer.Ordinal);
        var members = facts.Edges.Values.Where(e => e.Rel == "has_member").ToLookup(e => e.Src, e => e.Dst, StringComparer.Ordinal);
        foreach (var d in facts.Edges.Values.Where(e => e.Rel == "declares"))
        {
            var stack = new Stack<string>([d.Dst]);
            while (stack.Count > 0)
            {
                var id = stack.Pop();
                if (!owner.TryAdd(id, d.Src)) continue;
                foreach (var m in members[id]) stack.Push(m);
            }
        }
        return owner;
    }
}
