using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Ctx;

// Two questions that need more than one thing looked up: "who calls this?" (callers) and "what happens
// when this runs?" (flow). Both give the part that was asked for and keep the rest one step away.
public static partial class Query
{
    static readonly Dictionary<string, string> StatusWords = new(StringComparer.Ordinal)
    {
        ["400"] = "Bad Request", ["401"] = "Unauthorized", ["403"] = "Forbidden", ["404"] = "Not Found", ["405"] = "Method Not Allowed",
        ["409"] = "Conflict", ["410"] = "Gone", ["412"] = "Precondition Failed", ["413"] = "Payload Too Large", ["415"] = "Unsupported Media Type",
        ["422"] = "Unprocessable Entity", ["423"] = "Locked", ["429"] = "Too Many Requests", ["500"] = "Internal Server Error", ["501"] = "Not Implemented",
        ["502"] = "Bad Gateway", ["503"] = "Service Unavailable",
    };

    /// <summary>An error answer as it reads: 404 Not Found, or 400 Bad Request "Invalid id".</summary>
    static string Refusal(Link l) =>
        (StatusWords.TryGetValue(l.Dst.Split(':')[^1], out var w) ? $"{l.Dst.Split(':')[^1]} {w}" : l.Dst.Split(':')[^1]) + (l.Attr("message") is { } said ? $" \"{said}\"" : "");

    sealed record Link(string Src, string Rel, string Dst, string? File, long? Line, string? Attrs, string Provenance)
    {
        public string? Attr(string key)
        {
            if (Attrs == null) return null;
            using var doc = JsonDocument.Parse(Attrs);
            return doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty(key, out var v)
                ? v.ValueKind == JsonValueKind.String ? v.GetString() : v.ToString() : null;
        }
    }

    /// <summary>The store read into memory as a graph, without the facts no walk needs (field reads, type uses).</summary>
    sealed class Net
    {
        public readonly Dictionary<string, Row> Nodes = new(StringComparer.Ordinal);
        public ILookup<string, Link> Out = null!, In = null!;
        readonly Dictionary<string, string> _project = new(StringComparer.Ordinal);
        readonly List<(string Dir, string Id)> _dirs = [];
        public readonly HashSet<string> Tests = new(StringComparer.Ordinal);
        /// <summary>Methods that share their name with another method of the same type: named with what they take.</summary>
        readonly HashSet<string> _overloads = new(StringComparer.Ordinal);
        /// <summary>Method that a route's lambda hands the request to -> the facts that say which route.</summary>
        public ILookup<string, Link> Handles = null!;

        public static Net Load(SqliteConnection db)
        {
            var net = new Net();
            foreach (var r in Entities(db, "kind <> 'external' OR id IN (SELECT dst FROM edges WHERE rel IN ('implements', 'overrides', 'consumes', 'publishes'))")) net.Nodes[r.Id] = r;
            var links = new List<Link>();
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT src, rel, dst, evidence_file, evidence_line, attrs, provenance FROM edges WHERE rel NOT IN ('uses', 'uses_type', 'annotated_with', 'references_package')";
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    links.Add(new Link(r.GetString(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(4) ? null : r.GetInt64(4),
                                       r.IsDBNull(5) ? null : r.GetString(5), r.GetString(6)));
            }
            net.Out = links.ToLookup(l => l.Src, StringComparer.Ordinal);
            net.In = links.ToLookup(l => l.Dst, StringComparer.Ordinal);
            net.Handles = links.Where(l => l.Rel == "serves_http" && l.Attrs != null && l.Attrs.Contains("\"handler\"", StringComparison.Ordinal) && l.Attr("handler") != null).ToLookup(l => l.Attr("handler")!, StringComparer.Ordinal);
            foreach (var g in net.Nodes.Values.Where(n => n.Kind is "method" or "constructor" && Open(n.Id) > 0).GroupBy(n => n.Id[..Open(n.Id)], StringComparer.Ordinal))
                if (g.Count() > 1) foreach (var n in g) net._overloads.Add(n.Id);
            foreach (var p in net.Nodes.Values.Where(n => n.Kind == "project"))
            {
                if (p.File != null) net._dirs.Add((Path.GetDirectoryName(p.File)?.Replace('\\', '/') ?? "", p.Id));
                if (p.Attrs != null && p.Attrs.Contains("\"tests\":true", StringComparison.Ordinal)) net.Tests.Add(p.Id);
                var stack = new Stack<string>(net.Out[p.Id].Where(l => l.Rel == "declares").Select(l => l.Dst));
                while (stack.Count > 0)
                {
                    var id = stack.Pop();
                    if (!net._project.TryAdd(id, p.Id)) continue;
                    foreach (var m in net.Out[id].Where(l => l.Rel == "has_member")) stack.Push(m.Dst);
                }
            }
            net._dirs.Sort((a, b) => b.Dir.Length.CompareTo(a.Dir.Length));
            return net;
        }

        /// <summary>The project a thing belongs to. A view or a settings file belongs to the project whose folder it is in.</summary>
        public string? ProjectId(string id)
        {
            if (_project.TryGetValue(id, out var p)) return p;
            if (!Nodes.TryGetValue(id, out var n) || n.File == null) return null;
            var found = _dirs.FirstOrDefault(d => d.Dir.Length == 0 || n.File.StartsWith(d.Dir + "/", StringComparison.OrdinalIgnoreCase));
            return found.Id;
        }

        public string Project(string id) => ProjectId(id) is { } p ? Nodes[p].Name : "(no project)";

        /// <summary>Whether two things are in projects that one solution holds: a repository with several
        /// applications keeps each one's calls with its own services.</summary>
        public bool Together(string a, string b)
        {
            if (ProjectId(a) is not { } pa || ProjectId(b) is not { } pb) return false;
            if (pa == pb) return true;
            var mine = To(pa, "contains_project").Select(l => l.Src).ToHashSet(StringComparer.Ordinal);
            return To(pb, "contains_project").Any(l => mine.Contains(l.Src));
        }
        public bool InTests(string id) => ProjectId(id) is { } p && Tests.Contains(p);

        HashSet<string>? _shared;
        /// <summary>Whether something else prints with the same name: two projects with a class of one name,
        /// not one file compiled into several projects (that is one thing to every question).</summary>
        public bool Shared(string id)
        {
            _shared ??= Nodes.Values.Where(n => n.Kind is "method" or "constructor" or "property" or "class" or "record" or "struct" or "interface")
                .GroupBy(n => Name(n.Id), StringComparer.Ordinal).Where(g => g.Select(n => (n.File, n.Line)).Distinct().Count() > 1)
                .SelectMany(g => g.Select(n => n.Id)).ToHashSet(StringComparer.Ordinal);
            return _shared.Contains(id);
        }
        public string Name(string id) => Nodes.TryGetValue(id, out var n) ? Search.Brief(n.Kind, n.Name) + (_overloads.Contains(id) ? Taking(id) : "") : Outside(id);

        /// <summary>A type or method of a package, not kept in the graph: dotnet:class:System.Runtime/System.AggregateException is AggregateException.</summary>
        static string Outside(string id)
        {
            if (!id.StartsWith("dotnet:", StringComparison.Ordinal) || id.IndexOf('/') is var slash && slash < 0) return id;
            var name = id[(slash + 1)..];
            if (name.IndexOf('(') is var paren and > 0) name = name[..paren];
            if (name.IndexOf('<') is var angle and > 0) name = name[..angle];
            var parts = name.Split('.');
            return id.StartsWith("dotnet:class:", StringComparison.Ordinal) || id.StartsWith("dotnet:type:", StringComparison.Ordinal) || parts.Length < 2
                ? parts[^1] : $"{parts[^2]}.{parts[^1]}".Replace(".#ctor", "");
        }

