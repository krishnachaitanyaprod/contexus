using System.Text;

namespace Ctx;

// The pages about what surrounds the classes: the database, the settings, dependency injection, the user
// interface, and how the code is built and run. Each is written only when the repository has something for it.
public sealed partial class Specs
{
    static string Cells(params string?[] cells) => "| " + string.Join(" | ", cells.Select(Cell)) + " |";
    string Name(string id) => facts.Entities.TryGetValue(id, out var e) ? ShortName(e) : id;
    static string Join(IEnumerable<string> items, int max = 12)
    {
        var list = items.Distinct().ToList();
        return string.Join(", ", list.Take(max)) + (list.Count > max ? $", … ({list.Count} in all)" : "");
    }
    IEnumerable<Entity> Kind(string kind) => facts.Entities.Values.Where(e => e.Kind == kind).OrderBy(e => e.Name, StringComparer.Ordinal).ThenBy(e => e.Id, StringComparer.Ordinal);
    string Sites(IEnumerable<Edge> edges, string page, Func<Edge, string> other) => Join(Grouped(edges, other, page, lineOnly: false), 8);

    /// <summary>The pages this repository has something for: file name -> what it holds.</summary>
    public List<(string File, string Holds)> Extra { get; } = [];

    void WriteExtraPages()
    {
        foreach (var name in new[] { "data.md", "config.md", "wiring.md", "ui.md", "infra.md" }) File.Delete(Path.Combine(outDir, name));
        void Page(string file, string holds, string? text)
        {
            if (text == null) return;
            Save(file, text);
            Extra.Add((file, holds));
        }
        Page("data.md", "Database tables, the classes stored in them, who reads and writes each, migrations", DataPage());
        Page("config.md", "Settings: every key, the files that set it, the code that reads it. Secret values are masked", ConfigPage());
        Page("wiring.md", "Dependency injection: which class is handed out for which interface, and for how long it lives", WiringPage());
        Page("ui.md", "Razor, Blazor and Web Forms files: their routes, models and what they include", UiPage());
        Page("infra.md", "How the code is built and run: Dockerfiles, compose, Kubernetes, pipelines, cloud templates", InfraPage());
    }

