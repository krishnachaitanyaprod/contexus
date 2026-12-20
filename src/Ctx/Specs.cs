using System.Text;
using System.Text.RegularExpressions;

namespace Ctx;

/// <summary>
/// The context as plain Markdown, for anything that can read a file: an agent without our tools, an editor,
/// a person reviewing a pull request. Generated from the facts and never edited by hand.
///   .ctx/README.md                         what is here, how complete it is, how to use it
///   .ctx/gaps.md                           everything the reader could not resolve
///   .ctx/specs/projects/&lt;Project&gt;.md       references, packages, the types it declares
///   .ctx/specs/types/&lt;Project&gt;/&lt;Type&gt;.md   one type: members, what each calls, who calls it (only with --pages full:
///                                          the same is printed by `contexus show`, and a large repository has thousands)
/// Nothing in these files changes unless the code does (no dates, no commit ids), so they diff cleanly.
/// </summary>
public sealed partial class Specs(Facts facts, string outDir, string version, bool typePages = false)
{
    readonly Dictionary<string, string> _what = Search.Rows(facts).Where(r => r.Line.Length > 0).ToDictionary(r => r.Id, r => r.Line, StringComparer.Ordinal);

    static readonly HashSet<string> TypeKinds = new(StringComparer.Ordinal) { "class", "record", "struct", "interface", "enum", "delegate", "module" };

    readonly ILookup<string, Edge> _out = facts.Edges.Values.ToLookup(e => e.Src, StringComparer.Ordinal);
    readonly ILookup<string, Edge> _in = facts.Edges.Values.ToLookup(e => e.Dst, StringComparer.Ordinal);
    readonly Dictionary<string, string> _pages = new(StringComparer.Ordinal); // type id -> page path relative to .ctx
    readonly HashSet<string> _used = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, string> _projectPages = new(StringComparer.Ordinal); // project id -> page path relative to .ctx

    public int Write()
    {
        var specs = Path.Combine(outDir, "specs");
        if (Directory.Exists(specs)) Directory.Delete(specs, recursive: true);

        var projects = facts.Entities.Values.Where(e => e.Kind == "project").OrderBy(e => e.Name, StringComparer.Ordinal).ToList();
        // Pages are assigned first, so every page can link to every other.
        var topTypes = new List<(Entity Project, Entity Type)>();
        var projectPages = _projectPages;
        foreach (var p in projects)
        {
            var folder = Slug("projects/", p.Name);
            projectPages[p.Id] = $"specs/projects/{folder}.md";
            foreach (var t in Out(p.Id, "declares").Select(e => facts.Entities[e.Dst]).OrderBy(t => t.Name, StringComparer.Ordinal))
            {
                if (!typePages) continue;
                _pages[t.Id] = $"specs/types/{folder}/{Slug($"types/{folder}/", t.Name)}.md";
                topTypes.Add((p, t));
            }
        }

        foreach (var p in projects) Save(projectPages[p.Id], ProjectPage(p, projectPages));
        foreach (var (p, t) in topTypes) Save(_pages[t.Id], TypePage(t, _pages[t.Id]));
        Save("gaps.md", GapsPage());
        WriteExtraPages();
        Save("README.md", Readme(projects, projectPages));
        File.WriteAllText(Path.Combine(outDir, ".gitignore"),
            "# The database is rebuilt from the code by `contexus index`. The Markdown next to it is yours to commit or ignore.\nstore.db\nstore.db-*\nstore.db.tmp*\n# Kept on this machine: earlier commits read by `contexus diff`, other services read by `contexus link`.\ncache/\n" + IgnoreNeighbours);
        return projects.Count + topTypes.Count + 2 + Extra.Count;
    }

    public const string IgnoreNeighbours = "# Written by `contexus link` from the other services' context: it changes when they do, not when this code does.\nneighbours.md\nlinks.json\n";

    // ---------------------------------------------------------------- helpers

    IEnumerable<Edge> Out(string id, string rel) => _out[id].Where(e => e.Rel == rel);
    IEnumerable<Edge> In(string id, string rel) => _in[id].Where(e => e.Rel == rel);

