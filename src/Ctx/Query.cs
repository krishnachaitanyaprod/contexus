using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Ctx;

/// <summary>
/// Asking the store from the command line, so any coding agent or script can look something up without
/// reading whole pages: `find` lists what matches a name, `show` prints everything known about one thing,
/// `sql` runs a query. The store is opened read-only.
/// </summary>
public static partial class Query
{
    /// <summary>code --lines 30-60 and code --about words: part of a long member (a whole top-level program).</summary>
    [ThreadStatic] static (int From, int To)? _range;
    [ThreadStatic] static List<string>? _words;

    /// <summary>--project: only what is in that project, named by its name or by a folder on its path.</summary>
    [ThreadStatic] static string? _project;
    [ThreadStatic] static bool _json;

    /// <summary>The same as InProject, but a thing that is in no one project (a route, a setting, a table) counts
    /// only when something of the project serves, calls, reads or sets it.</summary>
    static bool InProjectOnly(SqliteConnection db, Row r)
    {
        if (_project == null) return true;
        if (r.File != null || r.Id.StartsWith("dotnet:", StringComparison.Ordinal)) return InProject(r);
        return Entities(db, "id IN (SELECT src FROM edges WHERE dst = $id UNION SELECT dst FROM edges WHERE src = $id)", ("$id", r.Id))
            .Any(n => (n.File != null || n.Id.StartsWith("dotnet:", StringComparison.Ordinal)) && InProject(n));
    }

    static HashSet<string> TestProjects(SqliteConnection db) =>
        Entities(db, "kind = 'project' AND attrs LIKE '%\"tests\":true%'").Select(p => p.Name).ToHashSet(StringComparer.OrdinalIgnoreCase);

    static string? Owner(Row r) => r.Id.StartsWith("dotnet:", StringComparison.Ordinal) && r.Id.Split(':', 3) is [_, _, var rest] && rest.IndexOf('/') is > 0 and var cut ? rest[..cut] : null;

    /// <summary>The projects --project names, by the name their ids are written with (eShopWinForms~2); null when it names none.</summary>
    [ThreadStatic] static HashSet<string>? _owners;

    /// <summary>The project part of an id: dotnet:class:Web/Shop.Order -> Web; ui:event:Web~2/Shop.Form.Init:ok.Click -> Web~2.</summary>
    static string? OwnerOf(string id) =>
        (id.StartsWith("dotnet:", StringComparison.Ordinal) || id.StartsWith("ui:event:", StringComparison.Ordinal)) && id.Split(':', 3) is [_, _, var rest] && rest.IndexOf('/') is > 0 and var cut ? rest[..cut] : null;

    /// <summary>Which projects --project means: by name, by the name with its number, by its project file, or by a folder.
    /// When a name fits several projects in different places, they are listed with what tells them apart.</summary>
    static void Owners(SqliteConnection db, TextWriter error)
    {
        _owners = null;
        if (_project == null) return;
        const StringComparison any = StringComparison.OrdinalIgnoreCase;
        var wanted = _project.Replace('\\', '/').Trim('/');
        var found = new List<(string Owner, string? File, bool ByName)>();
        foreach (var p in Entities(db, "kind = 'project'"))
        {
            var owner = p.Attrs != null && JsonDocument.Parse(p.Attrs).RootElement.TryGetProperty("assembly", out var a) ? a.GetString() ?? p.Name : p.Name;
            var file = p.File?.Replace('\\', '/');
            var byName = p.Name.Equals(wanted, any) || owner.Equals(wanted, any);
            if (byName || (file != null && (file.Equals(wanted, any) || ("/" + file).Contains("/" + wanted + "/", any))))
                found.Add((owner, file, byName));
        }
        if (found.Count == 0) return;
        _owners = found.Select(f => f.Owner).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (found.Count(f => f.ByName) > 1 && found.Select(f => f.File).Distinct().Count() > 1)
            error.WriteLine($"contexus: note: --project {_project} names {found.Count} projects. For one of them, give its folder or project file: {string.Join(", ", found.Select(f => f.File ?? f.Owner).Order(StringComparer.Ordinal))}");
    }

    static bool InProject(Row r)
    {
        if (_project == null) return true;
        if (r.File == null && !r.Id.StartsWith("dotnet:", StringComparison.Ordinal)) return true; // a route or a table is in no one project
        const StringComparison any = StringComparison.OrdinalIgnoreCase;
        // The project an id names is the answer when --project was resolved to projects: two projects in one folder are told apart.
        if (_owners != null && OwnerOf(r.Id) is { } named) return _owners.Contains(named);
        var owner = r.Id.StartsWith("dotnet:", StringComparison.Ordinal) && r.Id.Split(':', 3) is [_, _, var rest] && rest.IndexOf('/') is > 0 and var cut ? rest[..cut] : null;
        return (owner != null && (owner.Equals(_project, any) || owner.Split('~')[0].Equals(_project, any) && r.File == null)) ||
               (r.File != null && ("/" + r.File).Contains("/" + _project.Trim('/') + "/", any)) || (r.File != null && Path.GetFileNameWithoutExtension(r.File).Equals(_project, any));
    }

    sealed record Row(string Id, string Kind, string Name, string? File, long? Line, string? Attrs, string Provenance);

    /// <summary>A question. When the code changed since the last read, the answer is held back until complete, to say
    /// which of the changed files it shows.</summary>
    public static int Run(string command, List<string> args, TextWriter output, TextWriter error, Fresh.Stale? stale = null)
    {
        if (stale == null) return Answer(command, args, output, error);
        var wantsJson = args.Contains("--json");
        var held = new StringWriter();
        var code = Answer(command, args, held, error);
        var text = held.ToString();
        var inAnswer = stale.Changed.Where(p => text.Contains(p, StringComparison.Ordinal)).ToList();
        if (wantsJson)
            try
            {
                if (System.Text.Json.Nodes.JsonNode.Parse(text) is System.Text.Json.Nodes.JsonObject o)
                {
                    o["changed_since_read"] = Fresh.ToJson(stale, inAnswer);
                    output.WriteLine(o.ToJsonString(Pretty));
                    return code;
                }
            }
            catch (JsonException) { /* not one JSON object: printed as it is, with the note */ }
        error.WriteLine(Fresh.Note(stale, inAnswer));
        output.Write(text);
        return code;
    }

