using System.Text;
using Microsoft.Data.Sqlite;

namespace Ctx;

/// <summary>
/// Finding something from what it does rather than from what it is called. For every thing in the store
/// one row is kept: the words of its name, the words around it (its comment, the route it serves, the tables
/// it touches, the messages it sends, its folder), whether it is a way into the code, and one line that says
/// what it is. `find` scores the rows against the words that were asked.
/// </summary>
public static class Search
{
    public sealed record Row(string Id, string Words, string Context, int Role, string Line);

    /// <summary>Ways in first, then code, then details, with tests after the application.</summary>
    public const int Entry = 0, Code = 1, Detail = 2, Tests = 3;

    static readonly HashSet<string> Types = new(StringComparer.Ordinal) { "class", "record", "struct", "interface", "enum", "delegate", "module" };
    static readonly HashSet<string> Details = new(StringComparer.Ordinal) { "property", "field", "constructor", "enum_member", "event", "package", "file" };
    static readonly string[] Doors = ["serves_http", "consumes", "serves_grpc", "serves_wcf", "handles_event"];

    // ---------------------------------------------------------------- words

    /// <summary>The words in a name or a sentence, in lower case: CreateOrderAsync -> create, order, async;
    /// "POST /api/orders" -> post, api, orders.</summary>
    public static List<string> Split(string? text)
    {
        var words = new List<string>();
        if (string.IsNullOrEmpty(text)) return words;
        var sb = new StringBuilder();
        void Flush() { if (sb.Length > 0) { words.Add(sb.ToString().ToLowerInvariant()); sb.Clear(); } }
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (!char.IsLetterOrDigit(c)) { Flush(); continue; }
            // A new word starts at a capital after a small letter (orderId), and at the last capital of a run
            // that is followed by a small letter (HTTPClient -> http, client).
            if (sb.Length > 0 && char.IsUpper(c) && (char.IsLower(text[i - 1]) || (i + 1 < text.Length && char.IsLower(text[i + 1]) && char.IsUpper(text[i - 1])))) Flush();
            else if (sb.Length > 0 && char.IsDigit(c) != char.IsDigit(text[i - 1])) Flush();
            sb.Append(c);
        }
        Flush();
        return words;
    }

    /// <summary>A word without its ending, so orders, ordering and ordered are found by order.</summary>
    public static string Stem(string w)
    {
        if (w.Length > 5 && w.EndsWith("ing", StringComparison.Ordinal)) return w[..^3];
        if (w.Length > 4 && w.EndsWith("ies", StringComparison.Ordinal)) return w[..^3] + "y";
        if (w.Length > 4 && w.EndsWith("ed", StringComparison.Ordinal)) return w[..^2];
        if (w.Length > 4 && w.EndsWith("es", StringComparison.Ordinal) && w[^3] is 's' or 'x' or 'h') return w[..^2];
        if (w.Length > 3 && w.EndsWith('s') && !w.EndsWith("ss", StringComparison.Ordinal)) return w[..^1];
        return w;
    }

    // Words people use for the same act. Code says Create where a person says place or add.
    static readonly string[][] Alike =
    [
        ["create", "add", "new", "place", "submit", "insert", "register", "make", "post"],
        ["delete", "remove", "cancel", "drop", "clear"],
        ["update", "edit", "change", "modify", "set", "save", "put", "patch"],
        ["get", "fetch", "read", "load", "list", "find", "query", "search", "show", "view", "retrieve"],
        ["send", "publish", "emit", "raise", "notify", "dispatch"],
        ["handle", "consume", "receive", "process", "subscribe"],
        ["login", "signin", "authenticate", "auth", "logon"],
        ["logout", "signout", "logoff"],
        ["pay", "payment", "charge", "checkout", "purchase", "buy"],
        ["user", "customer", "account", "buyer", "member"],
        ["item", "product", "catalog"],
        ["cart", "basket"],
        ["email", "mail"],
        ["setting", "config", "configuration", "option"],
        ["database", "db", "table", "sql"],
    ];

    static readonly HashSet<string> Filler = new(StringComparer.Ordinal)
        { "the", "a", "an", "is", "are", "to", "of", "in", "on", "for", "and", "or", "what", "where", "which", "who", "how", "does", "do", "when", "it", "this", "that", "with", "by", "from", "happens", "happen", "all" };

    // ---------------------------------------------------------------- the rows

    static string TypeAndMember(Entity e)
    {
        if (!e.Id.StartsWith("dotnet:", StringComparison.Ordinal) || e.Kind is "project" or "solution" or "package") return e.Name;
        return Brief(e.Kind, e.Name);
    }

    /// <summary>A name without its namespace: Shop.Orders.OrderService.Place -> OrderService.Place.</summary>
    public static string Brief(string kind, string name)
    {
        var paren = name.IndexOf('(');
        var bare = paren > 0 ? name[..paren] : name;
        var cuts = new List<int>();
        var depth = 0;
        for (var i = 0; i < bare.Length; i++)
        {
            if (bare[i] is '<' or '[') depth++;
            else if (bare[i] is '>' or ']') depth--;
            else if (bare[i] == '.' && depth == 0 && i + 1 < bare.Length && bare[i + 1] != '<') cuts.Add(i);
        }
        var type = Types.Contains(kind);
        if (!type && kind is not ("method" or "property" or "field" or "constructor" or "event" or "enum_member" or "external")) return name;
        var keep = type ? 1 : 2;
        return cuts.Count < keep ? bare : bare[(cuts[^keep] + 1)..];
    }

    static readonly Dictionary<string, string> KindWords = new(StringComparer.Ordinal)
    {
        ["compose_service"] = "docker compose service container", ["dockerfile"] = "docker dockerfile image container", ["pipeline"] = "pipeline ci build workflow",
        ["k8s_resource"] = "kubernetes k8s manifest", ["cloud_resource"] = "cloud resource infrastructure", ["cloud_template"] = "cloud template infrastructure",
        ["config_file"] = "settings config configuration file", ["build_file"] = "build props msbuild file", ["wcf_service"] = "wcf service soap", ["wcf_operation"] = "wcf operation call soap",
        ["grpc_service"] = "grpc service", ["grpc_method"] = "grpc call", ["http_route"] = "route endpoint http", ["db_table"] = "database table", ["config_key"] = "setting config",
        ["queue"] = "queue exchange broker", ["ui_event"] = "event ui screen", ["app_part"] = "aspire app host resource", ["view"] = "view page screen", ["cache_key"] = "cache key cached",
    };

    /// <summary>What the one line of a piece of the infrastructure says, from what it holds, in this order.</summary>
    static readonly Dictionary<string, string[]> Held = new(StringComparer.Ordinal)
    {
        ["compose_service"] = ["image", "ports", "build"], ["dockerfile"] = ["base_images", "exposes", "starts"], ["pipeline"] = ["type", "triggers", "dotnet_sdk", "dotnet_commands"],
        ["k8s_resource"] = ["type", "images", "ports"], ["cloud_resource"] = ["type", "source"], ["config_file"] = ["format", "listens_on"], ["build_file"] = ["sdk", "settings"],
        ["app_part"] = ["type", "image"],
    };

    static string? Text(object value) => value switch
    {
        string s => s,
        IEnumerable<object> list => list.Select(x => x?.ToString()).Where(x => !string.IsNullOrEmpty(x)).ToList() is { Count: > 0 } items
            ? string.Join(", ", items.Take(3)) + (items.Count > 3 ? $" and {items.Count - 3} more" : "") : null,
        System.Collections.IEnumerable list => Text(list.Cast<object>().ToList()),
        _ => value.ToString(),
    };

    public static IEnumerable<Row> Rows(Facts facts)
    {
        var outgoing = facts.Edges.Values.ToLookup(e => e.Src, StringComparer.Ordinal);
        var incoming = facts.Edges.Values.ToLookup(e => e.Dst, StringComparer.Ordinal);
        var projectOf = Graph.Projects(facts);
        var tests = facts.Entities.Values.Where(e => e.Kind == "project" && e.Attrs.GetValueOrDefault("tests") is true).Select(e => e.Id).ToHashSet(StringComparer.Ordinal);
        string Name(string id) => facts.Entities.TryGetValue(id, out var e) ? TypeAndMember(e) : id;
        string Names(IEnumerable<Edge> edges, Func<Edge, string> other, int max = 3)
        {
            var list = edges.Select(other).Select(Name).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList();
            return string.Join(", ", list.Take(max)) + (list.Count > max ? $" and {list.Count - max} more" : "");
        }

        foreach (var e in facts.Entities.Values.OrderBy(e => e.Id, StringComparer.Ordinal))
        {
            if (e.Kind == "external") continue; // things from packages are found by name only
            var mine = outgoing[e.Id].ToList();
            var toMe = incoming[e.Id].ToList();
            IEnumerable<Edge> Out(params string[] rels) => mine.Where(x => rels.Contains(x.Rel));
            IEnumerable<Edge> In(params string[] rels) => toMe.Where(x => rels.Contains(x.Rel));

            var context = new List<string>();
            var line = new List<string>();
            void Say(string what, IEnumerable<Edge> edges, Func<Edge, string> other)
            {
                var list = edges.ToList();
                if (list.Count == 0) return;
                line.Add($"{what} {Names(list, other)}");
                context.AddRange(list.Select(other).Distinct().Select(Name));
            }
            var summary = e.Attrs.GetValueOrDefault("summary") as string;
            if (summary != null) context.Add(summary);
            if (e.File != null) context.Add(e.File); // folder and file: docker-compose.yml, richnav.yml, appsettings.json
            if (e.Attrs.GetValueOrDefault("namespace") is string ns) context.Add(ns);
            // What kind of thing it is, in the words a person would ask with: "the WCF service", "the compose file".
            if (!e.Id.StartsWith("dotnet:", StringComparison.Ordinal)) context.Add(KindWords.GetValueOrDefault(e.Kind, e.Kind.Replace('_', ' ')));
            if (e.Attrs.GetValueOrDefault("text_words") is string shown) context.Add(shown);
            // A pipeline is found by its steps and the SDK it installs, a service by its image.
            if (Held.ContainsKey(e.Kind) || e.Kind == "pipeline")
                foreach (var (k, v) in e.Attrs)
                    if (k is not ("settings" or "packages") && v is not null)
                        context.Add(v is string s ? s : v is System.Collections.IEnumerable list ? string.Join(' ', list.Cast<object>()) : v.ToString() ?? "");

            Say("serves", Out("serves_http", "serves_grpc", "serves_wcf"), x => x.Dst);
            Say("handles the message", Out("consumes"), x => x.Dst);
            Say("is run by the event", Out("handles_event"), x => x.Dst);
            Say("writes the table", Out("writes_table", "migrates"), x => x.Dst);
            Say("reads the table", Out("reads_table"), x => x.Dst);
            Say("publishes", Out("publishes"), x => x.Dst);
            Say("calls over the network", Out("calls_http", "calls_grpc", "calls_wcf"), x => x.Dst);
            Say("stored in the table", Out("maps_to"), x => x.Dst);
            Say("registered for", Out("registered_as").Where(x => x.Dst != e.Id), x => x.Dst);
            Say("shows the view", Out("renders"), x => x.Dst);
            Say("reads the setting", Out("reads_config"), x => x.Dst);
            switch (e.Kind)
            {
                case "http_route":
                    Say("served by", In("serves_http"), x => x.Attrs.GetValueOrDefault("handler") as string ?? x.Src);
                    Say("called by", In("calls_http"), x => x.Src);
                    break;
                case "db_table":
                    Say("holds the class", In("maps_to"), x => x.Src);
                    Say("written by", In("writes_table"), x => x.Src);
                    Say("read by", In("reads_table"), x => x.Src);
                    break;
                case "cache_key":
                    Say("written by", In("writes_cache"), x => x.Src);
                    Say("read by", In("reads_cache"), x => x.Src);
                    break;
                case "config_key":
                    Say("set in", In("sets"), x => x.Src);
                    Say("read by", In("reads_config", "binds_config"), x => x.Src);
                    break;
                case "view":
                    Say("shown by", In("renders"), x => x.Src);
                    Say("has the model", Out("uses_model"), x => x.Dst);
                    break;
                case "grpc_method" or "grpc_service" or "wcf_operation":
                    Say("answered by", In("serves_grpc", "serves_wcf"), x => x.Src);
                    Say("called by", In("calls_grpc", "calls_wcf"), x => x.Src);
                    break;
                case "ui_event":
                    Say("runs", In("handles_event"), x => x.Src);
                    break;
                default:
                    if (e.Kind is "queue" or "wcf_service" || Types.Contains(e.Kind))
                    {
                        Say("published by", In("publishes"), x => x.Src);
                        Say("handled by", In("consumes"), x => x.Src);
                    }
                    break;
            }
            if (Types.Contains(e.Kind))
            {
                context.AddRange(Out("inherits", "implements").Select(x => Name(x.Dst)));
                if (line.Count == 0 && summary == null)
                {
                    // IEquatable and the like are what the compiler adds to a record: they say nothing about it.
                    var above = Names(Out("inherits", "implements").Where(x => !x.Dst.Contains("/System.", StringComparison.Ordinal)), x => x.Dst, 2);
                    if (above.Length > 0) line.Add($"is a {above}");
                }
            }
            // A file of the infrastructure says what it holds: the image and ports of a service, the base image of a Dockerfile.
            if (line.Count == 0 && Held.TryGetValue(e.Kind, out var keys))
                foreach (var k in keys)
                    if (e.Attrs.GetValueOrDefault(k) is { } v && Text(v) is { Length: > 0 } text) line.Add($"{k.Replace('_', ' ')} {text}");
            var said = string.Join("; ", line.Take(3));
            if (summary != null) said = said.Length == 0 ? summary : $"{said}. {summary}";
            if (said.Length > 220) said = said[..220] + "…";

            var role = Out(Doors).Any() || e.Kind is "http_route" or "view" ? Entry : Details.Contains(e.Kind) || e.Kind == "config_key" ? Detail : Code;
            bool InTests(string id) => projectOf.TryGetValue(id, out var project) && tests.Contains(project);
            // Tests, code a tool wrote, and an address only a test calls come after the application's own code.
            if (InTests(e.Id) || (e.File != null && facts.Generated.Contains(e.File)) ||
                (e.Kind == "http_route" && !In("serves_http").Any() && In("calls_http").Any() && In("calls_http").All(x => InTests(x.Src)))) role += Tests;
            yield return new Row(e.Id, string.Join(' ', Split(TypeAndMember(e)).Distinct()), string.Join(' ', context.SelectMany(Split).Distinct()), role, said);
        }
    }

    // ---------------------------------------------------------------- asking

    public sealed record Hit(string Id, int Role, string Line, int Matched, double Score);

    /// <summary>The rows that have the words asked for, the ones with the most of them first; among those,
    /// ways in before code before details, and the application before its tests.</summary>
    public static List<Hit> Ask(SqliteConnection db, string text, string? kind)
    {
        var asked = Split(text).Where(w => !Filler.Contains(w)).Select(Stem).Distinct().ToList();
        if (asked.Count == 0) asked = Split(text).Select(Stem).Distinct().ToList();
        if (asked.Count == 0) return [];
        var alike = asked.ToDictionary(w => w, w => Alike.Where(g => g.Contains(w)).SelectMany(g => g).Where(x => x != w).ToHashSet(StringComparer.Ordinal), StringComparer.Ordinal);

        var rows = new List<(string Id, HashSet<string> Words, HashSet<string> Context, int Role, string Line)>();
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = kind == null ? "SELECT id, words, context, role, line FROM search"
                : "SELECT s.id, s.words, s.context, s.role, s.line FROM search s JOIN entities e ON e.id = s.id WHERE e.kind = $k";
            if (kind != null) cmd.Parameters.AddWithValue("$k", kind);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                rows.Add((r.GetString(0), r.GetString(1).Split(' ').Select(Stem).ToHashSet(StringComparer.Ordinal),
                          r.GetString(2).Split(' ').Select(Stem).ToHashSet(StringComparer.Ordinal), r.GetInt32(3), r.GetString(4)));
        }
        if (rows.Count == 0) return [];
        // A word that few things have says more than one that most things have.
        var weight = asked.ToDictionary(w => w, w => Math.Log(1 + (double)rows.Count / (1 + rows.Count(x => x.Words.Contains(w) || x.Context.Contains(w)))), StringComparer.Ordinal);

        var hits = new List<Hit>();
        foreach (var row in rows)
        {
            var matched = 0;
            var score = 0.0;
            foreach (var w in asked)
            {
                var got = row.Words.Contains(w) ? 3.0 : row.Context.Contains(w) ? 1.0
                    : alike[w].Overlaps(row.Words) ? 1.5 : alike[w].Overlaps(row.Context) ? 0.5 : 0.0;
                if (got == 0) continue;
                matched++;
                score += got * weight[w];
            }
            if (matched > 0) hits.Add(new Hit(row.Id, row.Role, row.Line, matched, score));
        }
        // The application before tests and generated code; among those, the best fit, with a way in ahead of
        // code and code ahead of a detail when they fit about as well.
        static double Lift(int role) => (role % Tests) switch { Entry => 1.25, Code => 1.0, _ => 0.7 };
        return hits.OrderByDescending(h => h.Matched).ThenBy(h => h.Role / Tests).ThenByDescending(h => h.Score * Lift(h.Role)).ThenBy(h => h.Role).ThenBy(h => h.Id.Length).ThenBy(h => h.Id, StringComparer.Ordinal).ToList();
    }
}