    void Save(string relative, string text)
    {
        var path = Path.Combine(outDir, relative);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        // The facts are already clean (Redact.Apply); this is the second lock on the same door.
        File.WriteAllText(path, Redact.Text(text, Path.GetDirectoryName(Path.GetFullPath(outDir))).ReplaceLineEndings("\n"));
    }

    [GeneratedRegex(@"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase)]
    private static partial Regex Reserved();

    [GeneratedRegex("[^A-Za-z0-9_.-]+")]
    private static partial Regex Unsafe();

    /// <summary>A file name made only of letters, digits, _ . and -, so a name from the code can never point
    /// outside specs/; two names that clean up the same get a short hash to stay apart.</summary>
    string Slug(string scope, string name)
    {
        var slug = Unsafe().Replace(name, "_").Trim('_', '.');
        if (slug.Length > 120) slug = slug[..120];
        if (slug.Length == 0) slug = "unnamed";
        // Names Windows keeps for devices (CON, NUL, COM1...) cannot be file names there.
        if (Reserved().IsMatch(slug)) slug = "_" + slug;
        // Compared without case: Windows and macOS would write Order and order to the same file.
        if (!_used.Add((scope + slug).ToLowerInvariant())) { slug = $"{slug}_{Facts.Sha(name)[..6]}"; _used.Add((scope + slug).ToLowerInvariant()); }
        return slug;
    }

    static string Where(Entity e) => e.File == null ? "" : e.LineEnd > e.LineStart ? $"`{e.File}:{e.LineStart}-{e.LineEnd}`" : $"`{e.File}:{e.LineStart}`";
    static string At(Edge e) => e.File == null ? "" : $"`{e.File}:{e.Line}`";
    static string Cell(string? s) => (s ?? "").Replace("|", "\\|").Replace("\n", " ");
    static string? Text(Entity e, string key) => e.Attrs.GetValueOrDefault(key) as string;
    static List<string> List(Entity e, string key) => e.Attrs.GetValueOrDefault(key) as List<string> ?? [];

    /// <summary>The page a type or member lives on: its own, or its outermost containing type's.</summary>
    string? PageOf(string id)
    {
        for (var cur = id; ; )
        {
            if (_pages.TryGetValue(cur, out var page)) return page;
            var parent = In(cur, "has_member").FirstOrDefault();
            if (parent == null) return null;
            cur = parent.Src;
        }
    }

    /// <summary>The name without its namespace: the link or the file next to it says which one is meant.
    /// Things from packages keep their full name, because there is no page to look them up on.</summary>
    string ShortName(Entity e)
    {
        if (e.Kind == "external") return e.Name;
        if (In(e.Id, "has_member").FirstOrDefault() is { } parent && facts.Entities.TryGetValue(parent.Src, out var owner)
            && e.Name.StartsWith(owner.Name + ".", StringComparison.Ordinal))
            return ShortName(owner) + e.Name[owner.Name.Length..];
        return Text(e, "namespace") is { Length: > 0 } ns && e.Name.StartsWith(ns + ".", StringComparison.Ordinal) ? e.Name[(ns.Length + 1)..] : e.Name;
    }

    /// <summary>A name, linked to its page when it has one.</summary>
    string Link(string id, string fromPage)
    {
        if (!facts.Entities.TryGetValue(id, out var e)) return $"`{id}`";
        var page = _projectPages.GetValueOrDefault(id) ?? PageOf(id);
        if (page == null || page == fromPage) return $"`{ShortName(e)}`";
        // A page at the top of .ctx/ (data.md) links with the path as it is.
        var rel = Path.GetDirectoryName(fromPage) is { Length: > 0 } dir ? Path.GetRelativePath(dir, page).Replace('\\', '/') : page;
        return $"[`{ShortName(e)}`]({rel})";
    }

    // ---------------------------------------------------------------- pages

    string ProjectPage(Entity p, Dictionary<string, string> projectPages)
    {
        var page = projectPages[p.Id];
        var sb = new StringBuilder();
        sb.AppendLine($"# Project {p.Name}").AppendLine();
        sb.AppendLine($"- File: `{p.File}`");
        sb.AppendLine($"- Language: {Text(p, "language")}");
        if (List(p, "target_frameworks") is { Count: > 0 } tfms) sb.AppendLine($"- Target frameworks: {string.Join(", ", tfms)}");
        if (Text(p, "sdk") is { } sdk) sb.AppendLine($"- SDK: {sdk}");
        if (Text(p, "output_type") is { } ot) sb.AppendLine($"- Output: {ot}");
        if (Text(p, "assembly") is { } asm) sb.AppendLine($"- Assembly: {asm}");
        sb.AppendLine(Text(p, "load") switch
        {
            "msbuild" => "- Read: fully, the way the build sees it",
            "not read" => "- Read: **not read** (see [gaps](../../gaps.md))",
            "loose" => "- Read: **source files that belong to no project**, read together without any packages, so names from other libraries are unresolved (see [gaps](../../gaps.md))",
            _ => "- Read: **from the project file and source files**. The build could not load this project on the machine that wrote this page, so it was read without it; what was and was not resolved is in [gaps](../../gaps.md)",
        });
        if (p.Attrs.GetValueOrDefault("compile_errors") is int errors) sb.AppendLine($"- Compile errors while reading: {errors}");

        Section(sb, "References these projects", Out(p.Id, "references_project").OrderBy(e => facts.Entities[e.Dst].Name, StringComparer.Ordinal)
            .Select(e => $"- [{facts.Entities[e.Dst].Name}]({Path.GetFileName(projectPages[e.Dst])}) {At(e)}"));
        Section(sb, "Referenced by", In(p.Id, "references_project").OrderBy(e => facts.Entities[e.Src].Name, StringComparer.Ordinal)
            .Select(e => $"- [{facts.Entities[e.Src].Name}]({Path.GetFileName(projectPages[e.Src])}) {At(e)}"));
        Section(sb, "In solutions", In(p.Id, "contains_project").OrderBy(e => e.Src, StringComparer.Ordinal).Select(e => $"- `{facts.Entities[e.Src].File}`"));
        Section(sb, "Packages", Out(p.Id, "references_package").OrderBy(e => facts.Entities[e.Dst].Name, StringComparer.OrdinalIgnoreCase)
            .Select(e => $"- {facts.Entities[e.Dst].Name} {e.Attrs.GetValueOrDefault("version") ?? "(version not stated)"} {At(e)}"));
        if (List(p, "assembly_references") is { Count: > 0 } refs) Section(sb, "Assembly references", refs.Select(r => $"- {r}"));

        var types = Out(p.Id, "declares").Select(e => facts.Entities[e.Dst]).OrderBy(t => t.Name, StringComparer.Ordinal).ToList();
        if (types.Count > 0)
        {
            sb.AppendLine().AppendLine($"## Types ({types.Count})").AppendLine();
            sb.AppendLine("| Type | Kind | Where | What it is |").AppendLine("|---|---|---|---|");
            foreach (var t in types) sb.AppendLine($"| {Link(t.Id, page)} | {t.Kind} | {Where(t)} | {Cell(_what.GetValueOrDefault(t.Id))} |");
        }
        return sb.ToString();
    }

    static void Section(StringBuilder sb, string title, IEnumerable<string> lines)
    {
        var list = lines.ToList();
        if (list.Count == 0) return;
        sb.AppendLine().AppendLine($"## {title}").AppendLine();
        foreach (var l in list) sb.AppendLine(l);
    }

    string TypePage(Entity t, string page)
    {
        var sb = new StringBuilder();
        TypeBody(sb, t, page, "#");
        return sb.ToString();
    }

    void TypeBody(StringBuilder sb, Entity t, string page, string h)
    {
        sb.AppendLine($"{h} {t.Kind} {t.Name}").AppendLine();
        sb.AppendLine($"- Where: {Where(t)}");
        if (List(t, "declared_in") is { Count: > 1 } files) sb.AppendLine($"- Declared across: {string.Join(", ", files.Select(f => $"`{f}`"))}");
        if (Text(t, "project") is { } project) sb.AppendLine($"- Project: {project}");
        var mods = new[] { Text(t, "accessibility") }.Concat(List(t, "modifiers")).Where(m => !string.IsNullOrEmpty(m));
        sb.AppendLine($"- Declared: {string.Join(" ", mods)}");
        if (Out(t.Id, "inherits").FirstOrDefault() is { } b) sb.AppendLine($"- Inherits: {Link(b.Dst, page)}");
        var ifaces = Out(t.Id, "implements").OrderBy(e => facts.Entities[e.Dst].Name, StringComparer.Ordinal).ToList();
        if (ifaces.Count > 0) sb.AppendLine($"- Implements: {string.Join(", ", ifaces.Select(e => Link(e.Dst, page)))}");
        if (List(t, "attributes") is { Count: > 0 } attrs) sb.AppendLine($"- Attributes: {string.Join(", ", attrs.Select(a => $"`[{a}]`"))}");
        if (Text(t, "signature") is { } sig) sb.AppendLine($"- Signature: `{sig}`");
        if (Text(t, "summary") is { } summary) sb.AppendLine().AppendLine($"> {summary}");

        foreach (var r in Out(t.Id, "registered_as").OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line))
            sb.AppendLine($"- Registered for dependency injection: {(r.Dst == t.Id ? "as itself" : "as " + Link(r.Dst, page))}, {r.Attrs.GetValueOrDefault("lifetime")} ({At(r)})");
        foreach (var r in In(t.Id, "registered_as").Where(e => e.Src != t.Id).OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line))
            sb.AppendLine($"- Handed out when asked for: {Link(r.Src, page)}, {r.Attrs.GetValueOrDefault("lifetime")} ({At(r)})");
        foreach (var m in Out(t.Id, "maps_to").OrderBy(e => e.Dst, StringComparer.Ordinal))
            sb.AppendLine($"- Stored in table: `{facts.Entities[m.Dst].Name}` ({At(m)}; see [data](../../../data.md))");
        foreach (var bound in Out(t.Id, "binds_config").OrderBy(e => e.Dst, StringComparer.Ordinal))
            sb.AppendLine($"- Filled from the settings under: `{facts.Entities[bound.Dst].Name}` ({At(bound)})");
        if (Text(t, "migration") is { } migration) sb.AppendLine($"- Migration: `{migration}`");
        Refs(sb, "Shown by the views", In(t.Id, "uses_model").Concat(In(t.Id, "code_behind")), page);
        Refs(sb, "Asked for by the views", In(t.Id, "injects"), page);
        Refs(sb, "Inherited by", In(t.Id, "inherits"), page);
        Refs(sb, "Implemented by", In(t.Id, "implements"), page);
        Refs(sb, "Created at", In(t.Id, "creates"), page);
        Refs(sb, "Used as a type by", In(t.Id, "uses_type"), page);

        var members = Out(t.Id, "has_member").Select(e => facts.Entities[e.Dst]).OrderBy(m => m.LineStart).ThenBy(m => m.Name, StringComparer.Ordinal).ToList();
        var own = members.Where(m => !TypeKinds.Contains(m.Kind)).ToList();
        if (own.Count > 0)
        {
            sb.AppendLine().AppendLine($"{h}# Members").AppendLine();
            foreach (var m in own) Member(sb, m, page);
        }
        foreach (var nested in members.Where(m => TypeKinds.Contains(m.Kind)))
        {
            sb.AppendLine();
            TypeBody(sb, nested, page, h + "#");
        }
    }