        /// <summary>The method a route is answered by: the one its lambda hands the request to, or the one it is mapped to.</summary>
        public static string Handler(Link serve) => serve.Attr("handler") ?? serve.Src;
        public string At(string id) => Nodes.TryGetValue(id, out var n) && n.File != null ? $"{n.File}:{n.Line}" : "";
        public IEnumerable<Link> From(string id, params string[] rels) => Out[id].Where(l => rels.Contains(l.Rel));
        public IEnumerable<Link> To(string id, params string[] rels) => In[id].Where(l => rels.Contains(l.Rel));

        public static readonly string[] Doors = ["serves_http", "consumes", "serves_grpc", "serves_wcf", "handles_event"];

        /// <summary>What a way into the code answers to: the routes it serves, the messages it handles.</summary>
        public List<string> Serves(string id) => From(id, Doors).Select(l => (l.Rel switch { "consumes" => "message ", "handles_event" => "the event ", _ => "" }) + Name(l.Dst)).Distinct().Order(StringComparer.Ordinal).ToList();

        /// <summary>The type arguments a call or an `implements` gives, as written: ["UserPasswordChangedEventArgs"].</summary>
        public static List<string> TypeArguments(Link l)
        {
            if (l.Attr("type_arguments") is not { } raw || !raw.StartsWith('[')) return [];
            try { return JsonSerializer.Deserialize<List<string>>(raw) ?? []; } catch (JsonException) { return []; }
        }

        /// <summary>Those that name a type, not a type parameter passed on (T, TResult).</summary>
        public static List<string> Concrete(Link l) => TypeArguments(l).Where(t => !System.Text.RegularExpressions.Regex.IsMatch(t, "^T([A-Z][A-Za-z0-9]*)?$") && !t.StartsWith('`')).ToList();

        /// <summary>Everything that calls a member: directly, or through the interface or base member it stands behind.</summary>
        public List<(Link Call, string? Through)> Callers(string id)
        {
            var list = To(id, "calls", "references").Select(l => (l, (string?)null)).ToList();
            // A constructor is called wherever its class is created.
            if (Nodes.TryGetValue(id, out var self) && self.Kind == "constructor")
                foreach (var type in To(id, "has_member")) list.AddRange(To(type.Src, "creates").Select(l => (l, (string?)null)));
            foreach (var above in From(id, "implements", "overrides").Select(l => l.Dst).Concat(To(id, "resolves_to").Select(l => l.Src)).Distinct())
                if (Nodes.TryGetValue(above, out var a) && a.Kind is not ("class" or "interface" or "record" or "struct"))
                    list.AddRange(To(above, "calls", "references").Select(l => (l, (string?)above)));
            // Asked about the interface's member: code that holds the class and calls its member directly counts too.
            if (self is { Kind: "method" or "property" } && To(id, "has_member").Any(t => Nodes.TryGetValue(t.Src, out var holder) && holder.Kind == "interface"))
                foreach (var below in To(id, "implements").Select(l => l.Src).Distinct())
                    list.AddRange(To(below, "calls", "references").Select(l => (l, (string?)below)));
            return list.Where(x => x.Item1.Src != id).DistinctBy(x => (x.Item1.Src, x.Item1.File, x.Item1.Line)).ToList();
        }

        /// <summary>The code that runs when a member is called: itself, or for an interface member the class
        /// the registrations choose, or the classes that implement it when there are few.</summary>
        public List<(string Id, string? Why)> Runs(string id, string? from = null, IReadOnlyList<string>? types = null)
        {
            if (!Nodes.TryGetValue(id, out var n) || n.Kind == "external") return [];
            var chosen = From(id, "resolves_to").DistinctBy(l => l.Dst).ToList();
            // A member of a generic interface (IEventConsumer<T>.OnEvent) called with T known on the way in
            // (PublishAsync(new UserPasswordChangedEventArgs(…))): only the classes that implement it for that T.
            var generic = types is { Count: > 0 } ? To(id, "has_member").Select(l => l.Src).FirstOrDefault(h => h.Contains('`') && Nodes.TryGetValue(h, out var x) && x.Kind == "interface") : null;
            bool Fits(string member) => To(member, "has_member").Select(l => l.Src).Any(cls => From(cls, "implements").Any(l => l.Dst == generic && TypeArguments(l).Any(types!.Contains)));
            if (generic != null && chosen.Where(c => Fits(c.Dst)).ToList() is { Count: > 0 } typed) chosen = typed;
            // A registration made by a test project, or by another application of the repository, is not the one
            // the caller runs with: the application's own comes first, then the ones of the caller's solution.
            if (chosen.Where(c => !InTests(c.Dst)).ToList() is { Count: > 0 } own && own.Count < chosen.Count) chosen = own;
            if (from != null && chosen.Where(c => Together(from, c.Dst)).ToList() is { Count: > 0 } near && near.Count < chosen.Count) chosen = near;
            if (chosen.Count > 0) return chosen.Select(c => (c.Dst, (string?)(c.Attr("via") ?? "chosen by its registration"))).ToList();
            var below = To(id, "implements", "overrides").Select(l => l.Src).Where(s => !InTests(s)).Distinct().ToList();
            if (generic != null && below.Where(Fits).ToList() is { Count: > 0 } fit) below = fit;
            var list = new List<(string, string?)> { (id, null) };
            if (below.Count is > 0 and <= 3) list.AddRange(below.Select(b => (b, (string?)$"it implements {Name(id)}")));
            return list;
        }
    }

    // ---------------------------------------------------------------- callers

    static string Plural(int n, string one, string many) => n == 1 ? $"1 {one}" : $"{n} {many}";