    string? DataPage()
    {
        var tables = Kind("db_table").ToList();
        var procedures = Kind("db_procedure").ToList();
        var migrations = facts.Entities.Values.Where(e => e.Attrs.ContainsKey("migration")).OrderBy(e => e.Attrs["migration"] as string, StringComparer.Ordinal).ToList();
        if (tables.Count == 0 && procedures.Count == 0 && migrations.Count == 0) return null;
        const string page = "data.md";
        var sb = new StringBuilder();
        sb.AppendLine("# Data").AppendLine();
        sb.AppendLine("The database as the code describes it: tables from the Entity Framework model and its migrations, and from SQL written out in the code (Dapper, commands). Nothing here comes from a database: no connection is made and no rows are read. SQL text itself is not copied, only the tables it names.").AppendLine();
        if (tables.Count > 0)
        {
            sb.AppendLine($"## Tables ({tables.Count})").AppendLine();
            foreach (var t in tables)
            {
                sb.AppendLine($"### {t.Name}").AppendLine();
                if (Text(t, "schema") is { } schema) sb.AppendLine($"- Schema: {schema}");
                var maps = In(t.Id, "maps_to").OrderBy(e => e.Src, StringComparer.Ordinal).ToList();
                if (maps.Count > 0)
                    sb.AppendLine("- Class: " + string.Join("; ", maps.Select(e => Link(e.Src, page) + (e.Attrs.GetValueOrDefault("context") is string c ? $" (`{c}.{e.Attrs.GetValueOrDefault("property")}`, {At(e)})" : $" ({At(e)})"))));
                else sb.AppendLine(t.Provenance == "inferred" ? "- Class: used as a table, but no mapping was found for it" : "- Class: none found; the table is named in SQL or in a migration");
                if (List(t, "columns") is { Count: > 0 } columns) sb.AppendLine("- Columns: " + string.Join(", ", columns.Select(c => $"`{c}`")));
                var relations = maps.SelectMany(m => Out(m.Src, "relates_to")).OrderBy(e => e.Dst, StringComparer.Ordinal).ToList();
                if (relations.Count > 0)
                    sb.AppendLine("- Related to: " + string.Join("; ", relations.Select(e => $"{(e.Attrs.GetValueOrDefault("kind") as string == "many" ? "many" : "one")} {Link(e.Dst, page)} (`{e.Attrs.GetValueOrDefault("property")}`)").Distinct()));
                if (In(t.Id, "reads_table").Any()) sb.AppendLine("- Read by: " + Sites(In(t.Id, "reads_table"), page, e => e.Src));
                if (In(t.Id, "writes_table").Any()) sb.AppendLine("- Written by: " + Sites(In(t.Id, "writes_table"), page, e => e.Src));
                if (In(t.Id, "migrates").Any())
                    sb.AppendLine("- Migrations: " + Join(In(t.Id, "migrates").OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line).Select(e => $"{e.Attrs.GetValueOrDefault("change")} it at {At(e)}"), 10));
                sb.AppendLine();
            }
        }
        if (procedures.Count > 0)
        {
            sb.AppendLine($"## Stored procedures called ({procedures.Count})").AppendLine();
            foreach (var p in procedures) sb.AppendLine($"- `{p.Name}`: called by {Sites(In(p.Id, "calls_procedure"), page, e => e.Src)}");
            sb.AppendLine();
        }
        if (migrations.Count > 0)
        {
            sb.AppendLine($"## Migrations ({migrations.Count})").AppendLine();
            sb.AppendLine("In the order of their ids.").AppendLine();
            foreach (var m in migrations) sb.AppendLine($"- `{m.Attrs["migration"]}`: {Link(m.Id, page)} {Where(m)}");
        }
        return sb.ToString();
    }

    string? ConfigPage()
    {
        var keys = Kind("config_key").ToList();
        if (keys.Count == 0) return null;
        const string page = "config.md";
        var sb = new StringBuilder();
        sb.AppendLine("# Settings").AppendLine();
        sb.AppendLine("Every setting the repository names: where it is set (appsettings, web.config, environment files, launch settings, compose and Kubernetes files) and which code reads it. A value is shown when it is not a secret; passwords, keys, tokens and the secret part of a connection string are replaced by `[masked]`, and what a Kubernetes secret holds is never read.").AppendLine();
        var files = Kind("config_file").ToList();
        if (files.Count > 0)
        {
            sb.AppendLine("## Settings files").AppendLine();
            sb.AppendLine("| File | Kind | For | Keys |").AppendLine("|---|---|---|---|");
            foreach (var f in files)
                sb.AppendLine(Cells($"`{f.Name}`", Text(f, "format"), Text(f, "environment") ?? "every environment", Out(f.Id, "sets").Select(e => e.Dst).Distinct().Count().ToString()));
            sb.AppendLine();
        }
        var read = keys.Where(k => In(k.Id, "reads_config").Any() || In(k.Id, "binds_config").Any()).ToList();
        var unset = read.Where(k => !In(k.Id, "sets").Any() && !keys.Any(o => o.Name.StartsWith(k.Name + ":", StringComparison.OrdinalIgnoreCase) && In(o.Id, "sets").Any())).ToList();
        sb.AppendLine($"## Settings the code reads ({read.Count})").AppendLine();
        if (read.Count == 0) sb.AppendLine("None found: the code does not read a setting by a name written out in it.").AppendLine();
        foreach (var k in read)
        {
            sb.AppendLine($"- `{k.Name}`");
            if (In(k.Id, "reads_config").Any()) sb.AppendLine("  - read by: " + Sites(In(k.Id, "reads_config"), page, e => e.Src));
            if (In(k.Id, "binds_config").Any()) sb.AppendLine("  - fills the class: " + Sites(In(k.Id, "binds_config"), page, e => e.Src));
            var sets = In(k.Id, "sets").OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line).ToList();
            if (sets.Count > 0) sb.AppendLine("  - set in: " + Join(sets.Select(SetText), 8));
        }
        if (unset.Count > 0)
        {
            sb.AppendLine().AppendLine($"## Read by the code but set in no file here ({unset.Count})").AppendLine();
            sb.AppendLine("These come from somewhere this repository does not show: the machine's environment, a secret store, a deployment system.").AppendLine();
            foreach (var k in unset) sb.AppendLine($"- `{k.Name}`");
        }
        var others = keys.Except(read).Where(k => In(k.Id, "sets").Any()).ToList();
        if (others.Count > 0)
        {
            sb.AppendLine().AppendLine($"## Other settings in the files ({others.Count})").AppendLine();
            sb.AppendLine("Set in a file; no code here reads them by this exact name (a library may, or a class filled from the section above them).").AppendLine();
            foreach (var k in others.Take(600))
                sb.AppendLine($"- `{k.Name}`: {Join(In(k.Id, "sets").OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line).Select(SetText), 6)}");
            if (others.Count > 600) sb.AppendLine($"- … and {others.Count - 600} more, all in `store.db`");
        }
        return sb.ToString();
    }

    string SetText(Edge e)
    {
        var value = e.Attrs.GetValueOrDefault("value") as string;
        var from = e.Attrs.GetValueOrDefault("from") as string;
        var what = from != null ? $" (from {from})" : value == null ? "" : value.Length == 0 ? " = (empty)" : $" = `{value.Replace("`", "'")}`";
        return $"{At(e)}{what}";
    }

    string? WiringPage()
    {
        var edges = facts.Edges.Values.Where(e => e.Rel == "registered_as").ToList();
        if (edges.Count == 0) return null;
        const string page = "wiring.md";
        var sb = new StringBuilder();
        sb.AppendLine("# Wiring").AppendLine();
        sb.AppendLine("Dependency injection as the code registers it: when a class asks for the type on the left, it is handed the class on the right. Registrations made by a library call (`AddControllers`, `AddMediatR`) or by scanning an assembly are not listed; scanning is noted in [gaps](gaps.md).").AppendLine();
        sb.AppendLine("| Asked for | Handed out | Lives | Registered at | In |").AppendLine("|---|---|---|---|---|");
        foreach (var e in edges.OrderBy(e => Name(e.Dst), StringComparer.Ordinal).ThenBy(e => Name(e.Src), StringComparer.Ordinal).ThenBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line))
            sb.AppendLine($"| {Link(e.Dst, page)} | {(e.Src == e.Dst ? "itself" : Link(e.Src, page))}{(e.Attrs.GetValueOrDefault("how") is string how ? $" ({Cell(how)})" : "")} | {e.Attrs.GetValueOrDefault("lifetime")} | {At(e)} | `{Cell(e.Attrs.GetValueOrDefault("in") as string)}` |");
        var several = edges.Where(e => e.Src != e.Dst).GroupBy(e => e.Dst).Where(g => g.Select(e => e.Src).Distinct().Count() > 1).OrderBy(g => Name(g.Key), StringComparer.Ordinal).ToList();
        if (several.Count > 0)
        {
            sb.AppendLine().AppendLine("## Asked-for types with more than one class registered").AppendLine();
            sb.AppendLine("Which one is used depends on the order and the conditions of the registrations: read the code at the places named above.").AppendLine();
            foreach (var g in several) sb.AppendLine($"- {Link(g.Key, page)}: {string.Join(", ", g.Select(e => Link(e.Src, page)).Distinct())}");
        }
        return sb.ToString();
    }

    string? UiPage()
    {
        var views = Kind("view").ToList();
        if (views.Count == 0) return null;
        const string page = "ui.md";
        var sb = new StringBuilder();
        sb.AppendLine("# User interface files").AppendLine();
        sb.AppendLine("Razor pages and views, Blazor components and Web Forms files, with what ties each to the code: its route, its model, the services it asks for, the files it includes, the actions it links to, the action that shows it. C# written inside these files (a Blazor `@code` block, Razor expressions) is read too: what it calls in this repository is listed as `calls`. The exception is a `.cshtml` file of an old ASP.NET MVC 5 project, which is read for its model and links only.").AppendLine();
        var servedIn = facts.Edges.Values.Where(e => e.Rel == "serves_http" && e.File != null).ToLookup(e => e.File!, StringComparer.Ordinal);
        foreach (var g in views.GroupBy(v => Text(v, "type") ?? "view").OrderBy(g => g.Key, StringComparer.Ordinal))
        {
            sb.AppendLine($"## {g.Key} ({g.Count()})").AppendLine();
            foreach (var v in g)
            {
                var parts = new List<string>();
                var routes = servedIn[v.Name].Select(e => e.Attrs.GetValueOrDefault("text") as string).Where(t => t != null).Distinct().Order(StringComparer.Ordinal).ToList();
                if (routes.Count > 0) parts.Add("route " + string.Join(", ", routes.Select(r => $"`{r}`")));
                void Add(string label, string rel, bool incoming = false, bool own = false)
                {
                    var ids = (incoming ? In(v.Id, rel).Select(e => e.Src) : Out(v.Id, rel).Select(e => e.Dst)).Distinct()
                        .Where(id => !own || facts.Entities[id].Kind != "external").ToList();
                    if (ids.Count > 0) parts.Add($"{label} {Join(ids.Select(id => Link(id, page)).Order(StringComparer.Ordinal), 8)}");
                }
                Add("model", "uses_model");
                if (Text(v, "model") is { } unresolved) parts.Add($"model `{unresolved}`");
                Add("code in", "code_behind");
                Add("inherits", "inherits");
                Add("asks for", "injects");
                Add("includes", "includes");
                Add("links to", "links_to");
                Add("calls", "calls", own: true);
                Add("calls over HTTP", "calls_http");
                Add("shown by", "renders", incoming: true);
                Add("included by", "includes", incoming: true);
                sb.AppendLine($"- `{v.Name}`{(parts.Count > 0 ? ": " + string.Join("; ", parts) : "")}");
            }
            sb.AppendLine();
        }
        return sb.ToString();
    }

    string? InfraPage()
    {
        var kinds = new[] { "dockerfile", "compose_service", "k8s_resource", "pipeline", "cloud_resource", "cloud_template", "app_part" };
        if (!facts.Entities.Values.Any(e => kinds.Contains(e.Kind))) return null;
        const string page = "infra.md";
        var sb = new StringBuilder();
        sb.AppendLine("# Build and run").AppendLine();
        sb.AppendLine("How the code is packaged, started and deployed, read from the files in the repository. Images, ports and names are kept; the values of settings are on the [settings page](config.md), with secrets masked.").AppendLine();
        string Attr(Entity e, string key) => e.Attrs.GetValueOrDefault(key) switch { string s => s, List<string> l => string.Join(", ", l), _ => "" };
        string Targets(Entity e, string rel) => string.Join(", ", Out(e.Id, rel).Select(x => Link(x.Dst, page)).Distinct());
        string Settings(Entity e) => Join(Out(e.Id, "sets").Select(x => $"`{Name(x.Dst)}`").Order(StringComparer.Ordinal), 15);

        if (Kind("app_part").ToList() is { Count: > 0 } parts)
        {
            sb.AppendLine("## Parts of the application, as its app host declares them").AppendLine();
            sb.AppendLine("| Name | Kind | Project | Is given (WithReference) | Only waits for (WaitFor) | Declared at |").AppendLine("|---|---|---|---|---|---|");
            foreach (var p in parts)
                sb.AppendLine(Cells($"`{p.Name}`", Attr(p, "type"), Targets(p, "runs"), Targets(p, "uses_resource"),
                                    string.Join(", ", Out(p.Id, "waits_for").Where(x => !Out(p.Id, "uses_resource").Any(u => u.Dst == x.Dst)).Select(x => Link(x.Dst, page)).Distinct()), Where(p)));
            sb.AppendLine();
        }
        if (Kind("dockerfile").ToList() is { Count: > 0 } dockerfiles)
        {
            sb.AppendLine("## Dockerfiles").AppendLine();
            sb.AppendLine("| File | Runs project | Base images | Ports | Starts with |").AppendLine("|---|---|---|---|---|");
            foreach (var d in dockerfiles) sb.AppendLine(Cells($"`{d.Name}`", Targets(d, "packages"), Attr(d, "base_images"), Attr(d, "exposes"), Attr(d, "starts")));
            sb.AppendLine();
        }
        if (Kind("compose_service").ToList() is { Count: > 0 } services)
        {
            sb.AppendLine("## Compose services").AppendLine();
            sb.AppendLine("| Service | File | Image or build | Ports | Depends on | Settings given |").AppendLine("|---|---|---|---|---|---|");
            foreach (var s in services)
                sb.AppendLine(Cells($"`{s.Name}`", s.File == null ? "" : $"`{s.File}`", string.Join("; ", new[] { Attr(s, "image") is { Length: > 0 } image ? "image " + image : "", Out(s.Id, "builds").Any() ? "built from " + Targets(s, "builds") : Attr(s, "build"),
                                                              Attr(s, "build_context") is { Length: > 0 } context ? "context " + context : "" }.Where(x => x.Length > 0)),
                                    Attr(s, "ports"), Targets(s, "depends_on"), Settings(s)));
            sb.AppendLine();
        }
        if (Kind("k8s_resource").ToList() is { Count: > 0 } k8s)
        {
            sb.AppendLine("## Kubernetes").AppendLine();
            sb.AppendLine("| Resource | File | Images | Ports | Settings given |").AppendLine("|---|---|---|---|---|");
            foreach (var r in k8s) sb.AppendLine(Cells($"`{r.Name}`", Where(r), Attr(r, "images"), Attr(r, "ports"), Settings(r)));
            sb.AppendLine();
        }
        if (Kind("pipeline").ToList() is { Count: > 0 } pipelines)
        {
            sb.AppendLine("## Pipelines").AppendLine();
            foreach (var p in pipelines)
            {
                sb.AppendLine($"### {p.Name}").AppendLine();
                sb.AppendLine($"- File: `{p.File}` ({Attr(p, "type")})");
                if (Attr(p, "triggers") is { Length: > 0 } t) sb.AppendLine($"- Started by: {t}");
                if (Attr(p, "jobs") is { Length: > 0 } j) sb.AppendLine($"- Jobs: {j}");
                if (Attr(p, "runs_on") is { Length: > 0 } on) sb.AppendLine($"- Runs on: {on}");
                if (List(p, "uses") is { Count: > 0 } uses) sb.AppendLine("- Uses: " + Join(uses.Select(u => $"`{u}`"), 20));
                if (List(p, "dotnet_commands") is { Count: > 0 } commands) sb.AppendLine("- .NET commands: " + string.Join("; ", commands.Select(c => $"`{c.Replace("`", "'")}`")));
                sb.AppendLine();
            }
        }
        var cloud = Kind("cloud_resource").ToList();
        if (cloud.Count > 0)
        {
            sb.AppendLine("## Cloud resources (Bicep, Terraform)").AppendLine();
            sb.AppendLine("| Name | Type | Declared at |").AppendLine("|---|---|---|");
            foreach (var c in cloud.OrderBy(c => c.File, StringComparer.Ordinal).ThenBy(c => c.LineStart)) sb.AppendLine(Cells($"`{c.Name}`", Attr(c, "type"), Where(c)));
            foreach (var t in Kind("cloud_template")) sb.AppendLine().AppendLine($"Parameters of `{t.Name}`: {Join(List(t, "parameters").Select(p => $"`{p}`"), 40)}");
        }
        return sb.ToString();
    }
}