    void Member(StringBuilder sb, Entity m, string page)
    {
        var text = m.Kind == "enum_member" ? $"{m.Name.Split('.')[^1]} = {Text(m, "value")}" : Text(m, "signature") ?? m.Name;
        var mods = new[] { m.Kind, m.Kind == "enum_member" ? null : Text(m, "accessibility") }.Concat(List(m, "modifiers")).Where(x => !string.IsNullOrEmpty(x));
        sb.AppendLine($"- `{text}` ({string.Join(", ", mods)}) {Where(m)}");
        if (Text(m, "summary") is { } summary) sb.AppendLine($"  - {summary}");
        if (List(m, "attributes") is { Count: > 0 } attrs) sb.AppendLine($"  - attributes: {string.Join(", ", attrs.Select(a => $"`[{a}]`"))}");
        Sub(sb, "implements", Out(m.Id, "implements").Select(e => Link(e.Dst, page)));
        Sub(sb, "overrides", Out(m.Id, "overrides").Select(e => Link(e.Dst, page)));
        Sub(sb, "implemented by", In(m.Id, "implements").Select(e => Link(e.Src, page)));
        Sub(sb, "overridden by", In(m.Id, "overrides").Select(e => Link(e.Src, page)));
        Sub(sb, "serves", Grouped(Out(m.Id, "serves_http").Concat(Out(m.Id, "serves_grpc")).Concat(Out(m.Id, "serves_wcf")), e => e.Dst, page, lineOnly: true));
        Sub(sb, "consumes", Grouped(Out(m.Id, "consumes"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "calls over the network", Grouped(Out(m.Id, "calls_http").Concat(Out(m.Id, "calls_grpc")).Concat(Out(m.Id, "calls_wcf")), e => e.Dst, page, lineOnly: true));
        Sub(sb, "publishes", Grouped(Out(m.Id, "publishes"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "reads tables", Grouped(Out(m.Id, "reads_table"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "writes tables", Grouped(Out(m.Id, "writes_table").Concat(Out(m.Id, "migrates")), e => e.Dst, page, lineOnly: true));
        Sub(sb, "calls stored procedures", Grouped(Out(m.Id, "calls_procedure"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "reads settings", Grouped(Out(m.Id, "reads_config"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "shows the view", Grouped(Out(m.Id, "renders"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "linked from the views", Grouped(In(m.Id, "links_to"), e => e.Src, page, lineOnly: false));
        Sub(sb, "when called, runs (by the registrations)", Out(m.Id, "resolves_to").OrderBy(e => e.Dst, StringComparer.Ordinal).Select(e => $"{Link(e.Dst, page)}: {e.Attrs.GetValueOrDefault("via")}"));
        Sub(sb, "calls", Grouped(Out(m.Id, "calls").Concat(Out(m.Id, "references")), e => e.Dst, page, lineOnly: true));
        Sub(sb, "creates", Grouped(Out(m.Id, "creates"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "reads or writes", Grouped(Out(m.Id, "uses"), e => e.Dst, page, lineOnly: true));
        Sub(sb, "called by", Grouped(In(m.Id, "calls").Concat(In(m.Id, "references")), e => e.Src, page, lineOnly: false));
        Sub(sb, "read or written by", Grouped(In(m.Id, "uses"), e => e.Src, page, lineOnly: false));
        // Code that holds the interface calls the interface's member, not this one: those callers reach here too.
        foreach (var via in Out(m.Id, "implements").Concat(Out(m.Id, "overrides")).OrderBy(e => e.Dst, StringComparer.Ordinal))
            Sub(sb, $"called through {Link(via.Dst, page)} by", Grouped(In(via.Dst, "calls").Concat(In(via.Dst, "references")), e => e.Src, page, lineOnly: false));
    }

    static void Sub(StringBuilder sb, string label, IEnumerable<string> items)
    {
        var list = items.ToList();
        if (list.Count > 0) sb.AppendLine($"  - {label}: {string.Join("; ", list)}");
    }

    /// <summary>One entry per other entity, with every line where the fact holds.</summary>
    IEnumerable<string> Grouped(IEnumerable<Edge> edges, Func<Edge, string> other, string page, bool lineOnly) =>
        edges.GroupBy(other, StringComparer.Ordinal)
            .OrderBy(g => facts.Entities.TryGetValue(g.Key, out var e) ? ShortName(e) : g.Key, StringComparer.Ordinal).ThenBy(g => g.Key, StringComparer.Ordinal)
            .Select(g =>
            {
                var sites = g.OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line).ToList();
                var where = lineOnly
                    ? "line " + string.Join(", ", sites.Select(e => e.Line).Distinct())
                    : string.Join(", ", sites.GroupBy(e => e.File).Select(f => $"`{f.Key}:{string.Join(",", f.Select(e => e.Line).Distinct())}`"));
                return $"{Link(g.Key, page)} ({where})";
            });

    void Refs(StringBuilder sb, string label, IEnumerable<Edge> edges, string page)
    {
        var list = Grouped(edges, e => e.Src, page, lineOnly: false).ToList();
        if (list.Count > 0) sb.AppendLine($"- {label}: {string.Join("; ", list)}");
    }

    string GapsPage()
    {
        var sb = new StringBuilder();
        sb.AppendLine("# Gaps").AppendLine();
        sb.AppendLine("What the reader saw but could not resolve. Where a gap is listed, an answer built from this context may be incomplete, so check the code at that place.").AppendLine();
        if (facts.Gaps.Count == 0) { sb.AppendLine("None."); return sb.ToString(); }
        foreach (var g in facts.Gaps.Values.GroupBy(g => g.Reason).OrderBy(g => g.Key, StringComparer.Ordinal))
        {
            sb.AppendLine($"## {g.Key} ({g.Count()})").AppendLine();
            foreach (var x in g.OrderBy(x => x.File, StringComparer.Ordinal).ThenBy(x => x.Line))
            {
                var detail = x.Attrs.GetValueOrDefault("detail") as string;
                sb.AppendLine($"- `{x.File}:{x.Line}`{(detail != null ? $": {detail}" : "")}");
            }
            sb.AppendLine();
        }
        return sb.ToString();
    }

    string Readme(List<Entity> projects, Dictionary<string, string> projectPages)
    {
        var sb = new StringBuilder();
        sb.AppendLine("# Code context").AppendLine();
        sb.AppendLine("Facts about this repository, read from the code by the .NET compiler (Roslyn) and written here so that people and AI coding tools can look things up instead of re-reading the code. Every fact names the file and line it comes from.").AppendLine();
        sb.AppendLine($"Generated by `contexus index` (version {version}). Do not edit by hand: run the command again after the code changes.").AppendLine();

        sb.AppendLine("## What is here").AppendLine();
        sb.AppendLine("| Path | What it holds |").AppendLine("|---|---|");
        sb.AppendLine("| `specs/projects/` | One page per project: target framework, project and package references, its types |");
        if (typePages) sb.AppendLine("| `specs/types/<project>/` | One page per type: members with signatures, what each calls, who calls it |");
        sb.AppendLine("| `boundary.md`, `boundary.json` | What the repository offers to other services and what it calls outside itself: HTTP routes, messages, queues, gRPC |");
        sb.AppendLine("| `connections.md` | Which project of this repository calls which over the network, and which calls nothing here answers |");
        foreach (var (file, holds) in Extra) sb.AppendLine($"| `{file}` | {holds} |");
        if (File.Exists(Path.Combine(outDir, "neighbours.md")))
            sb.AppendLine("| `neighbours.md` | How this repository connects to the other services of the system, and what they offer. Not in git by default |");
        sb.AppendLine("| `gaps.md` | What could not be resolved, so you know where the context may be incomplete |");
        sb.AppendLine("| `store.db` | The same facts as a SQLite database (tables `entities`, `edges`, `gaps`), for exact queries. Not in git by default |");

        sb.AppendLine().AppendLine("## How to use it").AppendLine();
        sb.AppendLine("The pages are the map; the detail is asked for, one question at a time, so nothing has to be read that was not asked:").AppendLine();
        sb.AppendLine("| To learn | Run |").AppendLine("|---|---|");
        sb.AppendLine("| where something is, from what it does (\"place order\", \"send invoice email\") | `contexus find <words>` |");
        sb.AppendLine("| what happens when a route, a method or a message runs: tables, messages, calls to other services, and what picks those up | `contexus flow <route or name>` |");
        sb.AppendLine("| who calls a method, and from which routes or messages it is reached | `contexus callers <name> [--up]` |");
        sb.AppendLine("| everything known about one thing, or one part of it | `contexus show <name> [--only \"called by\"]` |");
        sb.AppendLine("| anything else | `contexus sql \"<select ...>\"` on `store.db` |");
        sb.AppendLine();
        sb.AppendLine("Every command takes `--json`. If `store.db` is not there (it is not kept in git), run `contexus index` once.").AppendLine();
        sb.AppendLine(typePages ? "- To read about one type without a command, open its page under `specs/types/`."
            : "- A page per type is not written by default: `contexus show <type>` prints the same. `contexus index --pages full` writes them.");
        sb.AppendLine("- To see how projects depend on each other and what each holds, open the pages under `specs/projects/`.");
        sb.AppendLine("- Before changing a route, a message or a queue name, open `boundary.md` to see what is offered to other services, and `neighbours.md` (written by `contexus link`) to see which service depends on it.");
        sb.AppendLine("- Calls this repository makes that nothing in it answers are listed in `connections.md`. To follow them into the services that answer them, ask the user where each service is (a git address, or a folder on this machine) and run `contexus link <address or folder>`; for one outside the system (a payment provider), `contexus link --external <host>`. `contexus link --open --json` lists what is still open, with suggestions found on this machine.");
        if (Extra.Any(x => x.File == "data.md")) sb.AppendLine("- Before changing a class that is stored in the database, open `data.md`: its table, its columns, and every method that reads or writes it.");
        if (Extra.Any(x => x.File == "wiring.md")) sb.AppendLine("- To know which class is behind an interface when the program runs, open `wiring.md`.");
        if (Extra.Any(x => x.File == "config.md")) sb.AppendLine("- Before renaming or removing a setting, open `config.md`: the files that set it and the code that reads it.");
        sb.AppendLine("- Before relying on an answer, check `gaps.md` for the files involved.");

        sb.AppendLine().AppendLine("## Coverage").AppendLine();
        sb.AppendLine("Read from the code: projects, types, members and who calls what; HTTP routes, messages, queues, gRPC and WCF; dependency injection; the Entity Framework model and migrations, tables changed through repositories, LinqToDB and Dapper, SQL written out in the code and `.sql` scripts; settings files and the code that reads them; Razor, Blazor and Web Forms files; Docker, compose, Kubernetes, pipeline, Bicep and Terraform files. Nothing is run and no database is opened. Values that look like secrets or personal data are masked, and each masked place is listed in `gaps.md`.").AppendLine();
        sb.AppendLine("Not read: F# projects, C# written inside the `.cshtml` files of an old ASP.NET MVC 5 project, and anything decided only when the program runs (reflection, dynamic code, services registered by scanning). Where the reader saw such a place it is in `gaps.md`.").AppendLine();
        sb.AppendLine("| Kind | Count |").AppendLine("|---|---|");
        foreach (var g in facts.Entities.Values.GroupBy(e => e.Kind).OrderBy(g => g.Key, StringComparer.Ordinal))
            sb.AppendLine($"| {g.Key} | {g.Count()} |");
        sb.AppendLine().AppendLine("| Fact | Count |").AppendLine("|---|---|");
        foreach (var g in facts.Edges.Values.GroupBy(e => e.Rel).OrderBy(g => g.Key, StringComparer.Ordinal))
            sb.AppendLine($"| {g.Key} | {g.Count()} |");
        sb.AppendLine().AppendLine($"Gaps: {facts.Gaps.Count} (see [gaps.md](gaps.md)).");

        sb.AppendLine().AppendLine("## Projects").AppendLine();
        sb.AppendLine("| Project | File | Target | Read | Types |").AppendLine("|---|---|---|---|---|");
        foreach (var p in projects)
        {
            var read = Text(p, "load") switch { "msbuild" => "fully", "not read" => "not read", "loose" => "no project", _ => "without the build" };
            sb.AppendLine($"| [{Cell(p.Name)}]({projectPages[p.Id]}) | `{p.File}` | {Cell(string.Join(", ", List(p, "target_frameworks")))} | {read} | {Out(p.Id, "declares").Count()} |");
        }
        return sb.ToString();
    }
}