    /// <summary>Lines the reader could not resolve that name the member: calls that may be there but are not facts.
    /// Read from the files as they are, only the place is given.</summary>
    static List<string> Unresolved(SqliteConnection db, Row target, string folder)
    {
        var name = Short(NoArgs(target.Name));
        if (name.Length < 3 || target.Kind is not ("method" or "property" or "constructor")) return [];
        var found = new List<string>();
        var pattern = new System.Text.RegularExpressions.Regex($@"\b{System.Text.RegularExpressions.Regex.Escape(name)}\s*[(<]");
        using var cmd = db.CreateCommand();
        // Every unresolved line of a file, or only the first where an older index kept no more.
        cmd.CommandText = """
            SELECT g.file, COALESCE(l.value, g.line) FROM gaps g LEFT JOIN json_each(g.attrs, '$.lines') l
                WHERE g.reason = 'code the compiler could not resolve' AND g.file IS NOT NULL AND g.line IS NOT NULL ORDER BY 1, 2
            """;
        using var r = cmd.ExecuteReader();
        var lines = new Dictionary<string, string[]>(StringComparer.Ordinal);
        while (r.Read() && found.Count < 20)
        {
            var (file, line) = (r.GetString(0), r.GetInt64(1));
            if (file == target.File && line == target.Line) continue;
            if (!lines.TryGetValue(file, out var text))
            {
                try { text = File.ReadAllLines(Path.Combine(folder, file)); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { text = []; }
                lines[file] = text;
            }
            if (line >= 1 && line <= text.Length && pattern.IsMatch(text[line - 1]) && !found.Contains($"{file}:{line}")) found.Add($"{file}:{line}");
        }
        return found;
    }

    /// <summary>How many callers, and ways in, one reply lists without --limit: the rest are a --page away, and said so.</summary>
    const int CallersPage = 25;

    static int Callers(SqliteConnection db, Row target, bool up, bool json, TextWriter output, string root = ".", int? limit = null, int page = 1, bool steps = false)
    {
        var net = Net.Load(db);
        var all = net.Callers(target.Id);
        var app = all.Where(c => !net.InTests(c.Call.Src)).ToList();
        var tests = all.Where(c => net.InTests(c.Call.Src)).ToList();
        var name = net.Name(target.Id);

        List<List<string>> ways = [];
        var loose = new List<string>();
        if (up)
        {
            // Upwards until something is reached that is a way into the code, or that nothing calls. A way in
            // that another part of the repository calls (a route, a gRPC or WCF service, a message) is followed
            // on from there: the page that is affected may be two services away.
            string[] reach = ["calls_http", "calls_grpc", "calls_wcf", "publishes"];
            string[] typeDoors = ["serves_grpc", "serves_wcf"];
            bool Door(string id) => net.To(id, Net.Doors).Any();
            bool IsType(string id) => net.Nodes.TryGetValue(id, out var n) && n.Kind is "class" or "record" or "struct";
            // A route answered by a lambda belongs to the method the lambda is written in, beside the other routes
            // that method maps: a call inside one lambda leads to that lambda's route only. Such a lambda is a stop
            // of its own on the way up, "method\u0001lines".
            static string Real(string id) => id.Split('\u0001')[0];
            IEnumerable<Link> Lambdas(string id) => net.From(id, "serves_http").Where(l => Lines(l.Attr("body_lines")) != null);
            List<string> Above(string key)
            {
                if (key.Contains('\u0001'))
                    return Lambdas(Real(key)).Where(l => l.Attr("body_lines") == key.Split('\u0001')[1]).Select(l => l.Dst).Distinct().ToList();
                var id = key;
                if (Door(id)) return net.To(id, reach).Select(l => l.Src).Where(x => !net.InTests(x)).Distinct().ToList();
                if (net.Nodes.TryGetValue(id, out var n) && n.Kind == "view")
                    return net.To(id, "includes", "renders").Select(l => l.Src).Where(x => !net.InTests(x)).Distinct().ToList();
                // A class stands for its members here: a generated client that calls a service is used through them.
                if (IsType(id)) return net.From(id, "has_member").SelectMany(m => net.Callers(m.Dst)).Select(c => c.Call.Src).Where(x => !net.InTests(x) && !net.To(x, "has_member").Any(t => t.Src == id)).Distinct().ToList();
                // The method that maps a route to this one names it without calling it: the route is the way in, not that method.
                // A route whose lambda hands the request to this method is answered by it.
                var served = net.From(id, Net.Doors).Where(l => Lines(l.Attr("body_lines")) == null).Select(l => l.Dst).Concat(net.Handles[id].Select(l => l.Dst)).ToList();
                var list = new List<string>();
                foreach (var (call, _) in net.Callers(id).Where(c => (served.Count == 0 || c.Call.Rel != "references") && !net.InTests(c.Call.Src)))
                {
                    var inside = Lambdas(call.Src).Where(l => Lines(l.Attr("body_lines")) is var (from, to) && call.Line >= from && call.Line <= to).ToList();
                    if (inside.Count == 0) list.Add(call.Src);
                    else list.AddRange(inside.Where(l => l.Attr("handler") != id).Select(l => call.Src + "\u0001" + l.Attr("body_lines")));
                }
                list.AddRange(served);
                foreach (var type in net.To(id, "has_member").Select(l => l.Src))
                {
                    // The whole service only when the method is not one of its calls itself.
                    if (served.Count == 0) list.AddRange(net.From(type, typeDoors).Select(l => l.Dst));
                    // Nothing calls an event handler of a page: the page does, when it is used.
                    if (list.Count == 0) list.AddRange(net.To(type, "code_behind", "uses_model").Select(l => l.Src));
                }
                return list.Distinct().ToList();
            }
            // Code the program starts with, or the host runs by itself, is a way in too: start-up, a background service.
            string? StartUp(string id)
            {
                if (!net.Nodes.TryGetValue(id, out var n) || n.Kind != "method") return null;
                var type = net.To(id, "has_member").Select(l => l.Src).FirstOrDefault();
                var typeName = type != null && net.Nodes.TryGetValue(type, out var t) ? Short(t.Name) : "";
                var method = Short(n.Name);
                if (n.Name.EndsWith("<Main>$", StringComparison.Ordinal) || method == "Main" || (typeName == "Startup" && method.StartsWith("Configure", StringComparison.Ordinal))) return "start-up ";
                if (type != null && net.Out[type].Any(l => l.Rel is "inherits" or "implements" && (l.Dst.EndsWith(".BackgroundService", StringComparison.Ordinal) || l.Dst.EndsWith(".IHostedService", StringComparison.Ordinal))) &&
                    method is "ExecuteAsync" or "StartAsync" or "StopAsync") return "background service ";
                return method is "Application_Start" or "Session_Start" or "Application_BeginRequest" ? "start-up " : null;
            }
            bool Abstract(string id) => net.To(id, "has_member").Any(l => net.Nodes.TryGetValue(l.Src, out var holder) && holder.Kind == "interface");
            var parent = new Dictionary<string, string?>(StringComparer.Ordinal) { [target.Id] = null };
            var queue = new Queue<string>([target.Id]);
            while (queue.Count > 0 && parent.Count < 20000)
            {
                var id = queue.Dequeue();
                var isView = net.Nodes.TryGetValue(id, out var node) && node.Kind == "view";
                var above = Above(id);
                var hop = node != null && node.Kind is "grpc_method" or "grpc_service" or "wcf_operation" or "wcf_service" && above.Count > 0;
                var start = above.Count == 0 && id != target.Id ? StartUp(id) : null;
                if (id != target.Id && (Door(id) || isView || start != null) && !hop)
                {
                    var path = new List<string>();
                    for (string? cur = id; cur != null; cur = parent[cur]) path.Add((cur == id && start != null ? start : !net.Nodes.TryGetValue(cur, out var on) ? "" : on.Kind switch { "grpc_service" => "gRPC service ", "grpc_method" => "gRPC call ", "wcf_service" => "WCF service ", "wcf_operation" => "WCF call ", "ui_event" => "event ", _ => net.To(cur, "consumes").Any() ? "message " : "" }) + net.Name(Real(cur)));
                    // A _ViewStart file stands for every page it gives its layout to.
                    if (isView && node!.Attrs != null && JsonDocument.Parse(node.Attrs).RootElement is var about && about.TryGetProperty("layout_for", out var folder))
                        path[0] += $" (sets the layout of every page under {folder.GetString()}{(about.TryGetProperty("layout_not_for", out var not) ? ", except " + string.Join(", ", not.EnumerateArray().Select(x => x.GetString())) : "")})";
                    if (isView && net.From(id, "serves_http").Select(l => net.Name(l.Dst)).Distinct().Order(StringComparer.Ordinal).ToList() is { Count: > 0 } served)
                        path[0] += $" ({string.Join(", ", served.Take(3))}{(served.Count > 3 ? ", …" : "")})";
                    ways.Add(path);
                }
                // An interface's member runs as the classes that implement it, which were followed: not a loose end itself.
                if (above.Count == 0 && id != target.Id && !Door(id) && !isView && start == null && !Abstract(id)) loose.Add(net.Name(Real(id)));
                foreach (var a in above) if (parent.TryAdd(a, id)) queue.Enqueue(a);
            }
        }

        // One page of each list (--limit 0: all of it). What is not on this page is counted, by project too, and the
        // command for the next page is given: nothing is left out without saying so.
        var size = limit == 0 ? int.MaxValue : limit ?? CallersPage;
        var sites = all.OrderBy(c => c.Call.File, StringComparer.Ordinal).ThenBy(c => c.Call.Line).ToList();
        var waysSorted = ways.OrderBy(w => w[0], StringComparer.Ordinal).ToList();
        var starts = loose.Distinct().Order(StringComparer.Ordinal).ToList();
        var pages = Math.Max(1, (int)Math.Ceiling(new[] { sites.Count, waysSorted.Count, starts.Count }.Max() / (double)size));
        if (page > pages) page = pages;
        List<T> Page<T>(List<T> xs) => size == int.MaxValue ? xs : xs.Skip((page - 1) * size).Take(size).ToList();
        var nextPage = page < pages ? $"contexus callers \"{target.Id}\"{(up ? " --up" : "")}{(steps ? " --steps" : "")}{(limit != null ? $" --limit {limit}" : "")} --page {page + 1}{(json ? " --json" : "")}" : null;
        // A long way in by its first two steps, how many more, and its last two; --steps gives every step.
        static List<string> Cut(List<string> w) => w.Count <= 5 ? w : [w[0], w[1], $"({w.Count - 4} more)", w[^2], w[^1]];
        var byProject = app.GroupBy(c => net.Project(c.Call.Src)).OrderByDescending(g => g.Count()).ThenBy(g => g.Key, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.Count());
        if (json)
        {
            var shownSites = Page(sites);
            output.WriteLine(JsonSerializer.Serialize(new
            {
                id = target.Id, name = target.Name, callers = app.Count, callers_in_tests = tests.Count, by_project = byProject,
                page, pages, per_page = size == int.MaxValue ? (int?)null : size, next = nextPage,
                called_by = shownSites.Select(c => new
                {
                    name = net.Nodes.TryGetValue(c.Call.Src, out var s) ? s.Name : c.Call.Src, id = c.Call.Src, project = net.Project(c.Call.Src), file = c.Call.File, line = c.Call.Line,
                    through = c.Through == null ? null : net.Name(c.Through), worked_out = c.Call.Provenance == "inferred" ? c.Call.Attr("via") ?? "yes" : null, test = net.InTests(c.Call.Src) ? true : (bool?)null,
                }),
                ways_in_total = up ? waysSorted.Count : (int?)null, ways_in = up ? Page(waysSorted).Select(w => steps ? w : Cut(w)).ToList() : null, started_by_total = up && starts.Count > 0 ? starts.Count : (int?)null, started_by = up && starts.Count > 0 ? Page(starts) : null,
                unresolved_lines_naming_it = Unresolved(db, target, root) is { Count: > 0 } unread ? unread : null,
            }, Lean));
            return 0;
        }

        // Every call goes through the same interface member: said once, not on every line.
        // Two callers that print alike (overloads) are told apart by what they take.
        string Called(string id) => net.Name(id);
        var oneWay = app.Count > 0 && app.Select(c => c.Through).Distinct().ToList() is [{ } single] && tests.All(c => c.Through == single);
        void List(List<(Link Call, string? Through)> calls)
        {
            foreach (var project in calls.GroupBy(c => net.Project(c.Call.Src)).OrderBy(g => g.Key, StringComparer.Ordinal))
            foreach (var dir in project.GroupBy(c => Path.GetDirectoryName(c.Call.File ?? "")?.Replace('\\', '/') ?? "").OrderBy(g => g.Key, StringComparer.Ordinal))
            {
                output.WriteLine($"{project.Key}: {dir.Key}/");
                foreach (var caller in dir.GroupBy(c => c.Call.Src).OrderBy(g => net.Name(g.Key), StringComparer.Ordinal))
                {
                    var sites = string.Join(", ", caller.GroupBy(c => Path.GetFileName(c.Call.File ?? "")).Select(f => $"{f.Key}:{string.Join(",", f.Select(c => c.Call.Line).Distinct().Order())}"));
                    var notes = caller.Where(c => c.Through != null && !oneWay).Select(c => $"{(net.From(c.Through!, "implements").Any(i => i.Dst == target.Id) ? "calls" : "through")} {net.Name(c.Through!)}")
                        .Concat(caller.Where(c => c.Call.Provenance == "inferred").Select(c => $"worked out: {c.Call.Attr("via") ?? "not read directly"}")).Distinct().ToList();
                    output.WriteLine($"  {Called(caller.Key)}  ({sites}){(notes.Count > 0 ? "  [" + string.Join("; ", notes) + "]" : "")}");
                }
            }
        }

        var where = app.Select(c => net.Project(c.Call.Src)).Distinct().ToList();
        if (app.Count == 0)
        {
            output.WriteLine($"{(Unresolved(db, target, root).Count > 0 ? "No call the reader could resolve reaches" : "Nothing in the application calls")} {name}{Where(target)}.");
            var doors = net.Serves(target.Id);
            if (doors.Count > 0) output.WriteLine($"It is a way in: it answers {string.Join(", ", doors)}.");
        }
        else
        {
            var callers = app.Select(c => c.Call.Src).Distinct().Count();
            output.WriteLine($"{Plural(callers, "place calls", "places call")} {name}{Where(target)}, {(where.Count == 1 ? $"{(callers == 1 ? "" : "all ")}in {where[0]}" : $"in {where.Count} projects")}"
                             + (oneWay ? $", through {net.Name(app[0].Through!)}:" : ":"));
            if (pages > 1) output.WriteLine($"By project: {string.Join(", ", byProject.Select(p => $"{p.Key} {p.Value}"))}.");
            output.WriteLine();
            List(app.Intersect(Page(sites)).ToList());
        }
        if (tests.Count > 0 && tests.Intersect(Page(sites)).ToList() is { Count: > 0 } testsHere)
        {
            output.WriteLine();
            output.WriteLine($"Tests that call it ({tests.Select(c => c.Call.Src).Distinct().Count()}):");
            List(testsHere);
        }
        // A call the reader could not resolve is not a fact, but it is not nothing either.
        if (Unresolved(db, target, root) is { Count: > 0 } unresolved)
        {
            output.WriteLine();
            output.WriteLine($"Lines that name {Short(NoArgs(target.Name))}( that the reader could not resolve, so they may call it too: {string.Join(", ", unresolved)}");
        }
        if (up)
        {
            output.WriteLine();
            if (ways.Count == 0) output.WriteLine("No way into the application (a route, a message, a page) was found that reaches it.");
            else
            {
                output.WriteLine($"Reached from {Plural(ways.Count, "way in", "ways in")}:");
                foreach (var w in Page(waysSorted)) output.WriteLine("  " + string.Join(" → ", steps ? w : Cut(w)));
                if (!steps && waysSorted.Any(w => w.Count > 5)) output.WriteLine("  (--steps gives every step of each)");
            }
            if (Page(starts) is { Count: > 0 } startsHere) output.WriteLine($"Also reached from {(starts.Count == 1 ? "code" : $"{starts.Count} places")} that nothing in the repository calls (code a framework or a test runner calls, or that nothing uses): {string.Join(", ", startsHere)}");
        }
        if (pages > 1)
        {
            static string Span(int count, int from, int to) => count == 0 ? "none" : from >= count ? $"none of {count} on this page" : $"{from + 1} to {Math.Min(to, count)} of {count}";
            var (first, last) = ((page - 1) * size, page * size);
            output.WriteLine();
            output.WriteLine($"Page {page} of {pages}: calls {Span(sites.Count, first, last)}{(up ? $", ways in {Span(waysSorted.Count, first, last)}" : "")}{(starts.Count > 0 ? $", other starts {Span(starts.Count, first, last)}" : "")}."
                + (nextPage != null ? $" Next: {nextPage} (--limit 0 for all)." : ""));
        }
        return 0;
    }

    // ---------------------------------------------------------------- flow

    sealed class Stage
    {
        public required string Title;
        /// <summary>The thing the stage is about: the handler, the method behind the route.</summary>
        public string? About;
        public readonly List<(string Label, string What, string By, string? File, long? Line, string Id)> Does = [];
        public readonly List<(int Depth, string Id, string? WorkedOut)> Steps = [];
        public readonly List<Stage> Then = [];
        public readonly HashSet<string> Walked = new(StringComparer.Ordinal);
        /// <summary>Work started and not waited for (Task.Run): a stage of its own, not this one's work.</summary>
        public readonly List<(Link Call, string From)> Later = [];
        public int WorkedOut;
        public bool Repeat;
    }

    static readonly (string Rel, string Label)[] Effects =
    [
        ("writes_table", "writes the table"), ("migrates", "changes the table"), ("reads_table", "reads the table"), ("calls_procedure", "calls the stored procedure"), ("uses_sequence", "takes the next number of the sequence"),
        ("publishes", "publishes"), ("calls_http", "calls over HTTP"), ("calls_grpc", "calls the gRPC service"), ("calls_wcf", "calls the WCF service"), ("renders", "shows the view"),
        ("writes_cache", "writes the cache key"), ("reads_cache", "reads the cache key"), ("throws", "throws"), ("refuses", "answers with"),
        ("", "starts in the background"),
    ];

    static (int From, int To)? Lines(string? text) =>
        text?.Split('-') is [var a, var b] && int.TryParse(a, out var from) && int.TryParse(b, out var to) ? (from, to) : null;

    sealed class Walker(Net net)
    {
        readonly HashSet<string> _shown = new(StringComparer.Ordinal);
        /// <summary>The methods from the start of the stage to the one being read, each with the line of its call to the next.</summary>
        readonly List<(string Id, long? At)> _path = [];
        readonly List<List<string>> _types = [];

        public Stage Walk(string title, IEnumerable<(string Id, (int From, int To)? Lines)> starts, int level, string? about = null)
        {
            var stage = new Stage { Title = title, About = about };
            var list = starts.ToList();
            var key = string.Join("|", list.Select(s => s.Id).Order(StringComparer.Ordinal));
            if (!_shown.Add(key)) { stage.Repeat = true; return stage; }
            var sent = new List<Link>();
            foreach (var (id, lines) in list) Visit(stage, id, lines, 0, null, sent);
            // The exchange every message goes through is how messages travel, not one more message.
            bool Pipe(string id) => net.Nodes.TryGetValue(id, out var n) && n.Kind == "queue";
            if (sent.Any(l => l.Rel == "publishes" && !Pipe(l.Dst)))
            {
                sent.RemoveAll(l => l.Rel == "publishes" && Pipe(l.Dst));
                var pipes = net.Nodes.Values.Where(n => n.Kind == "queue").Select(n => net.Name(n.Id)).ToHashSet(StringComparer.Ordinal);
                stage.Does.RemoveAll(d => d.Label == "publishes" && pipes.Contains(d.What));
            }
            if (level >= 4) return stage;

            // Work it starts and does not wait for runs on its own, after or beside it.
            foreach (var g in stage.Later.GroupBy(x => x.Call.Dst).OrderBy(g => net.Name(g.Key), StringComparer.Ordinal))
            {
                var (call, from) = g.First();
                var runs = net.Runs(call.Dst, from, null).Select(r => r.Id).Where(r => !stage.Walked.Contains(r)).Distinct().ToList();
                if (runs.Count == 0) continue;
                stage.Then.Add(Walk($"{net.Name(call.Dst)} runs in the background, started by {net.Name(from)} ({call.Attr("background")}, {call.File}:{call.Line}); this does not wait for it",
                                    runs.Select(r => (r, ((int, int)?)null)), level + 1, call.Dst));
            }

            // What the stage sent out is picked up by something else in the repository: that is the next stage.
            foreach (var g in sent.GroupBy(l => (l.Rel, l.Dst)).OrderBy(g => net.Name(g.Key.Dst), StringComparer.Ordinal))
            {
                var what = net.Name(g.Key.Dst);
                var from = net.ProjectId(g.First().Src);
                var answers = Answers(g.Key.Rel, g.Key.Dst).Where(a => !net.InTests(a.Id) && !stage.Walked.Contains(a.Id)).ToList();
                // Several applications in one repository answer to the same name: the one in the caller's solution is meant.
                if (answers.Where(a => net.Together(g.First().Src, a.Id)).ToList() is { Count: > 0 } near && near.Count < answers.Count) answers = near;
                foreach (var (handler, lines, loose) in answers
                             .OrderBy(a => net.Project(a.Id), StringComparer.Ordinal).ThenBy(a => net.Name(a.Id), StringComparer.Ordinal))
                {
                    // A route the same project serves is that project calling itself: not a next stage.
                    if (g.Key.Rel == "calls_http" && net.ProjectId(handler) == from) continue;
                    var verb = g.Key.Rel == "publishes" ? "is handled" : "is answered";
                    var named = g.Key.Rel == "calls_http" ? net.To(g.Key.Dst, "serves_http").Where(l => l.Src == handler).Select(Net.Handler).FirstOrDefault() ?? handler : handler;
                    stage.Then.Add(Walk($"{what} {verb} in {net.Project(handler)} by {net.Name(named)} ({net.At(named)}){(loose ? " [possible: only the end of the address agrees]" : "")}",
                                        [(handler, lines)], level + 1, named));
                }
            }
            return stage;
        }

        void Visit(Stage stage, string id, (int From, int To)? lines, int depth, string? workedOut, List<Link> sent)
        {
            if (!stage.Walked.Add(id) || depth > 14 || stage.Walked.Count > 3000) return;
            stage.Steps.Add((depth, id, workedOut));
            if (workedOut != null) stage.WorkedOut++;
            _path.Add((id, null));
            Read(stage, id, lines, depth, sent);
            _path.RemoveAt(_path.Count - 1);
        }

        void Read(Stage stage, string id, (int From, int To)? lines, int depth, List<Link> sent)
        {
            foreach (var l in net.Out[id].OrderBy(l => l.Line).ThenBy(l => l.Rel, StringComparer.Ordinal).ThenBy(l => l.Dst, StringComparer.Ordinal))
            {
                // A route answered by a lambda: only the lines of that lambda belong to it.
                if (lines is var (from, to) && (l.Line < from || l.Line > to)) continue;
                if (Effects.FirstOrDefault(e => e.Rel == l.Rel) is { Label: { } label })
                {
                    // A table that is saved with the row that holds it is said so: it was worked out, not read.
                    _path[^1] = (id, l.Line);
                    stage.Does.Add((label, (l.Rel == "refuses" ? Refusal(l) : net.Name(l.Dst)) + (l.Rel == "writes_table" && l.Attr("with") is { } parent ? $" (saved together with {parent})" : "") + (l.Rel == "throws" ? WithStatus(l.Attr("statuses"), Answered(l)) : "") + (l.Rel is "writes_cache" or "reads_cache" ? Cached(l) : ""), net.Name(id), l.File, l.Line, id));
                    if (l.Rel is "publishes" or "calls_http" or "calls_grpc" or "calls_wcf") sent.Add(l);
                    continue;
                }
                switch (l.Rel)
                {
                    // A generated client hands the call to the channel: it goes over the wire, not to the class in this process.
                    case "calls" or "references" when net.From(id, "calls_wcf").Any():
                        break;
                    // A command queued here runs later, on its own: not part of this work.
                    case "calls" when l.Attr("queued") != null:
                        break;
                    // Started and not waited for (Task.Run, _ =): said here, walked as a stage of its own.
                    case "calls" or "references" or "creates" when l.Attr("background") is { } how:
                        stage.Does.Add(("starts in the background", $"{net.Name(l.Dst)} ({how})", net.Name(id), l.File, l.Line, id));
                        stage.Later.Add((l, id));
                        break;
                    case "calls" or "references":
                        _path[^1] = (id, l.Line);
                        // A request handed on by a method on the way (a mediator's IdentifiedCommandHandler): that method
                        // is on the path too, for the try around its sending on.
                        var handed = (l.Attr("handed_on_in") ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries)
                            .Select(h => h.Split('\t')).Where(h => h.Length == 2 && long.TryParse(h[1], out _)).Select(h => (h[0], (long?)long.Parse(h[1]))).ToList();
                        _path.AddRange(handed);
                        // The type arguments known on the way in, kept for the calls below: T of PublishAsync<T>.
                        var typed = Net.Concrete(l);
                        if (typed.Count > 0) _types.Add(typed);
                        foreach (var (next, why) in net.Runs(l.Dst, id, _types.LastOrDefault())) Visit(stage, next, null, depth + 1, why ?? (l.Provenance == "inferred" ? l.Attr("via") ?? "not read as a direct call" : null), sent);
                        if (typed.Count > 0) _types.RemoveAt(_types.Count - 1);
                        _path.RemoveRange(_path.Count - handed.Count, handed.Count);
                        break;
                    case "creates": // what its constructors do is part of creating it
                        var named = l.Attrs != null && JsonDocument.Parse(l.Attrs).RootElement is { ValueKind: JsonValueKind.Object } o && o.TryGetProperty("constructors", out var cs) && cs.ValueKind == JsonValueKind.Array
                            ? cs.EnumerateArray().Select(c => c.GetString()!).Where(net.Nodes.ContainsKey).ToList() : [];
                        if (named.Count == 0) named = net.From(l.Dst, "has_member").Where(m => net.Nodes.TryGetValue(m.Dst, out var n) && n.Kind == "constructor").Select(m => m.Dst).ToList();
                        _path[^1] = (id, l.Line);
                        foreach (var ctor in named) Visit(stage, ctor, null, depth + 1, null, sent);
                        break;
                }
            }
        }

        /// <summary>The other side of a cache key: who reads what this writes, who writes what this reads.</summary>
        string Cached(Link l)
        {
            var store = net.Nodes.TryGetValue(l.Dst, out var key) && key.Attrs != null && JsonDocument.Parse(key.Attrs).RootElement.TryGetProperty("store", out var s) ? s.GetString() : null;
            var other = l.Rel == "writes_cache" ? "reads_cache" : "writes_cache";
            var them = net.To(l.Dst, other).Where(o => o.Src != l.Src && !net.InTests(o.Src) && net.Together(o.Src, l.Src)).Select(o => net.Name(o.Src)).Distinct().Order(StringComparer.Ordinal).ToList();
            var removes = l.Attr("removes") != null ? "removes it; " : "";
            return $" ({store} cache; {removes}{(them.Count == 0 ? "nothing else here " + (l.Rel == "writes_cache" ? "reads" : "writes") + " it" : (l.Rel == "writes_cache" ? "read by " : "written by ") + string.Join(", ", them.Take(4)) + (them.Count > 4 ? ", …" : ""))})";
        }

        /// <summary>What becomes of an exception: the catch on the way that stops it; else the middleware, handler
        /// or filter of the application the flow runs in that turns it into a response, for its type or a type it
        /// derives from; else the one that takes any exception.</summary>
        /// <summary>The statuses an exception is made with, put first in what becomes of it: (404 Not Found or 403 Forbidden; ...).</summary>
        static string WithStatus(string? statuses, string answered)
        {
            if (statuses == null) return answered;
            var codes = statuses.Split(", ").Select(c => StatusWords.TryGetValue(c, out var w) ? $"{c} {w}" : c).ToList();
            var said = codes.Count == 1 ? codes[0] : $"{string.Join(", ", codes[..^1])} or {codes[^1]}";
            return answered.Length == 0 ? $" ({said})" : $" ({said}; {answered[2..]}";
        }

        string Answered(Link thrown)
        {
            var types = new List<string> { thrown.Dst };
            for (var i = 0; i < types.Count && i < 8; i++) types.AddRange(net.From(types[i], "inherits").Select(l => l.Dst).Where(t => !types.Contains(t)));
            // A try around the call that led here, nearest first.
            var again = new List<string>();
            for (var k = _path.Count - 1; k >= 0; k--)
            {
                var (at, line) = _path[k];
                foreach (var c in net.From(at, "catches").Where(c => types.Contains(c.Dst) && Lines(c.Attr("try_lines")) is var (from, to) && line >= from && line <= to).OrderBy(c => c.Line))
                {
                    if (c.Attr("throws_again") == null) return $" (caught{(again.Count > 0 ? $", after {string.Join(" and ", again)} throws it again," : "")} in {net.Name(at)}, {c.File}:{c.Line})";
                    again.Add($"{net.Name(at)} ({c.File}:{c.Line})");
                }
            }
            // The middleware of another application in the repository does not see it: only those of the projects
            // the flow's own project is built with.
            var start = _path.Count > 0 ? net.ProjectId(_path[0].Id) : null;
            var with = new List<string>();
            if (start != null)
            {
                with.Add(start);
                for (var i = 0; i < with.Count && i < 200; i++) with.AddRange(net.From(with[i], "references_project").Select(l => l.Dst).Where(p => !with.Contains(p)));
            }
            List<Link> For(IEnumerable<Link> links) => links.Where(h => !net.InTests(h.Src) && (start == null ? net.Together(h.Src, thrown.Src) : net.ProjectId(h.Src) is { } p && with.Contains(p))).ToList();
            var by = For(types.Where(t => !t.EndsWith("System.Exception", StringComparison.Ordinal)).SelectMany(t => net.To(t, "handles_exception")));
            var any = by.Count > 0 ? "" : "any exception ";
            if (by.Count == 0) by = For(net.In.Where(g => g.Key.EndsWith("System.Exception", StringComparison.Ordinal)).SelectMany(g => g).Where(l => l.Rel == "handles_exception"));
            var thrownAgain = again.Count > 0 ? $"; thrown again by {string.Join(" and ", again)}" : "";
            if (by.Count == 0) return again.Count > 0 ? $" (caught and{thrownAgain[1..]})" : "";
            return $" ({any}turned into a response by {string.Join("; ", by.DistinctBy(h => h.Src).Select(h => $"{net.Name(h.Src)}, {h.Attr("via")}{(h.Attr("status") is { } s ? $", {s}" : "")}").Distinct())}{thrownAgain})";
        }

        /// <summary>What in the repository picks up something that was sent: the handlers of a message, the
        /// method behind a route, the class behind a gRPC or WCF service.</summary>
        List<(string Id, (int From, int To)? Lines, bool Loose)> Answers(string rel, string dst)
        {
            var found = new List<(string, (int, int)?, bool)>();
            switch (rel)
            {
                case "publishes":
                    found.AddRange(net.To(dst, "consumes").Select(l => (l.Src, ((int, int)?)null, false)));
                    // Two services keep their own copy of a message class: the name is what they share.
                    if (net.Nodes.TryGetValue(dst, out var message))
                        foreach (var other in net.Nodes.Values.Where(n => n.Id != dst && n.Kind == message.Kind && Short(n.Name) == Short(message.Name)))
                            found.AddRange(net.To(other.Id, "consumes").Select(l => (l.Src, ((int, int)?)null, false)));
                    break;
                case "calls_http":
                    var served = net.To(dst, "serves_http").ToList();
                    if (served.Count == 0 && net.Nodes.TryGetValue(dst, out var call))
                    {
                        var routes = net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "serves_http")).ToList();
                        var scored = routes.Select(l => (Link: l, Score: Routes.Match(call.Name, net.Nodes[l.Dst].Name, l.Attr("partial") == "True"))).Where(x => x.Score >= 0).ToList();
                        if (scored.Count > 0) served = scored.Where(x => x.Score == scored.Max(y => y.Score)).Select(x => x.Link).ToList();
                        else return routes.Where(l => Routes.EndsWith(call.Name, net.Nodes[l.Dst].Name)).Select(l => (l.Src, Lines(l.Attr("body_lines")), true)).Distinct().ToList();
                    }
                    found.AddRange(served.Select(l => (l.Src, Lines(l.Attr("body_lines")), false)));
                    break;
                case "calls_grpc": found.AddRange(net.To(dst, "serves_grpc").Select(l => (l.Src, ((int, int)?)null, false))); break;
                case "calls_wcf": found.AddRange(net.To(dst, "serves_wcf").Select(l => (l.Src, ((int, int)?)null, false))); break;
            }
            return found.Distinct().ToList();
        }
    }

    static int Flow(SqliteConnection db, Row target, bool steps, bool json, TextWriter output, TextWriter error)
    {
        var net = Net.Load(db);
        var walker = new Walker(net);
        var stages = new List<Stage>();
        var askedBy = new List<Link>();
        string Site(string id) => $"{net.Name(id)} in {net.Project(id)} ({net.At(id)})";

        switch (target.Kind)
        {
            case "http_route":
                var served = net.To(target.Id, "serves_http").Where(l => !net.InTests(l.Src)).ToList();
                if (_project == null && served.Select(l => net.ProjectId(l.Src)).Distinct().Count() is > 1 and var n)
                    error.WriteLine($"contexus: note: {n} projects serve {target.Name}; add --project <project name, folder or project file> for one of them.");
                if (_project != null) served = served.Where(l => net.Nodes.TryGetValue(l.Src, out var by) && InProject(by)).ToList();
                askedBy.AddRange(net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "calls_http"))
                    .Where(l => l.Dst == target.Id || served.Any(s => Routes.Match(net.Nodes[l.Dst].Name, target.Name, s.Attr("partial") == "True") >= 0)));
                if (served.Count == 0) { output.WriteLine($"Nothing in this repository serves {target.Name}."); break; }
                foreach (var s in served.DistinctBy(s => (s.Src, s.Attr("api_version"))))
                    stages.Add(walker.Walk($"{target.Name}{(s.Attr("api_version") is { } version ? $" (API version{(version.Contains(',') ? "s" : "")} {version})" : "")} is served by {Site(Net.Handler(s))}{(Net.Handler(s) != s.Src ? $", mapped in {net.Name(s.Src)} ({s.File}:{s.Line})" : "")}", [(s.Src, Lines(s.Attr("body_lines")))], 0, Net.Handler(s)));
                break;
            // A page answers its routes through the handlers of its page model (OnGet, OnPost); then it shows itself.
            case "view" when net.From(target.Id, "uses_model").Select(l => l.Dst).SelectMany(m => net.From(m, "has_member")).Select(l => l.Dst)
                                .Where(m => net.From(m, "serves_http").Any())
                                // The handlers that serve the page's own address, written in the page's file.
                                .Concat(net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "serves_http")).Where(l => l.File == target.File && l.Src != target.Id).Select(l => l.Src))
                                .Distinct().ToList() is { Count: > 0 } pageHandlers:
                foreach (var h in pageHandlers)
                {
                    foreach (var route in net.From(h, "serves_http"))
                        askedBy.AddRange(net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "calls_http"))
                            .Where(l => l.Dst == route.Dst || Routes.Match(net.Nodes[l.Dst].Name, net.Nodes[route.Dst].Name, route.Attr("partial") == "True") >= 0));
                    askedBy.AddRange(net.To(h, "links_to"));
                    stages.Add(walker.Walk($"{Site(h)}, which answers {string.Join(", ", net.Serves(h))}", [(h, null)], 0, h));
                }
                if (net.From(target.Id, "calls", "renders", "includes").Any())
                    stages.Add(walker.Walk($"the page {target.Name} itself, as it is shown", [(target.Id, null)], 0, target.Id));
                break;
            case "method" or "constructor" or "property" or "view":
                var doors = net.Serves(target.Id).Concat(net.Handles[target.Id].Select(l => net.Name(l.Dst))).Distinct().ToList();
                foreach (var route in net.From(target.Id, "serves_http").Concat(net.Handles[target.Id]))
                    askedBy.AddRange(net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "calls_http"))
                        .Where(l => l.Dst == route.Dst || Routes.Match(net.Nodes[l.Dst].Name, net.Nodes[route.Dst].Name, route.Attr("partial") == "True") >= 0));
                stages.Add(walker.Walk($"{Site(target.Id)}{(doors.Count > 0 ? $", which answers {string.Join(", ", doors)}" : "")}", [(target.Id, null)], 0, target.Id));
                break;
            case "db_table" or "config_key" or "db_procedure":
                error.WriteLine($"contexus: {target.Name} is a {target.Kind.Replace('_', ' ')}, which does nothing by itself. `contexus show {target.Name}` lists the code that uses it.");
                return 2;
            default:
                // A message: the flow starts where it is handled. A class: at each of its ways in.
                // Each service keeps its own copy of a message class: the name is what they share.
                var copies = net.Nodes.Values.Where(n => n.Id == target.Id || (TypeKinds.Contains(target.Kind) && n.Kind == target.Kind && Short(n.Name) == Short(target.Name) && net.To(n.Id, "consumes", "publishes").Any())).Select(n => n.Id).ToList();
                if (!net.To(target.Id, "consumes", "publishes").Any() && target.Kind != "queue") copies = [target.Id];
                var handlers = copies.SelectMany(c => net.To(c, "consumes", "handles_event")).Select(l => l.Src).Where(s => !net.InTests(s) && (_project == null || copies.Count > 1 || net.Nodes.TryGetValue(s, out var by) && InProject(by))).Distinct().ToList();
                var ways = net.From(target.Id, "has_member").Select(l => l.Dst).Where(m => net.Serves(m).Count > 0).ToList();
                foreach (var h in handlers) stages.Add(walker.Walk($"{net.Name(target.Id)} is handled by {Site(h)}", [(h, null)], 0, h));
                foreach (var w in ways) stages.Add(walker.Walk($"{Site(w)}, which answers {string.Join(", ", net.Serves(w))}", [(w, null)], 0, w));
                if (handlers.Count > 0) askedBy.AddRange(copies.SelectMany(c => net.To(c, "publishes")));
                if (stages.Count == 0)
                {
                    var members = net.From(target.Id, "has_member").Select(l => l.Dst).Where(m => net.Nodes.TryGetValue(m, out var n) && n.Kind == "method").Select(net.Name).Order(StringComparer.Ordinal).ToList();
                    error.WriteLine($"contexus: {target.Name} is a {target.Kind}: name the method the flow should start at{(members.Count > 0 ? ":\n  " + string.Join("\n  ", members) : "")}");
                    return 2;
                }
                break;
        }
        askedBy = askedBy.Where(l => !net.InTests(l.Src)).DistinctBy(l => (l.Src, l.File, l.Line)).OrderBy(l => net.Project(l.Src), StringComparer.Ordinal).ThenBy(l => l.File, StringComparer.Ordinal).ThenBy(l => l.Line).ToList();

        if (json)
        {
            // A method's id is given once, in ids, by its name; inline only where two methods print alike.
            IEnumerable<Stage> All(Stage s) => s.Then.SelectMany(All).Prepend(s);
            var byIds = stages.SelectMany(All).SelectMany(s => s.Does).Select(d => (d.By, d.Id)).Distinct().ToList();
            var alike = byIds.GroupBy(x => x.By).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet(StringComparer.Ordinal);
            object Shape(Stage s) => new
            {
                what = s.Title, id = s.About, shown_above = s.Repeat ? true : (bool?)null,
                does = s.Does.GroupBy(d => (d.Label, d.What)).Select(g => new { g.Key.Label, g.Key.What, by = g.Select(d => new { d.By, id = alike.Contains(d.By) ? d.Id : null, d.File, d.Line }).Distinct() }),
                steps = steps ? s.Steps.Select(x => new { x.Depth, name = net.Name(x.Id), id = x.Id, at = net.At(x.Id), worked_out = x.WorkedOut }) : null,
                then = s.Then.Count > 0 ? s.Then.Select(Shape) : null,
            };
            output.WriteLine(JsonSerializer.Serialize(new
            {
                started_by = askedBy.Select(l => new { project = net.Project(l.Src), name = net.Name(l.Src), id = l.Src, file = l.File, line = l.Line }),
                flow = stages.Select(Shape),
                ids = byIds.Where(x => !alike.Contains(x.By)).OrderBy(x => x.By, StringComparer.Ordinal).ToDictionary(x => x.By, x => x.Id),
            }, Lean));
            return 0;
        }

        var files = new HashSet<string>(StringComparer.Ordinal);
        var named = new List<string>();
        int methods = 0, workedOut = 0;
        void Print(Stage s, string indent)
        {
            output.WriteLine($"{indent}{s.Title}{(s.Repeat ? " (shown above)" : "")}");
            if (s.About != null) named.Add(s.About);
            if (s.Repeat) return;
            methods += s.Walked.Count;
            workedOut += s.WorkedOut;
            foreach (var id in s.Walked) if (net.Nodes.TryGetValue(id, out var n) && n.File != null) files.Add(n.File);
            foreach (var g in s.Does.GroupBy(d => (d.Label, d.What)).OrderBy(g => Array.FindIndex(Effects, e => e.Label == g.Key.Label)).ThenBy(g => g.Key.What, StringComparer.Ordinal))
            {
                named.AddRange(g.Select(d => d.Id));
                var by = g.GroupBy(d => d.By).Select(b => $"{b.Key} ({string.Join(", ", b.GroupBy(d => d.File).Select(f => $"{f.Key}:{string.Join(",", f.Select(d => d.Line).Distinct().Order())}"))})");
                output.WriteLine($"{indent}  {g.Key.Label} {g.Key.What}: {string.Join("; ", by)}");
            }
            if (s.Does.Count == 0 || steps)
            {
                // Nothing it does reaches a table, a message or another service: then what it calls is the answer.
                var shown = steps ? s.Steps.Skip(1).ToList() : s.Steps.Where(x => x.Depth == 1).ToList();
                named.AddRange(shown.Select(x => x.Id));
                if (shown.Count == 0 && s.Does.Count == 0) output.WriteLine($"{indent}  calls nothing else in this repository");
                else if (!steps) output.WriteLine($"{indent}  calls {string.Join(", ", shown.Select(x => net.Name(x.Id)).Distinct())}");
                else if (shown.Count > 0)
                {
                    output.WriteLine($"{indent}  every method on the path:");
                    foreach (var x in shown) output.WriteLine($"{indent}  {new string(' ', x.Depth * 2)}{net.Name(x.Id)} ({net.At(x.Id)}){(x.WorkedOut != null ? $" [worked out: {x.WorkedOut}]" : "")}");
                }
            }
            if (s.Then.Count > 0)
            {
                output.WriteLine($"{indent}  then:");
                foreach (var t in s.Then) Print(t, indent + "    ");
            }
        }

        foreach (var (s, i) in stages.Select((s, i) => (s, i)))
        {
            if (i > 0) output.WriteLine();
            Print(s, "");
        }
        if (askedBy.Count > 0)
        {
            output.WriteLine();
            output.WriteLine("Started by:");
            foreach (var g in askedBy.GroupBy(l => (Project: net.Project(l.Src), l.Src)))
                output.WriteLine($"  {g.Key.Project}: {net.Name(g.Key.Src)} ({string.Join(", ", g.GroupBy(l => l.File).Select(f => $"{f.Key}:{string.Join(",", f.Select(l => l.Line).Distinct().Order())}"))})");
        }
        if (stages.Count > 0)
        {
            output.WriteLine();
            var gaps = 0L;
            var gapFiles = new List<string>();
            if (files.Count > 0)
            {
                using var cmd = db.CreateCommand();
                var names = files.Select((_, i) => "$f" + i).ToList();
                cmd.CommandText = $"SELECT count(DISTINCT file) FROM gaps WHERE file IN ({string.Join(",", names.Take(900))})";
                foreach (var (f, i) in files.Take(900).Select((f, i) => (f, i))) cmd.Parameters.AddWithValue(names[i], f);
                gaps = (long)(cmd.ExecuteScalar() ?? 0L);
                cmd.CommandText = cmd.CommandText.Replace("count(DISTINCT file)", "DISTINCT file") + " ORDER BY file LIMIT 3";
                using var r = cmd.ExecuteReader();
                while (r.Read()) gapFiles.Add(r.GetString(0));
            }
            output.WriteLine($"Followed {Plural(methods, "method", "methods")}{(workedOut > 0 ? $"; {Plural(workedOut, "step was", "steps were")} worked out rather than read as a direct call{(steps ? "" : ": --steps says how")}" : "")}."
                             + (steps ? "" : " Add --steps to list every method on the path."));
            if (gaps > 0) output.WriteLine($"The reader could not resolve some code in {Plural((int)gaps, "file", "files")} on this path ({string.Join(", ", gapFiles)}{(gaps > gapFiles.Count ? ", …" : "")}; see gaps.md), so a step may be missing.");
        }
        // A name above that something else in the repository has too: its id, to ask code, show or callers about this one.
        if (named.Distinct().Where(net.Shared).ToList() is { Count: > 0 } shared)
        {
            output.WriteLine();
            output.WriteLine("Names above that something else has too, by id (code, show and callers take the id):");
            foreach (var id in shared) output.WriteLine($"  {net.Name(id)} in {net.Project(id)}: {id}");
        }
        return 0;
    }
}