    static int Answer(string command, List<string> args, TextWriter output, TextWriter error)
    {
        string? Option(string name)
        {
            var at = args.IndexOf(name);
            if (at < 0 || at + 1 >= args.Count) return null;
            var value = args[at + 1];
            args.RemoveRange(at, 2);
            return value;
        }
        var folder = Path.GetFullPath(Option("--in") ?? ".");
        // The kinds as people say them: a route, a table, a page.
        var kind = Option("--kind")?.ToLowerInvariant() switch
        {
            "route" or "routes" or "endpoint" or "http" => "http_route",
            "table" or "tables" => "db_table",
            "page" or "pages" or "views" => "view",
            "setting" or "settings" or "config" => "config_key",
            "message" or "messages" => "queue",
            "packages" => "package",
            var other => other,
        };
        // Without --limit a search shows the closest 15 and a list shows all of it: a list cut short is a wrong answer.
        // callers is the exception: a page at a time, with what is on the other pages counted and the next one named.
        var limitText = Option("--limit");
        int? limit = int.TryParse(limitText, out var n) && n > 0 ? n : null;
        var pageText = Option("--page");
        var page = 1;
        if (pageText != null && (command != "callers" || !int.TryParse(pageText, out page) || page < 1)) { error.WriteLine("contexus: --page goes with `callers`, and takes a page number from 1"); return 1; }
        var at = Option("--at");
        _project = Option("--project");
        var only = Option("--only")?.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
        var vs = Option("--vs");
        var range = Option("--lines");
        var about = Option("--about");
        _range = null;
        _words = null;
        if ((range != null || about != null) && command != "code") { error.WriteLine("contexus: --lines and --about go with `code`: part of a long member"); return 1; }
        if (range != null)
        {
            if (range.Split('-') is [var a, var b] && int.TryParse(a, out var first) && int.TryParse(b, out var last) && first > 0 && last >= first) _range = (first, last);
            else { error.WriteLine("contexus: --lines takes the first and the last line, as in --lines 30-60"); return 1; }
        }
        if (about != null) _words = Search.Split(about).Select(Search.Stem).Distinct().ToList();
        var json = _json = args.Remove("--json");
        var up = args.Remove("--up");
        var steps = args.Remove("--steps");
        if (args.FirstOrDefault(a => a.StartsWith("--", StringComparison.Ordinal)) is { } bad) { error.WriteLine($"contexus: unknown option {bad}. {Help.Hint(command)}"); return 1; }
        if (args.Count == 0 && command != "brief") { error.WriteLine($"contexus: {command} needs {(command == "sql" ? "a query" : "a name")}"); return 1; }
        var path = Path.Combine(folder, ".ctx", "store.db");
        // A member as it was at a commit: looked up in the facts of that commit, read from git.
        string? commit = null, prefix = null;
        if (at != null)
        {
            if (command != "code") { error.WriteLine("contexus: --at goes with `code`: the lines of one member as they were at a commit"); return 1; }
            var version = System.Reflection.CustomAttributeExtensions.GetCustomAttribute<System.Reflection.AssemblyInformationalVersionAttribute>(typeof(Query).Assembly)?.InformationalVersion.Split('+')[0] ?? "0.0.0";
            var (store, sha, pre, problem) = Diff.At(folder, at, version, error.WriteLine).GetAwaiter().GetResult();
            if (store == null) { error.WriteLine($"contexus: {problem}"); return 1; }
            (path, commit, prefix) = (store, sha, pre);
        }
        if (vs != null && (command != "code" || at == null)) { error.WriteLine("contexus: --vs goes with `code <name> --at <commit>`: what changed in one member between that commit and another (or `--vs now`, the files as they are)"); return 1; }
        if (!File.Exists(path)) { error.WriteLine($"contexus: {path} is not there: run `contexus index` in this repository first"); return 1; }

        using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
        try
        {
            db.Open();
            Owners(db, error);
            var term = string.Join(' ', args);
            // A kind nothing has is a slip of the hand, not an empty answer.
            if (kind != null && command != "sql")
            {
                var kinds = new List<string>();
                using (var cmd = db.CreateCommand())
                {
                    cmd.CommandText = "SELECT DISTINCT kind FROM entities ORDER BY kind";
                    using var r = cmd.ExecuteReader();
                    while (r.Read()) kinds.Add(r.GetString(0));
                }
                if (!kinds.Contains(kind)) { error.WriteLine($"contexus: nothing in this context is of the kind \"{kind}\". The kinds here: {string.Join(", ", kinds)} (also: route, table, page, setting, message)"); return 1; }
            }
            return command switch
            {
                "find" => Find(db, term, kind, limit ?? 15, json, output),
                "show" => Pick(db, term, kind, error, out var code, command, output) is { } shown ? Show(db, shown, limit ?? int.MaxValue, only, json, output) : code,
                "callers" => Pick(db, term, kind, error, out var code, command, output) is { } called ? Callers(db, called, up, json, output, folder, limitText == "0" ? 0 : limit, page, steps) : code,
                "flow" => Pick(db, term, kind, error, out var code, command, output) is { } start ? Flow(db, start, steps, json, output, error) : code,
                "brief" when term.Length == 0 => Overview(db, folder, json, output),
                "brief" => Pick(db, term, kind, error, out var code, command, output) is { } told ? Brief(db, told, folder, json, output, error) : code,
                "code" when vs != null => Pick(db, term, kind, error, out var code, command) is { } read ? CodeVs(db, read, term, kind, folder, vs, json, output, error, commit!, prefix) : code,
                "code" => Pick(db, term, kind, error, out var code, command) is { } read ? Code(db, read, folder, limit ?? 150, json, output, error, commit, prefix) : code,
                _ => Sql(db, term, limit ?? 200, json, output),
            };
        }
        catch (SqliteException e)
        {
            error.WriteLine($"contexus: {e.Message}");
            // The tables and their columns, so the next query can be right.
            if (command == "sql")
                try
                {
                    foreach (var table in new[] { "entities", "edges", "gaps" })
                    {
                        using var cmd = db.CreateCommand();
                        cmd.CommandText = $"SELECT group_concat(name, ', ') FROM pragma_table_info('{table}')";
                        error.WriteLine($"  {table}: {cmd.ExecuteScalar()}");
                    }
                }
                catch (SqliteException) { }
            return 1;
        }
    }

