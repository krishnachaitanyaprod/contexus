using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace Ctx;

// brief on a table, and brief with no name (the whole repository): the same as the JavaScript version's
// (tableBrief and overview in js/src/brief.ts), with what .NET has: entity classes, project SDKs, NuGet packages.
public static partial class Query
{
    static JsonElement? RowAttr(Row r, string key)
    {
        if (r.Attrs == null) return null;
        using var doc = JsonDocument.Parse(r.Attrs);
        return doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty(key, out var v) ? v.Clone() : null;
    }

    static List<string> RowList(Row r, string key) =>
        RowAttr(r, key) is { ValueKind: JsonValueKind.Array } a ? a.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToList() : [];

    /// <summary>ReturnBookHandler.Handle: a method with its type.</summary>
    static string Said(Net net, string id) => Bare(net.Name(id)).EndsWith("<Main>$", StringComparison.Ordinal)
        ? $"the start of {Path.GetFileName(net.Nodes.GetValueOrDefault(id)?.File ?? "Program.cs")}" : string.Join('.', Bare(net.Name(id)).Split('.').TakeLast(2));

    /// <summary>
    /// The ways in to a method: the routes, messages and events that lead to it, then the jobs it runs in;
    /// a method nothing here calls is named itself.
    /// </summary>
    static (List<string> Routes, List<string> Others, List<Link> Serves) WaysIn(Net net, string id)
    {
        var routes = new List<string>();
        var others = new List<string>();
        var serves = new List<Link>();
        var seen = new HashSet<string>(StringComparer.Ordinal) { id };
        var level = new List<string> { id };
        for (var d = 0; d < 8 && level.Count > 0 && seen.Count < 400; d++)
        {
            var next = new List<string>();
            foreach (var x in level)
            {
                var links = net.From(x, "serves_http").Concat(net.Handles[x]).Where(l => l.Attr("test") == null).ToList();
                serves.AddRange(links);
                routes.AddRange(links.Select(l => l.Attr("text") ?? net.Name(l.Dst)));
                var doors = net.Serves(x).Where(s => s.StartsWith("message ", StringComparison.Ordinal) || s.StartsWith("the event ", StringComparison.Ordinal)).ToList();
                others.AddRange(doors);
                // A handler other code calls is reached from that code too.
                var callers = net.Callers(x).Where(c => !net.InTests(c.Call.Src) && c.Call.Attr("queued") == null).ToList();
                if ((links.Count > 0 || doors.Count > 0) && callers.Count == 0) continue;
                if (links.Count == 0 && doors.Count == 0 && BackgroundOf(net, x) is { } job) { others.Add(job); continue; }
                if (callers.Count == 0 && x != id && links.Count == 0 && doors.Count == 0) { others.Add(Said(net, x)); continue; }
                foreach (var (call, _) in callers) if (seen.Add(call.Src)) next.Add(call.Src);
            }
            level = next;
        }
        if (routes.Count == 0 && others.Count == 0) others.Add(Said(net, id));
        return (routes.Distinct().ToList(), others.Distinct().ToList(), serves);
    }