public static partial class Query
{
    /// <summary>What a method takes, from its id, as it is written in code: (Nullable&lt;Int32&gt;, CatalogItem).</summary>
    internal static string Taking(string id)
    {
        var open = Open(id);
        if (open < 0) return "";
        var parts = new List<string>();
        var depth = 0;
        var start = open + 1;
        for (var i = open + 1; i < id.Length - 1; i++)
        {
            if (id[i] is '{' or '<' or '[') depth++;
            else if (id[i] is '}' or '>' or ']') depth--;
            else if (id[i] == ',' && depth == 0) { parts.Add(id[start..i]); start = i + 1; }
        }
        if (start < id.Length - 1) parts.Add(id[start..^1]);
        return "(" + string.Join(", ", parts.Select(p => System.Text.RegularExpressions.Regex.Replace(p.Trim(), @"(?:[A-Za-z_][A-Za-z0-9_]*\.)+", "").Replace('{', '<').Replace('}', '>'))) + ")";
    }

    /// <summary>Where the parameter list at the end of an id starts: -1 when it has none. A project name can hold brackets too.</summary>
    internal static int Open(string id)
    {
        if (!id.EndsWith(')')) return -1;
        var depth = 0;
        for (var i = id.Length - 1; i >= 0; i--)
        {
            if (id[i] == ')') depth++;
            else if (id[i] == '(' && --depth == 0) return i;
        }
        return -1;
    }

    /// <summary>A parameter list in a form two spellings of it share: int? and Nullable&lt;Int32&gt;, string and String.</summary>
    internal static string Params(string list)
    {
        var text = System.Text.RegularExpressions.Regex.Replace(list.Trim().TrimStart('(').TrimEnd(')'), @"(?:[A-Za-z_][A-Za-z0-9_]*\.)+", "").Replace('{', '<').Replace('}', '>').Replace(" ", "");
        text = System.Text.RegularExpressions.Regex.Replace(text, @"Nullable<([^<>]+)>", "$1").Replace("?", "");
        return System.Text.RegularExpressions.Regex.Replace(text, @"[A-Za-z_][A-Za-z0-9_]*", m => m.Value.ToLowerInvariant() switch
        {
            "int" => "int32", "long" => "int64", "short" => "int16", "bool" => "boolean", "float" => "single", "uint" => "uint32", "ulong" => "uint64", var other => other,
        });
    }
}