    /// <summary>The lines of one method, property or class as the file has them now: the conditions and the
    /// order inside a method are not facts in the store, they are read here when asked for. Values that look
    /// like secrets or personal data are masked, as everywhere.</summary>
    static int Code(SqliteConnection db, Row target, string folder, int limit, bool json, TextWriter output, TextWriter error, string? commit = null, string? prefix = null)
    {
        if (target.File == null || target.Line == null || target.Kind is not ("method" or "constructor" or "property" or "field" or "event" or "class" or "record" or "struct" or "interface" or "enum" or "view"))
        { error.WriteLine($"contexus: {target.Kind} {target.Name} has no code of its own to print (try: contexus show)"); return 1; }
        long end = target.Line.Value;
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT line_end FROM entities WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", target.Id);
            if (cmd.ExecuteScalar() is long e && e > end) end = e;
        }
        string[] all;
        if (commit != null)
        {
            if (Indexer.GitText(folder, "show", $"{commit}:{prefix}{target.File}") is not { } then) { error.WriteLine($"contexus: git has no {target.File} at commit {commit[..10]}"); return 1; }
            all = then.Replace("\r\n", "\n").Split('\n');
        }
        else
        {
            var file = Path.GetFullPath(Path.Combine(folder, target.File));
            if (!file.StartsWith(Path.GetFullPath(folder), StringComparison.Ordinal) || !File.Exists(file)) { error.WriteLine($"contexus: {target.File} is not in this folder any more: run `contexus index` again"); return 1; }
            all = File.ReadAllLines(file);
        }
        if (target.Kind == "view") end = all.Length;
        var from = (int)Math.Min(target.Line.Value, all.Length);
        var to = (int)Math.Min(end, all.Length);
        // Part of it: the lines asked for, inside the member.
        if (_range is var (first, last)) (from, to) = (Math.Max(from, first), Math.Min(to, last));
        if (from > to) { error.WriteLine($"contexus: {target.Name} is at lines {target.Line}-{end} of {target.File}; --lines {_range!.Value.From}-{_range.Value.To} is outside it"); return 1; }
        var picked = Enumerable.Range(from, to - from + 1).ToList();
        // The lines that have the words, with one line on each side.
        if (_words is { Count: > 0 } words)
        {
            var hits = picked.Where(n => Search.Split(all[n - 1]).Select(Search.Stem).Any(words.Contains)).ToList();
            if (hits.Count == 0) { output.WriteLine($"{target.Kind} {Search.Brief(target.Kind, target.Name)} ({target.File}:{from}-{to}): no line has \"{string.Join(' ', words)}\"."); return 0; }
            picked = hits.SelectMany(n => new[] { n - 1, n, n + 1 }).Where(n => n >= from && n <= to).Distinct().Order().ToList();
        }
        var lines = picked.Take(limit).Select(n => (Line: n, Text: MaskCode(all[n - 1]))).ToList();
        var shown = lines.Count > 0 ? lines[^1].Line : from;
        var more = picked.Count > lines.Count ? $"{picked.Count - lines.Count} more lines (raise --limit, ask for one member of it, or for part of it with --lines from-to or --about words)" : null;
        if (json)
        {
            output.WriteLine(JsonSerializer.Serialize(new { id = target.Id, name = target.Name, file = target.File, at_commit = commit, from, to = shown, code = string.Join("\n", lines.Select(l => l.Text)), more }, Pretty));
            return 0;
        }
        output.WriteLine($"{target.Kind} {Search.Brief(target.Kind, target.Name)} ({target.File}:{from}-{shown}), {(commit != null ? $"as it was at commit {commit[..10]}" : "as the file is now")}{(_words != null ? $", the lines with \"{string.Join(' ', _words)}\"" : "")}:");
        for (var i = 0; i < lines.Count; i++)
        {
            if (i > 0 && lines[i].Line > lines[i - 1].Line + 1) output.WriteLine("  ...");
            output.WriteLine($"{lines[i].Line,5}  {lines[i].Text}");
        }
        if (more != null) output.WriteLine($"… {more}");
        return 0;
    }

    /// <summary>The lines of one thing at a commit (or, with no commit, in the files as they are): null when it has none there.</summary>
    static List<string>? Body(SqliteConnection db, Row target, string folder, string? commit, string? prefix)
    {
        if (target.File == null || target.Line == null) return null;
        long end = target.Line.Value;
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT line_end FROM entities WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", target.Id);
            if (cmd.ExecuteScalar() is long e && e > end) end = e;
        }
        string[] all;
        if (commit != null)
        {
            if (Indexer.GitText(folder, "show", $"{commit}:{prefix}{target.File}") is not { } then) return null;
            all = then.Replace("\r\n", "\n").Split('\n');
        }
        else
        {
            var file = Path.GetFullPath(Path.Combine(folder, target.File));
            if (!file.StartsWith(Path.GetFullPath(folder), StringComparison.Ordinal) || !File.Exists(file)) return null;
            all = File.ReadAllLines(file);
        }
        if (target.Kind == "view") end = all.Length;
        var from = (int)Math.Min(target.Line.Value, all.Length);
        var to = (int)Math.Min(end, all.Length);
        return Enumerable.Range(from, Math.Max(to - from + 1, 0)).Select(n => MaskCode(all[n - 1].TrimEnd())).ToList();
    }

    /// <summary>One member at two commits, as the lines that went and the lines that came: what `diff` says
    /// changed, shown. The second side is another commit, or `now` for the files as they are.</summary>
    static int CodeVs(SqliteConnection db, Row target, string term, string? kind, string folder, string vs, bool json, TextWriter output, TextWriter error, string commit, string? prefix)
    {
        var before = Body(db, target, folder, commit, prefix);
        if (before == null) { error.WriteLine($"contexus: {target.Kind} {target.Name} has no code of its own to print at commit {commit[..10]}"); return 1; }
        string path;
        string? other = null;
        if (vs is "now" or "working")
            path = Path.Combine(folder, ".ctx", "store.db");
        else
        {
            var version = System.Reflection.CustomAttributeExtensions.GetCustomAttribute<System.Reflection.AssemblyInformationalVersionAttribute>(typeof(Query).Assembly)?.InformationalVersion.Split('+')[0] ?? "0.0.0";
            var (store, sha, _, problem) = Diff.At(folder, vs, version, error.WriteLine).GetAwaiter().GetResult();
            if (store == null) { error.WriteLine($"contexus: {problem}"); return 1; }
            (path, other) = (store, sha);
        }
        if (!File.Exists(path)) { error.WriteLine($"contexus: {path} is not there: run `contexus index` in this repository first"); return 1; }
        using var second = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
        second.Open();
        var there = Entities(second, "id = $q", ("$q", target.Id)).FirstOrDefault() ?? Pick(second, term, kind, TextWriter.Null, out _, "code");
        var after = there == null ? null : Body(second, there, folder, other, prefix);
        var then = $"commit {commit[..10]}";
        var later = other != null ? $"commit {other[..10]}" : "the files as they are now";
        var name = Search.Brief(target.Kind, target.Name) + (target.Kind is "method" or "constructor" ? Taking(target.Id) : "");
        if (after == null)
        {
            if (json) { output.WriteLine(JsonSerializer.Serialize(new { id = target.Id, name = target.Name, from = commit, to = other, gone = true, before = string.Join("\n", before) }, Pretty)); return 0; }
            output.WriteLine($"{target.Kind} {name} ({target.File}) is in {then} and not in {later}. As it was:");
            foreach (var l in before) output.WriteLine($"- {l}");
            return 0;
        }
        // The longest run of lines both sides share, and around it what went (-) and what came (+).
        int n = before.Count, m = after.Count;
        var common = new int[n + 1, m + 1];
        for (var i = n - 1; i >= 0; i--)
            for (var j = m - 1; j >= 0; j--)
                common[i, j] = before[i].Trim() == after[j].Trim() ? common[i + 1, j + 1] + 1 : Math.Max(common[i + 1, j], common[i, j + 1]);
        var lines = new List<(char Sign, string Text)>();
        for (int i = 0, j = 0; i < n || j < m;)
        {
            if (i < n && j < m && before[i].Trim() == after[j].Trim()) { lines.Add((' ', after[j])); i++; j++; }
            else if (i < n && (j == m || common[i + 1, j] >= common[i, j + 1])) lines.Add(('-', before[i++]));
            else lines.Add(('+', after[j++]));
        }
        int gone = lines.Count(l => l.Sign == '-'), came = lines.Count(l => l.Sign == '+');
        if (json)
        {
            output.WriteLine(JsonSerializer.Serialize(new { id = target.Id, name = target.Name, file = there!.File, from = commit, to = other, removed = gone, added = came, changes = string.Join("\n", lines.Where(l => l.Sign != ' ').Select(l => $"{l.Sign} {l.Text}")) }, Pretty));
            return 0;
        }
        if (gone + came == 0) { output.WriteLine($"{target.Kind} {name} ({there!.File}) reads the same in {then} and in {later} ({n} lines)."); return 0; }
        output.WriteLine($"{target.Kind} {name} ({there!.File}{(there.File != target.File ? $", was {target.File}" : "")}), from {then} to {later}: {Plural(gone, "line", "lines")} went (-), {Plural(came, "line", "lines")} came (+).");
        // Lines that did not change are shown only next to ones that did.
        var keep = new bool[lines.Count];
        for (var i = 0; i < lines.Count; i++)
            if (lines[i].Sign != ' ') for (var k = Math.Max(0, i - 2); k <= Math.Min(lines.Count - 1, i + 2); k++) keep[k] = true;
        for (var i = 0; i < lines.Count; i++)
        {
            if (keep[i]) output.WriteLine($"{lines[i].Sign} {lines[i].Text}");
            else if (i == 0 || keep[i - 1]) output.WriteLine("  …");
        }
        return 0;
    }

    /// <summary>Code is words, not values: only what is written out between quotes can be a secret, so only
    /// that is looked at, alone and together with the name it is given to.</summary>
    internal static string MaskCode(string line)
    {
        line = System.Text.RegularExpressions.Regex.Replace(line, "\"(?:[^\"\\\\]|\\\\.)*\"", m => m.Length > 2 ? "\"" + Redact.Value(m.Value[1..^1]) + "\"" : m.Value);
        return System.Text.RegularExpressions.Regex.Replace(line, "[A-Za-z_][A-Za-z0-9_]*\\s*[=:]\\s*\"[^\"]*\"", m => Redact.Text(m.Value));
    }

    static readonly JsonSerializerOptions Pretty = new() { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    /// <summary>For long lists: a field with nothing in it is left out, not written as null on every line.</summary>
    static readonly JsonSerializerOptions Lean = new(Pretty) { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull };

    static bool Served(SqliteConnection db, string id)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT 1 FROM edges WHERE dst = $id AND rel = 'serves_http' LIMIT 1";
        cmd.Parameters.AddWithValue("$id", id);
        return cmd.ExecuteScalar() != null;
    }

    static List<Row> Entities(SqliteConnection db, string where, params (string Name, object Value)[] parameters)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = $"SELECT id, kind, name, file, line_start, attrs, provenance FROM entities WHERE {where}";
        foreach (var (name, value) in parameters) cmd.Parameters.AddWithValue(name, value);
        var rows = new List<Row>();
        using var r = cmd.ExecuteReader();
        while (r.Read())
            rows.Add(new Row(r.GetString(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(4) ? null : r.GetInt64(4), r.IsDBNull(5) ? null : r.GetString(5), r.GetString(6)));
        return rows;
    }

    /// <summary>The name without its parameter list and without what it is nested in: Shop.Orders.Place(int) -> Place.</summary>
    static string Short(string name)
    {
        var paren = name.IndexOf('(');
        var bare = paren > 0 ? name[..paren] : name;
        return bare[(bare.LastIndexOf('.') + 1)..];
    }

    static string Bare(string name) => name.IndexOf('(') is > 0 and var paren ? name[..paren] : name;

    /// <summary>A name without the type parameters of its types: TransactionBehavior&lt;TRequest, TResponse&gt;.Handle -> TransactionBehavior.Handle.
    /// Program.&lt;Main&gt;$ keeps its brackets: they are part of the name.</summary>
    static string NoArgs(string name)
    {
        if (!name.Contains('<')) return name;
        var sb = new System.Text.StringBuilder();
        var depth = 0;
        for (var i = 0; i < name.Length; i++)
        {
            if (name[i] == '(' && depth == 0) { sb.Append(name[i..]); break; }
            if (name[i] == '<' && (depth > 0 || (i > 0 && char.IsLetterOrDigit(name[i - 1])))) { depth++; continue; }
            if (name[i] == '>' && depth > 0) { depth--; continue; }
            if (depth == 0) sb.Append(name[i]);
        }
        return sb.ToString();
    }

    /// <summary>How well a name answers what was typed: 0 is the name itself, higher is further away.</summary>
    static int Rank(Row r, string term)
    {
        const StringComparison any = StringComparison.OrdinalIgnoreCase;
        var name = term.Contains('<') ? r.Name : NoArgs(r.Name);
        var score = name.Equals(term, any) || Bare(name).Equals(term, any) ? 0
            : Short(name).Equals(term, any) ? 1
            : Bare(name).EndsWith("." + term, any) ? 2
            : Short(name).StartsWith(term, any) ? 3 : 4;
        return score * 2 + (r.Kind == "external" ? 1 : 0); // the repository's own things first
    }

    static List<Row> Matches(SqliteConnection db, string term, string? kind)
    {
        static string Like(string text) => "%" + text.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
        var rows = kind == null
            ? Entities(db, "name LIKE $q ESCAPE '\\'", ("$q", Like(term)))
            : Entities(db, "name LIKE $q ESCAPE '\\' AND kind = $k", ("$q", Like(term)), ("$k", kind));
        // A generic type's name written without its type parameters: TransactionBehavior.Handle.
        if (rows.Count == 0 && term.Contains('.') && !term.Contains('<') && !term.Contains(' '))
            rows = Entities(db, "name LIKE $q ESCAPE '\\'" + (kind == null ? "" : " AND kind = $k"), kind == null ? [("$q", Like(term).Replace(".", "%."))] : [("$q", Like(term).Replace(".", "%.")), ("$k", kind)])
                .Where(r => NoArgs(r.Name).Contains(term, StringComparison.OrdinalIgnoreCase)).ToList();
        // Several words that are not one name: everything that has each of them, in its name or in its file's path.
        var words = term.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (rows.Count == 0 && words.Length > 1)
        {
            var where = string.Join(" AND ", words.Select((_, i) => $"(name LIKE $w{i} ESCAPE '\\' OR file LIKE $w{i} ESCAPE '\\')")) + (kind == null ? "" : " AND kind = $k");
            var parameters = words.Select((w, i) => ($"$w{i}", (object)Like(w))).ToList();
            if (kind != null) parameters.Add(("$k", kind));
            rows = Entities(db, where, parameters.ToArray());
        }
        return rows.OrderBy(r => Rank(r, term)).ThenBy(r => Short(r.Name).Equals(Short(term), StringComparison.Ordinal) || r.Name.Equals(term, StringComparison.Ordinal) ? 0 : 1).ThenBy(r => r.Name.Length).ThenBy(r => r.Name, StringComparer.Ordinal).ThenBy(r => r.Id, StringComparer.Ordinal).ToList();
    }

    static string Where(Row r) => r.File == null ? "" : $" ({r.File}{(r.Line != null ? ":" + r.Line : "")})";

    static bool HasSearch(SqliteConnection db)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'search'";
        return cmd.ExecuteScalar() != null;
    }

    static List<Row> ByIds(SqliteConnection db, IReadOnlyList<string> ids)
    {
        var found = new Dictionary<string, Row>(StringComparer.Ordinal);
        foreach (var chunk in ids.Chunk(400))
        {
            var names = chunk.Select((_, i) => "$p" + i).ToArray();
            foreach (var r in Entities(db, $"id IN ({string.Join(",", names)})", chunk.Select((id, i) => (names[i], (object)id)).ToArray())) found[r.Id] = r;
        }
        return ids.Where(found.ContainsKey).Select(id => found[id]).ToList();
    }

    /// <summary>
    /// What answers the words: first the things whose own name is what was typed, then everything that has
    /// the words in its name or in what surrounds it (its comment, route, tables, messages, folder), ways
    /// into the code before the rest. Each line says what the thing is, so one can be picked without opening it.
    /// </summary>
    static int Find(SqliteConnection db, string term, string? kind, int limit, bool json, TextWriter output)
    {
        var named = Matches(db, term, kind).Where(r => InProjectOnly(db, r)).ToList();
        var order = named.Where(r => Rank(r, term) < 8).Select(r => r.Id).ToList();
        var lines = new Dictionary<string, string>(StringComparer.Ordinal);
        if (HasSearch(db))
        {
            var hits = Search.Ask(db, term, kind);
            foreach (var h in hits) lines[h.Id] = h.Line;
            var most = hits.Count > 0 ? hits[0].Matched : 0;
            // Things that have only some of the words are listed only when nothing has them all.
            // When four or more words were asked for, one that is missing does not rule a thing out.
            var words = Search.Split(term).Count;
            // The same when everything that has all the words is a test or code a tool wrote.
            var lowOnly = most >= 2 && hits.Where(h => h.Matched == most).All(h => h.Role >= Search.Tests);
            order.AddRange(hits.Where(h => h.Matched == most || ((words >= 4 && most >= 3 || lowOnly) && h.Matched == most - 1 && h.Role < Search.Tests)).OrderBy(h => h.Role / Search.Tests).Where(h => _project == null || ByIds(db, [h.Id]) is [var row] && InProjectOnly(db, row)).Select(h => h.Id));
        }
        order.AddRange(named.Select(r => r.Id));
        order = order.Distinct(StringComparer.Ordinal).ToList();
        // One source file compiled into several projects is one thing to the reader: listed once, the projects named.
        var twins = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        if (_project == null)
        {
            var first = new Dictionary<(string, string, string, long?), string>();
            foreach (var r in ByIds(db, order).Where(r => r.File != null && Owner(r) != null))
            {
                if (first.TryAdd((r.Kind, r.Name, r.File!, r.Line), r.Id)) { twins[r.Id] = [Owner(r)!]; continue; }
                twins[first[(r.Kind, r.Name, r.File!, r.Line)]].Add(Owner(r)!);
                order.Remove(r.Id);
            }
        }
        // A route whose last part is optional ({id?}) is one route: GET /order/detail and GET /order/detail/{} are listed once.
        var optional = new HashSet<string>(StringComparer.Ordinal);
        HashSet<string> Servers(string route)
        {
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT src FROM edges WHERE rel = 'serves_http' AND dst = $d";
            cmd.Parameters.AddWithValue("$d", route);
            using var r = cmd.ExecuteReader();
            var set = new HashSet<string>(StringComparer.Ordinal);
            while (r.Read()) set.Add(r.GetString(0));
            return set;
        }
        foreach (var id in order.Where(id => id.StartsWith("http:route:", StringComparison.Ordinal) && id.EndsWith("/{}", StringComparison.Ordinal)).ToList())
            if (order.Contains(id[..^3]) && Servers(id) is { Count: > 0 } longer && longer.SetEquals(Servers(id[..^3])))
            {
                order.Remove(id);
                optional.Add(id[..^3]);
            }
        var rows = ByIds(db, order.Take(limit).ToList());
        foreach (var r in rows.Where(r => !lines.ContainsKey(r.Id)))
        {
            using var cmd = db.CreateCommand();
            if (!HasSearch(db)) break;
            cmd.CommandText = "SELECT line FROM search WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", r.Id);
            if (cmd.ExecuteScalar() is string line) lines[r.Id] = line;
        }
        if (json)
        {
            output.WriteLine(JsonSerializer.Serialize(new
            {
                asked = term, matches = order.Count,
                shown = rows.Select(r => new { id = r.Id, kind = r.Kind, name = r.Name, file = r.File, line = r.Line, what = lines.GetValueOrDefault(r.Id) is { Length: > 0 } w ? w : null }),
            }, Pretty));
            return 0;
        }
        if (order.Count == 0) { output.WriteLine($"Nothing in the context matches \"{term}\"."); return 0; }
        output.WriteLine(order.Count == 1 ? $"1 thing matches \"{term}\":" : order.Count <= limit ? $"{order.Count} things match \"{term}\":"
            : $"{order.Count} things match \"{term}\". The closest {limit}:");
        foreach (var r in rows)
        {
            output.WriteLine($"{r.Kind,-12} {r.Name}{(optional.Contains(r.Id) ? "[/{}]" : "")}{Where(r)}{(twins.GetValueOrDefault(r.Id) is { Count: > 1 } into ? $"  [one file compiled into {into.Count} projects: {string.Join(", ", into)}]" : "")}");
            if (lines.GetValueOrDefault(r.Id) is { Length: > 0 } what) output.WriteLine($"{"",-12} {what}");
        }
        if (order.Count > limit) output.WriteLine($"… {order.Count - limit} more (narrow it with --kind or another word, or raise --limit)");
        if (optional.Count > 0 && rows.Any(r => optional.Contains(r.Id))) output.WriteLine("([/{}]: the route's last part is optional; the same code answers it with and without it)");
        return 0;
    }

    static readonly Dictionary<string, (string Out, string In)> Words = new(StringComparer.Ordinal)
    {
        ["calls"] = ("calls", "called by"), ["references"] = ("refers to the method", "referred to by"), ["creates"] = ("creates", "created by"),
        ["uses"] = ("reads or writes", "read or written by"), ["uses_type"] = ("uses the type", "used as a type by"),
        ["inherits"] = ("inherits", "inherited by"), ["implements"] = ("implements", "implemented by"), ["overrides"] = ("overrides", "overridden by"),
        ["has_member"] = ("has the members", "member of"), ["declares"] = ("declares", "declared by"),
        ["references_project"] = ("references the projects", "referenced by"), ["references_package"] = ("uses the packages", "used by"),
        ["contains_project"] = ("contains", "in the solution"), ["annotated_with"] = ("has the attributes", "put on"),
        ["serves_http"] = ("serves", "served by"), ["calls_http"] = ("calls over HTTP", "called by"),
        ["consumes"] = ("consumes", "consumed by"), ["publishes"] = ("publishes", "published by"),
        ["serves_grpc"] = ("serves the gRPC service", "served by"), ["calls_grpc"] = ("calls the gRPC service", "called by"),
        ["serves_wcf"] = ("serves the WCF service", "served by"), ["calls_wcf"] = ("calls the WCF service", "called by"),
        ["uses_sequence"] = ("takes the next number of the sequences", "used by"),
        ["handles_event"] = ("is run by the event", "runs"),
        ["resolves_to"] = ("when called, runs (by the registrations)", "runs when this interface member is called"),
        ["registered_as"] = ("is registered for dependency injection as", "is handed out as"), ["maps_to"] = ("is stored in the table", "holds the class"),
        ["relates_to"] = ("is related to", "is related from"), ["reads_table"] = ("reads the tables", "read by"), ["writes_table"] = ("writes the tables", "written by"),
        ["calls_procedure"] = ("calls the stored procedures", "called by"), ["migrates"] = ("changes the tables", "changed by the migrations"),
        ["reads_config"] = ("reads the settings", "read by"), ["binds_config"] = ("is filled from the settings", "fills the class"), ["sets"] = ("sets", "set in"),
        ["renders"] = ("shows the views", "shown by"), ["includes"] = ("includes", "included by"), ["links_to"] = ("links to", "linked from"),
        ["uses_model"] = ("has the model", "is the model of"), ["injects"] = ("asks for", "asked for by"), ["code_behind"] = ("has its code in", "is the code of"),
        ["packages"] = ("packages the project", "packaged by"), ["builds"] = ("is built from", "builds"), ["depends_on"] = ("depends on", "needed by"),
        ["member_door"] = ("its methods answer", "answered by"), ["runs"] = ("runs the project", "run as"), ["uses_resource"] = ("is given the address of (WithReference)", "given to"), ["waits_for"] = ("starts after (WaitFor)", "waited for by"), ["hosted_by"] = ("is on the server", "holds"),
        ["throws"] = ("throws", "thrown by"), ["writes_cache"] = ("writes the cache keys", "written by"), ["reads_cache"] = ("reads the cache keys", "read by"), ["handles_exception"] = ("turns these exceptions into a response", "turned into a response by"),
        ["catches"] = ("catches the exceptions", "caught by"),
    };

    static readonly string[] TypeKinds = ["class", "record", "struct", "interface", "enum"];

    /// <summary>The one thing a name stands for. When several fit, they are listed and nothing is chosen.</summary>
    static Row? Pick(SqliteConnection db, string term, string? kind, TextWriter error, out int code, string command = "show", TextWriter? output = null)
    {
        code = 0;
        if (Entities(db, "id = $q", ("$q", term)).FirstOrDefault() is { } exact) return exact;
        // One of several overloads, named with what it takes: Edit(CatalogItem), Edit(int?).
        string? taking = null;
        if (!term.Contains(':') && term.IndexOf('(') is > 0 and var open && term.EndsWith(')'))
            (taking, term) = (Params(term[open..]), term[..open].Trim());
        // An id as the pages print it (Program.<Main>$) or without its parameter list.
        if (term.Contains(':'))
        {
            var asId = term.Replace("<Main>$", "{Main}$");
            if (Entities(db, "id = $q OR id LIKE $p ESCAPE '\\'", ("$q", asId), ("$p", asId.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "(%")) is [var byId]) return byId;
        }
        var rows = Matches(db, term, kind).Where(InProject).ToList();
        if (taking != null) rows = rows.Where(r => r.Kind is "method" or "constructor" && Open(r.Id) is > 0 and var at && Params(r.Id[at..]) == taking).ToList();
        // With --project, what is in that project comes before what is in no project at all (a route, a table).
        if (_project != null && rows.Where(r => r.File != null || r.Id.StartsWith("dotnet:", StringComparison.Ordinal)).ToList() is { Count: > 0 } inside) rows = inside;
        // "POST /api/orders" is a route whatever way its variable parts were written.
        if ((rows.Count == 0 || rows.All(r => r.Kind == "http_route" && !Served(db, r.Id))) && term.Contains('/') && term.Contains(' ')
            && Routes.ServeKeys(term.Split(' ')[0].ToUpperInvariant(), term[(term.IndexOf(' ') + 1)..]) is [var key, ..])
        {
            var named = rows.Count > 0 ? rows : Matches(db, key, kind);
            rows = named.Where(r => r.Kind != "http_route" || Served(db, r.Id)).ToList();
            // A value where the route has a variable part (/api/v1/... for /api/v{version}/...), then a route whose prefix is
            // set where the reader could not see it (a setting, a registry): the end of the path asked about. A route only
            // sent to (by tests, say) comes last.
            if (rows.Count == 0 && kind is null or "http_route")
            {
                var all = Entities(db, "kind = 'http_route' AND id IN (SELECT dst FROM edges WHERE rel = 'serves_http')");
                rows = all.Select(r => (r, s: Routes.Match(key, r.Name, false))).Where(x => x.s >= 0).OrderByDescending(x => x.s).Take(1).Select(x => x.r).ToList();
                if (rows.Count == 0)
                {
                    var loose = Entities(db, "kind = 'http_route' AND id IN (SELECT dst FROM edges WHERE rel = 'serves_http' AND attrs LIKE '%\"partial\":true%')");
                    rows = loose.Select(r => (r, s: Routes.Match(key, r.Name, true))).Where(x => x.s >= 0)
                        .OrderByDescending(x => x.s).ThenByDescending(x => x.r.Name.Length).Take(1).Select(x => x.r).ToList();
                }
            }
            if (rows.Count == 0) rows = named;
        }
        // A file: the thing the file is (a page, a pipeline, a settings file), or the one type or program in it.
        if (rows.Count == 0 && term.Contains('.') && Entities(db, "file = $f" + (kind == null ? "" : " AND kind = $k"), kind == null ? [("$f", term)] : [("$f", term), ("$k", kind)]) is { Count: > 0 } inFile)
        {
            var whole = inFile.Where(r => !r.Id.StartsWith("dotnet:", StringComparison.Ordinal) && r.Kind != "db_table").ToList();
            if (whole.Count == 0) whole = inFile.Where(r => r.Name.EndsWith("<Main>$", StringComparison.Ordinal)).ToList();
            if (whole.Count == 0) whole = inFile.Where(r => TypeKinds.Contains(r.Kind)).ToList();
            if (whole is [var only]) return only;
            rows = whole.Count > 0 ? whole : inFile;
            error.WriteLine($"contexus: {term} holds more than one thing. Name one, or pass its id:");
            foreach (var r in rows.Take(20)) error.WriteLine($"  {r.Kind,-12} {r.Name}{Where(r)}\n               id: {r.Id}");
            code = 2;
            return null;
        }
        if (rows.Count == 0)
        {
            error.WriteLine($"contexus: nothing in the context has \"{term}\" in its name{(_project != null ? $" in the project {_project}" : "")} (try: contexus find {term})");
            code = 1;
            return null;
        }
        // The application's own code before a test of the same name: a test class called SetQuantities does not
        // stand in front of the method it tests.
        var tests = TestProjects(db);
        bool InTest(Row r) => Owner(r) is { } o && tests.Contains(o.Split('~')[0]);
        if (tests.Count > 0 && _project == null && InTest(rows[0]) && rows.Where(r => !InTest(r) && r.Kind != "external" && Rank(r, term) < 4).ToList() is { Count: > 0 } own)
        {
            error.WriteLine($"contexus: note: {rows[0].Kind} {rows[0].Name} in the test project {Owner(rows[0])} has this name too; left aside (add --project {Owner(rows[0])} for it).");
            rows = own;
        }
        // The name as it was typed, capitals included, before one that only differs in them (a class WebhooksClient, an app part webhooksclient).
        if (!Short(rows[0].Name).Equals(Short(term), StringComparison.Ordinal) && Rank(rows[0], term) < 4 &&
            rows.Where(r => Rank(r, term) < 4 && r.Kind != "external" && Short(r.Name).Equals(Short(term), StringComparison.Ordinal)).ToList() is { Count: > 0 } asTyped)
            rows = asTyped.Concat(rows.Except(asTyped)).ToList();
        var best = Rank(rows[0], term);
        var tied = rows.TakeWhile(r => Rank(r, term) == best).ToList();
        var settled = false;
        if (tied.Count > 1)
        {
            // A class and its constructors answer to the same name: the class is what was meant.
            if (tied.Where(r => TypeKinds.Contains(r.Kind)).ToList() is { Count: > 0 } types && tied.All(r => TypeKinds.Contains(r.Kind) || r.Kind == "constructor")) tied = types;
            // The name as it was typed, capitals included, before one that differs in them.
            if (tied.Where(r => Short(r.Name).Equals(Short(term), StringComparison.Ordinal)).ToList() is { Count: > 0 } cased && cased.Count < tied.Count) tied = cased;
            if (tests.Count > 0 && _project == null && tied.Where(r => !InTest(r)).ToList() is { Count: > 0 } mine && mine.Count < tied.Count)
            {
                error.WriteLine($"contexus: note: {Plural(tied.Count - mine.Count, "thing", "things")} of that name in the test projects left aside (name the test project with --project to get one).");
                tied = mine;
                settled = tied.Count == 1;
            }
            // One source file compiled into several projects is one thing.
            if (tied.Count > 1 && tied[0].File != null && tied.All(r => r.Kind == tied[0].Kind && r.Name == tied[0].Name && r.File == tied[0].File && r.Line == tied[0].Line)
                && tied.Select(Owner).Distinct().Count() == tied.Count)
            {
                error.WriteLine($"contexus: note: {tied[0].File} is compiled into {tied.Count} projects ({string.Join(", ", tied.Select(Owner))}); this is {tied[0].Name} as part of {Owner(tied[0])}. Add --project <name> for it as part of another.");
                tied = [tied[0]];
                settled = true;
            }
            // Overloads of one method, where the others only hand on to one (UpdateOrCreateApp(app) => UpdateOrCreateApp(app, true)):
            // that one does the work, and who calls the others reaches it through them.
            if (tied.Count > 1 && tied.All(r => r.Kind == "method" && r.Name.Split('(')[0] == tied[0].Name.Split('(')[0]))
            {
                var onward = tied.Where(r => tied.Any(o => o.Id != r.Id && Entities(db, "id = $o AND id IN (SELECT dst FROM edges WHERE rel = 'calls' AND src = $r)", ("$o", o.Id), ("$r", r.Id)).Count > 0)).ToList();
                if (tied.Except(onward).ToList() is [var worker] && onward.Count == tied.Count - 1
                    && onward.All(r => Entities(db, "id IN (SELECT dst FROM edges WHERE rel = 'calls' AND src = $r)", ("$r", r.Id)).All(c => tied.Any(t => t.Id == c.Id))))
                {
                    error.WriteLine($"contexus: note: {string.Join(" and ", onward.Select(r => Short(r.Name) + Taking(r.Id)))} only {(onward.Count == 1 ? "hands" : "hand")} on to {Short(worker.Name)}{Taking(worker.Id)}: this is that one.");
                    tied = [worker];
                    settled = true;
                }
            }
            // An interface's member and the members that implement it are asked about as one: who calls either
            // is the same list. `code` wants the lines, which only an implementation has.
            if (tied.Count > 1 && tied.All(r => r.Kind is "method" or "property"))
            {
                var ids = tied.Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
                var tops = tied.Where(t => tied.All(o => o.Id == t.Id || Entities(db, "id = $o AND id IN (SELECT src FROM edges WHERE rel = 'implements' AND dst = $t)", ("$o", o.Id), ("$t", t.Id)).Count > 0)).ToList();
                // brief and code want the work, which only the implementation has; its callers through the interface count.
                if (tops is [var top] && command is not ("code" or "brief")) tied = [top];
                else if (tops is [var above] && tied.Count == 2) tied = [tied.First(r => r.Id != above.Id)];
                settled = tied.Count == 1;
            }
            // A message that several services each keep a copy of.
            if (tied.Count > 1 && tied.All(r => TypeKinds.Contains(r.Kind)) && tied.Select(r => Short(r.Name)).Distinct().Count() == 1 && command is "show" or "flow")
            {
                var links = new List<(string Rel, string Dst, Row By, string? File, long? Line)>();
                foreach (var t in tied)
                {
                    using var cmd = db.CreateCommand();
                    cmd.CommandText = "SELECT rel, src, evidence_file, evidence_line FROM edges WHERE dst = $id AND rel IN ('publishes', 'consumes')";
                    cmd.Parameters.AddWithValue("$id", t.Id);
                    using var r = cmd.ExecuteReader();
                    while (r.Read())
                        if (Entities(db, "id = $q", ("$q", r.GetString(1))).FirstOrDefault() is { } by && !InTest(by))
                            links.Add((r.GetString(0), t.Id, by, r.IsDBNull(2) ? null : r.GetString(2), r.IsDBNull(3) ? null : r.GetInt64(3)));
                }
                if (links.Count > 0 && command == "flow") return tied.FirstOrDefault(t => links.Any(l => l.Rel == "consumes" && l.Dst == t.Id)) ?? tied[0];
                if (links.Count > 0 && output != null && !_json)
                {
                    output.WriteLine($"message {Short(tied[0].Name)}: {tied.Count} projects each keep their own copy of this class; the name is what they share.");
                    foreach (var (rel, title) in new[] { ("publishes", "published by"), ("consumes", "handled by") })
                    {
                        var list = links.Where(l => l.Rel == rel).GroupBy(l => l.By.Id).OrderBy(g => g.First().By.Name, StringComparer.Ordinal).ToList();
                        output.WriteLine();
                        output.WriteLine($"{title} ({list.Count}):");
                        foreach (var g in list) output.WriteLine($"  {Owner(g.First().By) ?? "?"}: {Search.Brief(g.First().By.Kind, g.First().By.Name)}  ({string.Join("; ", g.GroupBy(l => l.File).Select(f => $"{f.Key}:{string.Join(",", f.Select(l => l.Line).Distinct().Order())}"))})");
                        if (list.Count == 0) output.WriteLine("  nothing in this repository");
                    }
                    output.WriteLine();
                    output.WriteLine("the copies (show one with --project <name>; `flow` on the name follows it from the publisher to the handlers):");
                    foreach (var t in tied) output.WriteLine($"  {t.Kind} {t.Name}{Where(t)}");
                    return null;
                }
            }
        }
        // For brief, the one table the name fits before an entity class of the same name.
        if (command == "brief" && tied.Count > 1 && tied.Where(r => r.Kind is "db_table" or "db_view").ToList() is [var table]
            && tied.All(r => r.Kind is not ("method" or "http_route"))) { tied = [table]; settled = true; }
        // For brief, the one entity class stored in a table, before a model of the same name that is not.
        if (command == "brief" && tied.Count > 1 && tied.All(r => r.Kind != "method")
            && tied.Where(r => TypeKinds.Contains(r.Kind) && Entities(db, "id = $c AND id IN (SELECT src FROM edges WHERE rel = 'maps_to')", ("$c", r.Id)).Count > 0).ToList() is [var entity]) { tied = [entity]; settled = true; }
        // A name alone is enough when one thing answers to it; a partial match has to be the only one.
        // A class and its constructor answer to the same name: the class is what was meant.
        if (tied.Count > 1 && best < 6 && tied.Where(r => TypeKinds.Contains(r.Kind)).ToList() is [var type]) tied = [type];
        if ((tied.Count > 1 || best >= 6) && !(tied.Count == 1 && (rows.Count == 1 || settled)))
        {
            // Types before their members and constructors; only the things that fit equally well.
            var listed = (tied.Count > 1 ? tied : rows).OrderBy(r => TypeKinds.Contains(r.Kind) ? 0 : 1).ToList();
            if (listed.Any(r => TypeKinds.Contains(r.Kind)) && tied.Count > 1) listed = listed.Where(r => TypeKinds.Contains(r.Kind)).ToList();
            // A member of an interface is listed through the classes here that implement it: UserManager.ChangePassword (implements IUserManager.ChangePassword).
            var implements = new Dictionary<string, Row>(StringComparer.Ordinal);
            foreach (var r in listed.Take(40))
                if (listed.Take(40).FirstOrDefault(o => o.Id != r.Id && Entities(db, "id = $r AND id IN (SELECT src FROM edges WHERE rel = 'implements' AND dst = $o)", ("$r", r.Id), ("$o", o.Id)).Count > 0) is { } above)
                    implements[r.Id] = above;
            listed = listed.Where(r => !implements.Values.Any(o => o.Id == r.Id)).ToList();
            // The type and the member: IUserManager.ChangePassword.
            static string Member(string name) => string.Join('.', name.Split('(')[0].Split('.').TakeLast(2));
            string Of(Row r) => implements.TryGetValue(r.Id, out var above) ? $" (implements {Member(above.Name)})" : "";
            if (_json && output != null)
            {
                // For a program, the same as data: what was asked, and each thing it may mean, to ask again by its id.
                output.WriteLine(JsonSerializer.Serialize(new
                {
                    asked = term, answer = (string?)null, why = "the name fits more than one thing; ask again with one of these ids",
                    candidates = listed.Take(20).Select(r => new { kind = r.Kind, name = r.Name, file = r.File, line = r.Line, id = r.Id, implements = implements.TryGetValue(r.Id, out var above) ? above.Name : null }),
                    more = Math.Max(0, listed.Count - 20),
                }, Pretty));
                code = 2;
                return null;
            }
            var sameName = listed.Select(r => r.Name).Distinct().Count() == 1;
            error.WriteLine($"contexus: \"{term}\" fits more than one thing. {(_project != null && sameName ? $"--project {_project} holds more than one of them: give the project's folder or project file instead" : sameName ? "Add --project <project name, folder or project file>" : "Use the full name, add --kind or --project")}, or pass the id:");
            foreach (var r in listed.Take(20)) error.WriteLine($"  {r.Kind,-12} {r.Name}{(r.Kind is "method" or "constructor" ? Taking(r.Id) : "")}{Of(r)}{Where(r)}\n               id: {r.Id}");
            if (listed.Count > 20) error.WriteLine($"  … {listed.Count - 20} more");
            code = 2;
            return null;
        }
        // Something else answers to the same short name (a class and a settings section both called PaymentOptions): said, not hidden.
        var also = rows.Where(r => r.Id != tied[0].Id && r.Kind != tied[0].Kind && r.Kind is not ("constructor" or "external") && Rank(r, term) < 4 && kind == null).Take(3).ToList();
        if (also.Count > 0) error.WriteLine($"contexus: note: this is the {tied[0].Kind.Replace('_', ' ')} {tied[0].Name}. Also by that name: {string.Join("; ", also.Select(r => $"{r.Kind.Replace('_', ' ')} {r.Name} (--kind {r.Kind})"))}");
        return tied[0];
    }

    sealed record Fact(bool Outgoing, string Rel, string Other, string? File, long? Line, string? Attrs, string Provenance, string? Through = null);

    static string? Via(string? attrs)
    {
        if (attrs == null) return null;
        using var doc = JsonDocument.Parse(attrs);
        return doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("via", out var via) && via.ValueKind == JsonValueKind.String ? via.GetString() : null;
    }

    static int Show(SqliteConnection db, Row target, int limit, List<string>? only, bool json, TextWriter output)
    {
        var edges = new List<Fact>();
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = """
                SELECT 1, rel, dst, evidence_file, evidence_line, attrs, provenance, NULL FROM edges WHERE src = $id
                UNION ALL SELECT 0, rel, src, evidence_file, evidence_line, attrs, provenance, NULL FROM edges WHERE dst = $id
                UNION ALL SELECT 0, c.rel, c.src, c.evidence_file, c.evidence_line, c.attrs, c.provenance, i.dst
                    FROM edges i JOIN edges c ON c.dst = i.dst AND c.rel IN ('calls', 'references')
                    WHERE i.src = $id AND i.rel IN ('implements', 'overrides') AND c.src <> $id
                """;
            cmd.Parameters.AddWithValue("$id", target.Id);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                edges.Add(new Fact(r.GetInt64(0) == 1, r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(4) ? null : r.GetInt64(4),
                                   r.IsDBNull(5) ? null : r.GetString(5), r.GetString(6), r.IsDBNull(7) ? null : r.GetString(7)));
        }
        // A class answers what its methods answer: the routes, messages and events of its members, said with the member.
        if (TypeKinds.Contains(target.Kind))
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = """
                    SELECT e.dst, e.evidence_file, e.evidence_line, e.attrs, e.provenance, m.dst FROM edges m JOIN edges e ON e.src = m.dst
                        WHERE m.src = $id AND m.rel = 'has_member' AND e.rel IN ('serves_http', 'serves_grpc', 'serves_wcf', 'consumes', 'handles_event')
                    UNION SELECT e.dst, e.evidence_file, e.evidence_line, e.attrs, e.provenance, m.dst FROM edges m JOIN edges e ON e.rel = 'serves_http' AND json_extract(e.attrs, '$.handler') = m.dst
                        WHERE m.src = $id AND m.rel = 'has_member'
                    """;
                cmd.Parameters.AddWithValue("$id", target.Id);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    edges.Add(new Fact(true, "member_door", r.GetString(0), r.IsDBNull(1) ? null : r.GetString(1), r.IsDBNull(2) ? null : r.GetInt64(2),
                                       r.IsDBNull(3) ? null : r.GetString(3), r.GetString(4), r.GetString(5)));
            }
        var others = ByIds(db, edges.Select(e => e.Other).Concat(edges.Where(e => e.Through != null).Select(e => e.Through!)).Distinct().ToList()).ToDictionary(r => r.Id, StringComparer.Ordinal);
        var gaps = new List<(string Reason, string? File, long? Line)>();
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT reason, file, line FROM gaps WHERE entity = $id OR ($file IS NOT NULL AND file = $file AND $kind IN ('class','record','struct','interface'))";
            cmd.Parameters.AddWithValue("$id", target.Id);
            cmd.Parameters.AddWithValue("$file", (object?)target.File ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$kind", target.Kind);
            using var r = cmd.ExecuteReader();
            while (r.Read()) gaps.Add((r.GetString(0), r.IsDBNull(1) ? null : r.GetString(1), r.IsDBNull(2) ? null : r.GetInt64(2)));
        }

        string Label((bool Outgoing, string Rel) key) => Words.TryGetValue(key.Rel, out var w) ? (key.Outgoing ? w.Out : w.In) : (key.Outgoing ? key.Rel : key.Rel + " (from)");
        string OtherName(string id) => others.TryGetValue(id, out var o) ? o.Name : id;
        var groups = edges.GroupBy(e => (e.Outgoing, e.Rel)).OrderBy(g => g.Key.Outgoing ? 0 : 1).ThenBy(g => g.Key.Rel, StringComparer.Ordinal).ToList();
        // --only "called by,tables": the parts that were asked for, by a word of their heading.
        bool Part(string o, (bool Outgoing, string Rel) key) =>
            Label(key).Contains(o, StringComparison.OrdinalIgnoreCase) || key.Rel.Equals(o, StringComparison.OrdinalIgnoreCase) ||
            key.Rel.Replace('_', ' ').Contains(o.Replace('_', ' '), StringComparison.OrdinalIgnoreCase) ||
            (o.StartsWith("regist", StringComparison.OrdinalIgnoreCase) && key.Rel == "registered_as") ||
            (o.StartsWith("route", StringComparison.OrdinalIgnoreCase) && key.Rel is "serves_http" or "member_door") ||
            (o.StartsWith("attribute", StringComparison.OrdinalIgnoreCase) && key.Rel == "annotated_with");
        if (only != null)
        {
            var every = groups;
            groups = groups.Where(g => only.Any(o => Part(o, g.Key))).ToList();
            // A part that is not there is said, with the parts that are: an empty reply reads as "nothing known".
            if (!json && only.Where(o => !"gaps".Contains(o, StringComparison.OrdinalIgnoreCase) && !groups.Any(g => Part(o, g.Key))).ToList() is { Count: > 0 } absent)
                output.WriteLine($"({target.Name} has no part called {string.Join(", ", absent.Select(a => $"\"{a}\""))}. Its parts: {string.Join(", ", every.Select(g => Label(g.Key)).Distinct())})");
            if (!only.Any(o => "gaps".Contains(o, StringComparison.OrdinalIgnoreCase))) gaps.Clear();
        }

        if (json)
        {
            output.WriteLine(JsonSerializer.Serialize(new
            {
                id = target.Id, kind = target.Kind, name = target.Name, file = target.File, line = target.Line, provenance = target.Provenance,
                attrs = target.Attrs == null ? (JsonElement?)null : JsonDocument.Parse(target.Attrs).RootElement,
                facts = groups.Select(g => new
                {
                    what = Label(g.Key), relation = g.Key.Rel, direction = g.Key.Outgoing ? "out" : "in", count = g.Count(),
                    items = g.OrderBy(e => OtherName(e.Other), StringComparer.Ordinal).ThenBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line).Take(limit)
                        .Select(e => new { name = OtherName(e.Other), id = e.Other, file = e.File, line = e.Line, worked_out = e.Provenance == "inferred" ? true : (bool?)null,
                                           how = e.Provenance == "inferred" ? Via(e.Attrs) : null, through = e.Through == null ? null : OtherName(e.Through), when = When(e.Attrs) }),
                }),
                gaps = gaps.Select(g => new { reason = g.Reason, file = g.File, line = g.Line }),
            }, Pretty));
            return 0;
        }

        output.WriteLine($"{target.Kind} {target.Name}{Where(target)}");
        if (target.Attrs != null && only == null)
            foreach (var p in JsonDocument.Parse(target.Attrs).RootElement.EnumerateObject().Where(p => !p.Name.EndsWith("_words", StringComparison.Ordinal)))
            {
                var value = p.Value.ValueKind == JsonValueKind.Array ? string.Join(", ", p.Value.EnumerateArray().Select(x => x.ToString())) : p.Value.ToString();
                output.WriteLine($"  {p.Name.Replace('_', ' ')}: {value}");
            }
        foreach (var g in groups)
        {
            output.WriteLine();
            output.WriteLine($"{Label(g.Key)} ({g.Select(e => (OtherName(e.Other), e.File, e.Line)).Distinct().Select(e => e.Item1).Count()}):");
            var byOther = g.GroupBy(e => e.Other).OrderBy(x => OtherName(x.Key), StringComparer.Ordinal).ToList();
            var printed = new List<string>();
            foreach (var all in byOther.Take(limit))
            // Registered in several places under different conditions: one line for each condition.
            foreach (var x in all.GroupBy(e => When(e.Attrs)).OrderBy(p => p.Select(e => e.File ?? "").Order(StringComparer.Ordinal).First(), StringComparer.Ordinal).ThenBy(p => p.Min(e => e.Line)))
            {
                var sites = x.Where(e => e.File != null).GroupBy(e => e.File).OrderBy(f => f.Key, StringComparer.Ordinal)
                    .Select(f => $"{f.Key}:{string.Join(",", f.Select(e => e.Line).Distinct().Order().Take(12))}").ToList();
                var how = x.Where(e => e.Provenance == "inferred").Select(e => Via(e.Attrs)).FirstOrDefault(v => v != null);
                var note = x.Any(e => e.Provenance == "inferred") ? how != null ? $" [worked out: {how}]" : " [worked out]" : "";
                if (x.Select(e => e.Attrs).FirstOrDefault(t => t != null && t.Contains("\"when\"", StringComparison.Ordinal)) is { } conditional &&
                    JsonDocument.Parse(conditional).RootElement.TryGetProperty("when", out var when)) note += $" [{when.GetString()}]";
                // The member of the class that answers it.
                // The member that maps a route to another member of the class is not named: the one that answers is.
                static string? HandlerOf(string? attrs) => attrs != null && attrs.Contains("\"handler\"", StringComparison.Ordinal) && JsonDocument.Parse(attrs).RootElement.TryGetProperty("handler", out var h) ? h.GetString() : null;
                if (g.Key.Rel == "member_door")
                    note += $" [by {string.Join(", ", x.Where(e => HandlerOf(e.Attrs) is not { } h || h == e.Through || x.All(o => o.Through != h)).Select(e => Search.Brief("method", OtherName(e.Through!))).Distinct())}]";
                // Code that holds the interface calls the interface's member: those callers reach this one too.
                else if (x.All(e => e.Through != null)) note += $" [through {OtherName(x.First().Through!)}]";
                var (said, below) = Said(g.Key.Rel, x.ToList(), others.GetValueOrDefault(all.Key));
                note = said + note;
                var text = $"  {OtherName(all.Key)}{(sites.Count > 0 ? $"  ({string.Join("; ", sites.Take(6))}{(sites.Count > 6 ? "; …" : "")})" : "")}{note}";
                // One folder read as two projects gives the same line twice: it is one thing.
                if (printed.Contains(text)) continue;
                printed.Add(text);
                output.WriteLine(text);
                foreach (var line in below) output.WriteLine($"      {line}");
            }
            if (byOther.Count > limit) output.WriteLine($"  … {byOther.Count - limit} more (raise --limit)");
        }
        if (gaps.Count > 0)
        {
            output.WriteLine();
            output.WriteLine($"gaps, where this may be incomplete ({gaps.Count}):");
            foreach (var g in gaps.Distinct().Take(limit)) output.WriteLine($"  {g.Reason}{(g.File != null ? $"  ({g.File}:{g.Line})" : "")}");
        }
        // A long reply when one fact was wanted: how to ask for the one part.
        if (only == null && groups.Count > 6 && groups.Sum(g => g.Select(e => e.Other).Distinct().Count()) > 60)
        {
            output.WriteLine();
            output.WriteLine($"(for one part of this: contexus show {Short(target.Name)} --only \"{Label(groups[^1].Key)}\")");
        }
        return 0;
    }

    static string? When(string? attrs) =>
        attrs != null && attrs.Contains("\"when\"", StringComparison.Ordinal) && JsonDocument.Parse(attrs).RootElement is { ValueKind: JsonValueKind.Object } a && a.TryGetProperty("when", out var w) ? w.GetString() : null;

    /// <summary>What a fact says beyond the two names: the lifetime of a registration, the value a file
    /// gives a setting, the type of a member, the columns a migration adds, the address of a service.</summary>
    static (string Said, List<string> Below) Said(string rel, List<Fact> facts, Row? other)
    {
        var said = new List<string>();
        var below = new List<string>();
        foreach (var f in facts.Where(f => f.Attrs != null))
        {
            var a = JsonDocument.Parse(f.Attrs!).RootElement;
            if (a.ValueKind != JsonValueKind.Object) continue;
            string? Text(string key) => a.TryGetProperty(key, out var v) ? v.ValueKind == JsonValueKind.Array ? string.Join(", ", v.EnumerateArray().Select(x => x.ToString())) : v.ToString() : null;
            switch (rel)
            {
                case "registered_as": if (Text("lifetime") is { Length: > 0 } life) said.Add(life); break;
                case "handles_exception": said.Add($"{Text("via")}{(Text("status") is { } status ? $", answers {status}" : "")}"); break;
                case "catches": said.Add($"around lines {Text("try_lines")}{(Text("throws_again") == "True" ? ", throws again" : "")}"); break;
                case "sets": if (Text("value") is { } value) said.Add($"{(f.File != null && facts.Count > 1 ? Path.GetFileName(f.File) + ":" + f.Line + " " : "")}= {value}"); break;
                case "inherits" or "implements": if (Text("type_arguments") is { Length: > 0 } args) said.Add($"with {args}"); break;
                case "serves_http" or "member_door":
                    // Under a class: only when the method answering is not the member it is mapped in.
                    if (Text("handler") is { } handler && handler.Split('/', 2) is [_, var full] && (rel == "serves_http" || facts.All(o => o.Through != handler))) said.Add($"answered by {Search.Brief("method", Bare(full))}");
                    // The address as the code writes it: the names and constraints of its variable parts.
                    if (Text("text") is { } written && System.Text.RegularExpressions.Regex.IsMatch(written, @"\{\w")) said.Add($"written {written}");
                    if (Text("api_version") is { } version) said.Add($"API version{(version.Contains(',') ? "s" : "")} {version}");
                    break;
                case "calls_http" or "calls_grpc" or "calls_wcf" or "serves_wcf": if ((Text("text") ?? Text("host")) is { } address) said.Add(address); break;
                case "maps_to": if (Text("property") is { } set) said.Add($"{Text("context")}.{set}"); break;
                case "migrates":
                    if (Text("change") is { } change) said.Add(change);
                    if (a.TryGetProperty("detail", out var detail) && detail.ValueKind == JsonValueKind.Array) below.AddRange(detail.EnumerateArray().Select(d => d.ToString()));
                    break;
            }
        }
        if (rel == "has_member" && other is { Attrs: { } attrs, Kind: "property" or "field" or "event" } && JsonDocument.Parse(attrs).RootElement.TryGetProperty("type", out var type)) said.Add(type.ToString());
        said = said.Distinct().ToList();
        return (said.Count > 0 ? $"  [{string.Join("; ", said)}]" : "", below.Distinct().ToList());
    }

    static int Sql(SqliteConnection db, string sql, int limit, bool json, TextWriter output)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = sql;
        using var r = cmd.ExecuteReader();
        // Two columns can come back under one name (a join of two tables that both have `name`): the second is name_2.
        var names = new List<string>();
        for (var i = 0; i < r.FieldCount; i++)
        {
            var name = r.GetName(i);
            for (var n = 2; names.Contains(name); n++) name = $"{r.GetName(i)}_{n}";
            names.Add(name);
        }
        var rows = new List<Dictionary<string, object?>>();
        var more = false;
        while (r.Read())
        {
            if (rows.Count >= limit) { more = true; break; }
            rows.Add(names.Select((name, i) => (name, value: r.IsDBNull(i) ? null : r.GetValue(i))).ToDictionary(x => x.name, x => x.value));
        }
        if (json) { output.WriteLine(JsonSerializer.Serialize(rows, Pretty)); return 0; }
        output.WriteLine(string.Join('\t', names));
        // A cell can hold a whole list (the packages of a build file): cut, and said how to get all of it.
        var cut = false;
        string Cell(object? value)
        {
            var text = value?.ToString()?.Replace('\t', ' ').Replace('\n', ' ') ?? "";
            if (text.Length <= 300) return text;
            cut = true;
            return text[..300] + $"…[{text.Length - 300} more characters]";
        }
        foreach (var row in rows) output.WriteLine(string.Join('\t', names.Select(n => Cell(row[n]))));
        if (more) output.WriteLine($"… more rows (raise --limit, now {limit})");
        if (cut) output.WriteLine("(long cells were cut at 300 characters: --json gives them whole, or ask for less with substr() or json_extract())");
        return 0;
    }
}