    /// <summary>
    /// A table as a person asks about it: what it holds, the routes, jobs and messages that add, change and delete
    /// its rows, the code that sends those requests, the rows the database deletes with its own, and what reads it.
    /// </summary>
    static int TableBrief(SqliteConnection db, string folder, Net net, Row t, bool json, TextWriter output)
    {
        var text = new List<string>();
        var items = new List<Item>();
        var noun = t.Kind == "db_view" ? "view" : "table";
        var models = net.To(t.Id, "maps_to").Where(l => !net.InTests(l.Src)).Select(l => Short(Bare(net.Name(l.Src))))
            .Where(m => !m.Equals(t.Name, StringComparison.OrdinalIgnoreCase)).Distinct().Order(StringComparer.Ordinal).ToList();
        var title = $"The {noun} {t.Name}{(models.Count > 0 ? $" (the {(models.Count == 1 ? "model" : "models")} {List(models)})" : "")}";
        items.Add(new Item(noun, t.Name, t.File, t.Line));
        var columns = RowList(t, "columns").Select(c => c.Split(':')[0].Trim().Split(' ')[0]).Where(c => Regex.IsMatch(c, @"^[\w$]+$")).ToList();
        if (columns.Count > 0) text.Add($"Its columns are {Some(columns, 6)}.");

        // What it points to and what points to it; what the database deletes with a row, and what a row is deleted with.
        var up = net.From(t.Id, "relates_to").Where(l => l.Dst != t.Id).OrderBy(l => net.Name(l.Dst), StringComparer.Ordinal).ToList();
        var parents = up.Select(l => net.Name(l.Dst)).Distinct().ToList();
        if (parents.Count > 0) text.Add($"Each row points to {Some(parents.Select(p => IsPlural(p) ? $"a row in {p}" : A(p)), 4)}.");
        var withParent = up.Where(l => l.Attr("on_delete") == "Cascade").Select(l => net.Name(l.Dst)).Distinct().ToList();
        if (withParent.Count > 0) text.Add($"The database deletes a row when the row it points to in {List(withParent.Take(3))} is deleted.");
        foreach (var l in up) items.Add(new Item("points to", $"{net.Name(l.Dst)}{(l.Attr("property") is { } p ? $" ({p})" : "")}", l.File, l.Line));
        var cascade = new List<(Link Link, string Parent)>();
        var seen = new HashSet<string>(StringComparer.Ordinal) { t.Id };
        var level = new List<string> { t.Id };
        for (var d = 0; d < 3 && level.Count > 0; d++)
        {
            var next = new List<string>();
            foreach (var p in level)
                foreach (var l in net.To(p, "relates_to").OrderBy(l => net.Name(l.Src), StringComparer.Ordinal))
                {
                    var how = l.Attr("on_delete");
                    if (how is not ("Cascade" or "SetNull") || !seen.Add(l.Src)) continue;
                    cascade.Add((l, p));
                    if (how == "Cascade") next.Add(l.Src);
                }
            level = next;
        }
        var gone = cascade.Where(x => x.Link.Attr("on_delete") == "Cascade").ToList();
        var emptied = cascade.Where(x => x.Link.Attr("on_delete") == "SetNull").ToList();
        if (gone.Count > 0) text.Add($"With each deleted row, the database also deletes the rows that belong to it in {Tables(gone.Select(x => net.Name(x.Link.Src)))}{(emptied.Count > 0 ? $", and empties the link to it in {Regex.Replace(Tables(emptied.Select(x => net.Name(x.Link.Src))), "^the table ", "")}" : "")}.");
        else if (emptied.Count > 0) text.Add($"The database empties the link to a deleted row in {Tables(emptied.Select(x => net.Name(x.Link.Src)))}.");
        foreach (var (l, p) in cascade.Take(BriefMax))
            items.Add(new Item(l.Attr("on_delete") == "Cascade" ? "cascade" : "set null", $"{net.Name(l.Src)}{(l.Attr("on_delete") == "Cascade" ? ": deleted with" : $".{l.Attr("property")}: emptied when deleting")} {net.Name(p)}", l.File, l.Line));
        var children = net.To(t.Id, "relates_to").Select(l => net.Name(l.Src)).Where(n => n != t.Name && gone.All(x => net.Name(x.Link.Src) != n)).Distinct().Order(StringComparer.Ordinal).ToList();
        if (children.Count > 0) text.Add($"Rows in {Tables(children)} point to it.");

        // The code that writes, by what it does, with the ways in to it.
        var ways = new Dictionary<string, (List<string> Routes, List<string> Others, List<Link> Serves)>(StringComparer.Ordinal);
        (List<string> Routes, List<string> Others, List<Link> Serves) Way(string id) => ways.TryGetValue(id, out var w) ? w : ways[id] = WaysIn(net, id);
        static bool Migration(Link l) => Regex.IsMatch(l.File ?? "", @"(^|/)Migrations?/", RegexOptions.IgnoreCase);
        var writes = net.To(t.Id, "writes_table").Where(l => l.Attr("test") == null && !net.InTests(l.Src) && net.Nodes.ContainsKey(l.Src))
            .OrderBy(l => Aside().IsMatch(l.File ?? "") ? 1 : 0).ThenBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
        static string OpOf(Link l)
        {
            var op = l.Attr("op");
            if (op != null && Regex.IsMatch(op, "^(save|upsert|addorupdate|merge)", RegexOptions.IgnoreCase)) return "added or changed";
            return OpWord(op) switch { "adds rows to" => "added", "deletes rows from" => "deleted", "marks rows as deleted in" => "marked as deleted", _ => "changed" };
        }
        var changing = new List<Link>();
        foreach (var op in new[] { "added", "added or changed", "changed", "marked as deleted", "deleted" })
        {
            var ws = writes.Where(l => OpOf(l) == op && !Migration(l)).ToList();
            if (ws.Count == 0) continue;
            var doors = ws.SelectMany(l => Way(l.Src).Routes).Distinct().Concat(ws.SelectMany(l => Way(l.Src).Others).Distinct()).ToList();
            text.Add($"Rows are {op} by {Some(doors, 4)}.");
            foreach (var l in ws) changing.AddRange(Way(l.Src).Serves);
            var label = op switch { "added" => "adds", "deleted" => "deletes", "changed" => "changes", "added or changed" => "saves", _ => "marks" };
            // Every method that writes, with every way in to it.
            foreach (var l in ws.DistinctBy(l => l.Src))
            {
                var from = Way(l.Src).Routes.Concat(Way(l.Src).Others).Where(x => x != Said(net, l.Src)).ToList();
                items.Add(new Item(label, $"{Said(net, l.Src)}{(from.Count > 0 ? $", from {List(from)}" : "")}", l.File, l.Line));
            }
        }
        // The code here that sends the requests that change it, and the forms that post to them.
        var routeIds = changing.Select(l => l.Dst).Where(net.Nodes.ContainsKey).ToHashSet(StringComparer.Ordinal);
        var sent = routeIds.Count == 0 ? [] : net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "calls_http"))
            .Where(l => l.Attr("test") == null && !net.InTests(l.Src) && changing.Any(r => l.Dst == r.Dst || Routes.Match(net.Nodes[l.Dst].Name, net.Nodes[r.Dst].Name, r.Attr("partial") == "True") >= 0))
            .DistinctBy(l => l.Src).ToList();
        var forms = changing.Select(Net.Handler).Distinct().SelectMany(h => net.To(h, "links_to"))
            .Where(l => (l.Attr("via") ?? "").StartsWith("posts to", StringComparison.Ordinal) && !net.InTests(l.Src)).DistinctBy(l => l.Src).ToList();
        var senders = sent.Concat(forms).OrderBy(l => Aside().IsMatch(l.File ?? "") ? 1 : 0).ThenBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
        if (senders.Count > 0)
        {
            var who = senders.Select(l => Said(net, l.Src)).Distinct().ToList();
            text.Add($"In this repository, {Some(who, 3)} {(who.Count == 1 ? "sends" : "send")} those requests.");
            foreach (var l in senders.Take(BriefMax)) items.Add(new Item("sender", Said(net, l.Src), l.File, l.Line));
        }
        // Triggers the database runs on it.
        var triggers = net.To(t.Id, "watches_table").DistinctBy(l => l.Src).OrderBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
        if (triggers.Count > 0)
        {
            var also = triggers.SelectMany(w => net.From(w.Src, "writes_table")).Select(l => net.Name(l.Dst)).Where(n => n != t.Name).Distinct().ToList();
            text.Add($"The database runs {(triggers.Count == 1 ? "the trigger" : "the triggers")} {Some(triggers.Select(w => net.Name(w.Src)), 3)} on it{(also.Count > 0 ? $", which change{(triggers.Count == 1 ? "s" : "")} {Tables(also)}" : "")}.");
            foreach (var w in triggers.Take(BriefMax)) items.Add(new Item("trigger", net.Name(w.Src), w.File, w.Line));
        }
        var migrations = writes.Where(Migration).Select(l => l.File).Distinct().Count();
        if (migrations > 0) text.Add($"{(migrations == 1 ? "A migration changes" : $"{migrations} migrations change")} it too.");

        // What reads it: the routes first.
        var reads = net.To(t.Id, "reads_table").Where(l => l.Attr("test") == null && !net.InTests(l.Src) && net.Nodes.ContainsKey(l.Src) && !Migration(l)).DistinctBy(l => l.Src)
            .OrderBy(l => Aside().IsMatch(l.File ?? "") ? 1 : 0).ThenBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
        if (reads.Count > 0)
        {
            var routes = reads.Take(40).SelectMany(l => Way(l.Src).Routes).Distinct().OrderBy(r => r.StartsWith("GET ", StringComparison.Ordinal) ? 0 : 1).ToList();
            text.Add($"{(reads.Count == 1 ? $"{Said(net, reads[0].Src)} reads it" : $"{reads.Count} methods read it")}{(routes.Count > 0 ? $", for {Some(routes, 3)}" : "")}.");
            foreach (var l in reads.Take(BriefMax)) items.Add(new Item("reads", Said(net, l.Src), l.File, l.Line));
            if (reads.Count > BriefMax) items.Add(new Item("reads", $"+ {reads.Count - BriefMax} more", null, null));
        }
        if (writes.Count == 0 && reads.Count == 0) text.Add("Nothing in this repository reads or changes it that the reader could follow.");
        return PrintBrief(db, folder, t, title, text, items, json, output);
    }

    static readonly (string Pattern, string Name)[] DbLibraries =
    [
        (@"^Microsoft\.EntityFrameworkCore(\.|$)", "Entity Framework Core"), (@"^Dapper(\.|$)", "Dapper"), (@"^linq2db(\.|$)", "LinqToDB"),
        (@"^NHibernate$", "NHibernate"), (@"^MongoDB\.Driver$", "the MongoDB driver"), (@"^Marten$", "Marten"), (@"^RavenDB\.Client$", "RavenDB"),
    ];
    static readonly (string Pattern, string Name)[] DbEngines =
    [
        (@"^(Microsoft\.EntityFrameworkCore\.SqlServer|Microsoft\.Data\.SqlClient|System\.Data\.SqlClient)$", "SQL Server"),
        (@"^(Npgsql(\..+)?|Marten)$", "PostgreSQL"), (@"^(Microsoft\.EntityFrameworkCore\.Sqlite|Microsoft\.Data\.Sqlite(\.Core)?|System\.Data\.SQLite(\.Core)?)$", "SQLite"),
        (@"^(Pomelo\.EntityFrameworkCore\.MySql|MySql\.Data|MySqlConnector|MySql\.EntityFrameworkCore)$", "MySQL"),
        (@"^Microsoft\.EntityFrameworkCore\.Cosmos$", "Cosmos DB"), (@"^(MongoDB\.Driver|MongoDB\.EntityFrameworkCore)$", "MongoDB"),
    ];
    static readonly Dictionary<string, string> SdkNames = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Microsoft.NET.Sdk.Web"] = "ASP.NET Core", ["Microsoft.NET.Sdk.BlazorWebAssembly"] = "Blazor WebAssembly", ["Microsoft.NET.Sdk.Razor"] = "Razor",
        ["Microsoft.NET.Sdk.Worker"] = "a worker service", ["Microsoft.NET.Sdk.Functions"] = "Azure Functions", ["MSBuild.Sdk.SqlProj"] = "a SQL project",
    };
    // Settings every app has: not what this one needs to run.
    [GeneratedRegex(@"^(Logging|AllowedHosts|Serilog|Kestrel|ASPNETCORE_\w+|DOTNET_\w+)(:|$)", RegexOptions.IgnoreCase)]
    private static partial Regex CommonSettings();

    /// <summary>
    /// The whole repository in a few sentences: its projects and what they are built with, the database, the main
    /// parts of what it serves, the tables most of the code works with, the outside services it calls and its settings.
    /// </summary>
    static int Overview(SqliteConnection db, string folder, bool json, TextWriter output)
    {
        var net = Net.Load(db);
        var text = new List<string>();
        var items = new List<Item>();
        bool Here(string? file) => _project == null || file != null && InProject(new Row("", "", "", file, null, null, ""));
        var projects = net.Nodes.Values.Where(n => n.Kind == "project" && !net.Tests.Contains(n.Id) && Here(n.File)).ToList();
        // Named by its one top solution, or else by its folder.
        var top = net.Nodes.Values.Where(n => n.Kind == "solution").GroupBy(n => n.File?.Count(ch => ch == '/') ?? 0).OrderBy(g => g.Key).FirstOrDefault()?.ToList();
        var name = _project ?? (top is [var sln] ? Path.GetFileNameWithoutExtension(sln.Name) : Path.GetFileName(Path.GetFullPath(folder).TrimEnd('/', '\\')));

        // Each route counts for the project that declares its handler.
        var served = net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "serves_http"))
            .Where(l => l.Attr("test") == null && !net.InTests(l.Src) && Here(l.File)).DistinctBy(l => l.Dst).ToList();
        var perProject = served.GroupBy(l => net.ProjectId(Net.Handler(l)) ?? net.ProjectId(l.Src) ?? "").ToDictionary(g => g.Key, g => g.Count(), StringComparer.Ordinal);
        var kinds = served.GroupBy(l => net.ProjectId(Net.Handler(l)) ?? net.ProjectId(l.Src) ?? "").ToDictionary(g => g.Key, g => g.Select(l => l.Attr("via")).OfType<string>().Distinct().ToList(), StringComparer.Ordinal);
        string Built(Row p)
        {
            var sdk = RowAttr(p, "sdk")?.GetString();
            var said = sdk != null && SdkNames.TryGetValue(sdk, out var s) ? s : null;
            var via = kinds.GetValueOrDefault(p.Id) ?? [];
            var how = via.Select(v => v switch { "controller" => "controllers", "Razor page" => "Razor Pages", "Blazor page" => "Blazor pages", "minimal API" => "minimal APIs", _ => v }).Order(StringComparer.Ordinal).ToList();
            return said == null ? "" : how.Count > 0 && said == "ASP.NET Core" ? $"{said}: {List(how)}" : said;
        }
        var ordered = projects.OrderByDescending(p => perProject.GetValueOrDefault(p.Id)).ThenBy(p => Built(p).Length == 0 ? 1 : 0).ThenBy(p => p.Name, StringComparer.Ordinal).ToList();
        if (ordered.Count == 1) text.Add(Built(ordered[0]) is { Length: > 0 } b ? $"It is one project, {ordered[0].Name}, built with {b}." : $"It is one project, {ordered[0].Name}.");
        else if (ordered.Count > 1)
        {
            var main = ordered.Where(p => perProject.GetValueOrDefault(p.Id) > 0 || Built(p).Length > 0).Select(p => Built(p) is { Length: > 0 } b ? $"{p.Name} ({b})" : p.Name).ToList();
            text.Add($"It holds {ordered.Count} projects{(main.Count > 0 ? $"; the main ones are {Some(main, 4)}" : "")}.");
        }
        foreach (var p in ordered.Take(BriefMax)) items.Add(new Item("project", Built(p) is { Length: > 0 } b ? $"{p.Name}: {b}" : p.Name, p.File, 1));

        // The database: the libraries the code reaches it through, and the engines their providers are for.
        var packages = new List<(string Name, string? File, long? Line)>();
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT e.dst, e.evidence_file, e.evidence_line, e.src FROM edges e WHERE e.rel = 'references_package'";
            using var r = cmd.ExecuteReader();
            while (r.Read())
                if (!net.Tests.Contains(r.GetString(3)) && Here(r.IsDBNull(1) ? null : r.GetString(1)))
                    packages.Add((r.GetString(0).Replace("nuget:package:", ""), r.IsDBNull(1) ? null : r.GetString(1), r.IsDBNull(2) ? null : r.GetInt64(2)));
        }
        var libs = DbLibraries.Where(x => packages.Any(p => Regex.IsMatch(p.Name, x.Pattern))).ToList();
        var engines = DbEngines.Where(x => packages.Any(p => Regex.IsMatch(p.Name, x.Pattern))).Select(x => x.Name).Distinct().ToList();
        var tables = net.Nodes.Values.Where(n => n.Kind is "db_table" or "db_view").ToList();
        var use = tables.ToDictionary(t => t.Id, t => net.To(t.Id, "reads_table", "writes_table").Where(l => !net.InTests(l.Src) && l.Attr("test") == null).Select(l => l.Src).Distinct().Count(), StringComparer.Ordinal);
        var busiest = tables.Where(t => use[t.Id] > 0).OrderByDescending(t => use[t.Id]).ThenBy(t => t.Name, StringComparer.Ordinal).ToList();
        if (libs.Count > 0 || engines.Count > 0 || tables.Count > 0)
            text.Add($"It keeps its data{(libs.Count > 0 ? $" through {List(libs.Select(x => x.Name).Distinct())}" : "")}{(engines.Count > 0 ? $" in {List(engines)}" : "")}{(tables.Count > 0 ? $"{(libs.Count + engines.Count > 0 ? "," : "")} in {tables.Count} {(tables.Count == 1 ? "table" : "tables")}" : "")}{(busiest.Count > 0 ? $"; the ones most of the code works with are {Some(busiest.Select(t => t.Name), 5)}" : "")}.");
        foreach (var (pattern, n) in libs.Concat(DbEngines.Where(x => engines.Contains(x.Name)).DistinctBy(x => x.Name)))
            if (packages.FirstOrDefault(p => Regex.IsMatch(p.Name, pattern)) is { Name: not null } p) items.Add(new Item("database", $"{n} ({p.Name})", p.File, p.Line));
        foreach (var t in busiest.Take(8)) items.Add(new Item("table", $"{t.Name}: used by {use[t.Id]} {(use[t.Id] == 1 ? "method" : "methods")}", t.File, t.Line));

        // What it serves: routes grouped by the first part of the address after what most of them share (/api, /v1).
        var pages = served.Where(l => l.Attr("via") is "Razor page" or "Blazor page").ToList();
        var api = served.Except(pages).ToList();
        List<string> Segs(Link l) => net.Name(l.Dst).Split(' ', 2)[^1].Split('/').Where(x => x.Length > 0 && !Regex.IsMatch(x, @"^[{:\[]")).ToList();
        var shared = new List<string>();
        for (var i = 0; i < 4; i++)
        {
            // A shared part is a namespace (/api, /v1), not a controller: the routes under it go two parts further.
            var most = api.Select(Segs).Where(s => s.Count > i + 2 && shared.Select((x, k) => s[k].Equals(x, StringComparison.OrdinalIgnoreCase)).All(b => b))
                .GroupBy(s => s[i], StringComparer.OrdinalIgnoreCase).OrderByDescending(g => g.Count()).FirstOrDefault();
            if (most == null || most.Count() < api.Count * 0.6) break;
            shared.Add(most.Key);
        }
        string AreaOf(List<string> s)
        {
            var i = s.Count >= shared.Count && shared.Select((x, k) => s[k].Equals(x, StringComparison.OrdinalIgnoreCase)).All(b => b) ? shared.Count : 0;
            while (i < s.Count - 1 && Regex.IsMatch(s[i], @"^(api|rest|v\d+(\.\d+)?)$", RegexOptions.IgnoreCase)) i++;
            return "/" + string.Join('/', s.Take(i + 1));
        }
        var areas = served.GroupBy(l => AreaOf(Segs(l)), StringComparer.OrdinalIgnoreCase).Where(g => g.Key != "/").OrderByDescending(g => g.Count()).ThenBy(g => g.Key, StringComparer.Ordinal).ToList();
        if (api.Count > 0 || pages.Count > 0)
            text.Add($"It answers {api.Count} {(api.Count == 1 ? "route" : "routes")}{(pages.Count > 0 ? $" and serves {pages.Count} {(pages.Count == 1 ? "page" : "pages")}" : "")}{(areas.Count > 1 ? $"; the largest parts are {Some(areas.Select(g => $"{g.Key} ({g.Count()})"), 5)}" : "")}.");
        foreach (var g in areas) { var first = g.OrderBy(l => l.File, StringComparer.Ordinal).ThenBy(l => l.Line).First(); items.Add(new Item("area", $"{g.Key}: {g.Count()} {(g.Count() == 1 ? "route" : "routes")}", first.File, first.Line)); }

        // Messages and events it handles; the outside services and settings it uses most.
        var messages = net.Nodes.Keys.SelectMany(id => net.From(id, "consumes")).Where(l => !net.InTests(l.Src)).Select(l => l.Dst).Distinct().Count();
        var events = net.Nodes.Keys.SelectMany(id => net.From(id, "handles_event")).Where(l => !net.InTests(l.Src)).Select(l => l.Dst).Distinct().Count();
        if (messages + events > 0)
            text.Add($"It handles {string.Join(" and ", new[] { messages > 0 ? $"{messages} {(messages == 1 ? "message" : "messages")}" : null, events > 0 ? $"{events} {(events == 1 ? "event" : "events")}" : null }.OfType<string>())} of its own.");
        var outside = net.Out.SelectMany(g => g).Where(l => l.Rel is "calls" or "creates" && !net.InTests(l.Src) && Here(l.File))
            .Select(l => (Link: l, Kind: OutsideKind(l.Dst))).Where(x => x.Kind != null).GroupBy(x => x.Kind!.Value.Library)
            .OrderByDescending(g => g.Count()).ThenBy(g => g.Key, StringComparer.Ordinal).ToList();
        if (outside.Count > 0) text.Add($"It calls the outside {(outside.Count == 1 ? "service" : "services")} {Some(outside.Select(g => g.Key), 5)}.");
        foreach (var g in outside.Take(8)) items.Add(new Item(g.First().Kind!.Value.Kind, $"{g.Key}: {g.Count()} {(g.Count() == 1 ? "call" : "calls")}", g.First().Link.File, g.First().Link.Line));
        var readers = net.Nodes.Values.Where(n => n.Kind == "config_key").Select(n => (Key: n, Reads: net.To(n.Id, "reads_config", "binds_config").Where(l => !net.InTests(l.Src) && Here(l.File) && !Aside().IsMatch(l.File ?? "")).ToList()))
            .Where(x => x.Reads.Count > 0).ToList();
        // A section (baseUrls) is said through its keys (baseUrls:apiBase).
        var settings = readers.Where(x => !CommonSettings().IsMatch(x.Key.Name) && !readers.Any(o => o.Key.Name.StartsWith(x.Key.Name + ":", StringComparison.OrdinalIgnoreCase))).OrderByDescending(x => x.Reads.Select(l => l.Src).Distinct().Count()).ThenBy(x => x.Key.Name, StringComparer.Ordinal).ToList();
        // Settings it will not run without: code that reads one stops with a message that names it.
        var stops = net.Out.SelectMany(g => g).Where(l => l.Rel is "exits" or "refuses" or "throws" && !net.InTests(l.Src)).GroupBy(l => l.Src)
            .ToDictionary(g => g.Key, g => g.Select(l => l.Attr("message") ?? l.Attr("text") ?? "").ToList(), StringComparer.Ordinal);
        var needed = settings.Where(x => x.Reads.Any(l => stops.TryGetValue(l.Src, out var m) && m.Any(s => s.Contains(x.Key.Name, StringComparison.OrdinalIgnoreCase)))).ToList();
        if (needed.Count > 0) text.Add($"It stops without the {(needed.Count == 1 ? "setting" : "settings")} {Some(needed.Select(x => x.Key.Name), 4)}.");
        foreach (var x in needed.Take(6)) { var l = x.Reads.First(r => stops.ContainsKey(r.Src)); items.Add(new Item("needs", $"{x.Key.Name}, in {Said(net, l.Src)}", l.File, l.Line)); }
        var rest = settings.Except(needed).ToList();
        if (rest.Count > 0)
            text.Add(readers.Count == 1 ? $"Its one setting is {rest[0].Key.Name}." : $"Of its {readers.Count} settings, {(needed.Count > 0 ? "the others" : "the ones")} read in the most places {(rest.Count == 1 ? "is" : "are")} {Some(rest.Select(x => x.Key.Name), 5)}.");
        foreach (var x in rest.Take(6)) items.Add(new Item("setting", $"{x.Key.Name}: read in {x.Reads.Select(l => l.Src).Distinct().Count()} places", x.Reads[0].File, x.Reads[0].Line));
        if (text.Count == 0) text.Add("The reader found no projects, routes or tables here.");
        return PrintBrief(db, folder, new Row("", "repository", name, null, null, null, ""), $"The repository {name}", text, items, json, output);
    }
}
