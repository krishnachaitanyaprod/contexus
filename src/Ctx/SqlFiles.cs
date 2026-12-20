using System.Text;
using System.Text.RegularExpressions;

namespace Ctx;

/// <summary>
/// .sql files read as text, with no database: tables, columns, keys and relations from CREATE and ALTER (migrations
/// in folder order), the tables that views, procedures, functions and triggers use, and the tables a script fills.
/// Strings, comments and data rows are blanked before anything is read, so no value in the SQL becomes a fact.
/// The same reader as the JavaScript version's (js/src/sql.ts).
///   db_table --relates_to--> db_table     db_procedure / db_view / db_trigger --reads_table / writes_table--> db_table
///   db_trigger --watches_table--> db_table      sql_script --writes_table--> db_table
/// </summary>
public static partial class SqlFiles
{
    const long MaxBytes = 16_000_000;

    record Column(string Name, string Type, bool Primary, bool NotNull, bool Unique);
    sealed class Table { public string Name = ""; public string? Schema; public List<Column> Columns = new(); public string File = ""; public int Line; public string Key => Schema != null ? $"{Schema}.{Name}" : Name; }
    sealed record Relation(string Table, List<string> Columns, string Parent, string? OnDelete, string? Constraint, string File, int Line)
    {
        public string Table { get; set; } = Table;
        public List<string> Columns { get; set; } = Columns;
        public string Parent { get; set; } = Parent;
    }
    public sealed record Use(string What, string Name, string? Op, string? Schema = null);
    sealed record Routine(string Kind, string Name, string File, int Line, List<Use> Uses, string? On = null, List<string>? Events = null, string? Runs = null);
    sealed class Schema
    {
        public Dictionary<string, Table> Tables = new(StringComparer.OrdinalIgnoreCase);
        public List<Relation> Relations = new();
        public List<Routine> Routines = new();
        public List<(string File, int Line, string Table, string Op)> Fills = new();
        public List<(string File, int Line, string Reason)> Gaps = new();
    }

    internal static readonly HashSet<string> DefaultSchemas = new(StringComparer.OrdinalIgnoreCase) { "dbo", "public", "main" };
    /// <summary>A table's key: meetings.Members when a schema is named, Members when not.</summary>
    static string KeyOf(string raw) { var (name, schema) = Name(raw); return schema != null ? $"{schema}.{name}" : name; }
    /// <summary>The table a name means here: the one of that key, or the only table of that name in any schema.</summary>
    static string Find(Schema s, string key)
    {
        if (s.Tables.ContainsKey(key) || key.Contains('.')) return key;
        var named = s.Tables.Values.Where(t => t.Name.Equals(key, StringComparison.OrdinalIgnoreCase)).ToList();
        return named.Count == 1 ? named[0].Key : key;
    }
    static readonly HashSet<string> NotTables = new(StringComparer.OrdinalIgnoreCase)
    {
        "select", "set", "where", "values", "dual", "openjson", "unnest", "lateral", "only", "if", "exists", "as", "on", "into", "table",
        "from", "join", "update", "using", "with",
        "sp_executesql", "inserted", "deleted", "new", "old", "excluded", "stdin", "stdout", "generate_series", "json_each",
        "jsonb_array_elements", "json_array_elements", "string_split", "jsonb_to_recordset", "json_table", "information_schema",
        "pg_catalog", "sys", "function", "procedure",
    };

    const string Ident = @"(?:\[[^\]]+\]|""[^""]+""|`[^`]+`|[A-Za-z_#@][\w$#@]*)";
    const string QName = Ident + @"(?:\s*\.\s*" + Ident + "){0,2}";

    public static void Read(string root, Facts facts)
    {
        var files = new List<(string File, string Text)>();
        foreach (var path in Order(Loader.FindFiles(root, f => f.EndsWith(".sql", StringComparison.OrdinalIgnoreCase)).Select(p => Infra.Rel(root, p))))
        {
            var full = Path.Combine(root, path);
            try
            {
                var size = new FileInfo(full).Length;
                if (size > MaxBytes) { facts.Gap("SQL file left out: too large to read (a data dump?)", null, path, null, $"{size / 1048576} MB"); continue; }
                files.Add((path, File.ReadAllText(full)));
                facts.Files[path] = Facts.FileHash(full);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { facts.Gap("SQL file not readable", null, path, 1, e.Message.Split('\n')[0]); }
        }
        if (files.Count > 0) Write(facts, Parse(files));
    }

    /// <summary>Migration files in the order they run: by folder, numbers compared as numbers. Down migrations are left out.</summary>
    public static IEnumerable<string> Order(IEnumerable<string> files) =>
        files.Where(f => !DownFile().IsMatch(f)).OrderBy(f => f, Comparer<string>.Create(Natural));

    static int Natural(string a, string b)
    {
        int i = 0, j = 0;
        while (i < a.Length && j < b.Length)
        {
            if (char.IsDigit(a[i]) && char.IsDigit(b[j]))
            {
                int si = i, sj = j;
                while (i < a.Length && char.IsDigit(a[i])) i++;
                while (j < b.Length && char.IsDigit(b[j])) j++;
                var x = a[si..i].TrimStart('0'); var y = b[sj..j].TrimStart('0');
                if (x.Length != y.Length) return x.Length - y.Length;
                var c = string.CompareOrdinal(x, y);
                if (c != 0) return c;
            }
            else
            {
                var c = char.ToLowerInvariant(a[i]).CompareTo(char.ToLowerInvariant(b[j]));
                if (c != 0) return c;
                i++; j++;
            }
        }
        return (a.Length - i) - (b.Length - j);
    }

    /// <summary>A name without quotes and without the default schema: [dbo].[Orders] -> Orders.</summary>
    public static (string Name, string? Schema) Name(string raw)
    {
        var parts = raw.Split('.').Select(p => p.Trim().Trim('[', ']', '"', '`')).Where(p => p.Length > 0).ToList();
        var name = parts.Count > 0 ? parts[^1] : "";
        var schema = parts.Count > 1 ? parts[^2] : null;
        return (name, schema != null && !DefaultSchemas.Contains(schema) ? schema : null);
    }

    /// <summary>The SQL with every string, comment and COPY data block turned into spaces; lines and offsets stay.</summary>
    public static string Blank(string text)
    {
        // Looked for outside comments: a Prisma warning that names `team_website` is not MySQL.
        var mysql = text.Contains("mysqldump", StringComparison.OrdinalIgnoreCase) || MySqlLike().IsMatch(SqlComments().Replace(text, " "));
        var o = text.ToCharArray();
        void Wipe(int from, int to) { for (var k = from; k < to && k < o.Length; k++) if (o[k] is not ('\n' or '\r')) o[k] = ' '; }
        int i = 0, n = text.Length;
        while (i < n)
        {
            var ch = text[i];
            var next = i + 1 < n ? text[i + 1] : '\0';
            if (ch == '-' && next == '-') { var end = text.IndexOf('\n', i); Wipe(i, end < 0 ? n : end); i = end < 0 ? n : end; continue; }
            if (ch == '#' && mysql && (i == 0 || text[i - 1] is '\n' or ' ')) { var end = text.IndexOf('\n', i); Wipe(i, end < 0 ? n : end); i = end < 0 ? n : end; continue; }
            if (ch == '/' && next == '*') { var end = text.IndexOf("*/", i + 2, StringComparison.Ordinal); var stop = end < 0 ? n : end + 2; Wipe(i, stop); i = stop; continue; }
            if (ch == '\'' || (ch == '"' && mysql))
            {
                var escapes = mysql || (i > 0 && text[i - 1] is 'E' or 'e' && (i < 2 || !char.IsLetterOrDigit(text[i - 2]) && text[i - 2] != '_'));
                var j = i + 1;
                for (; j < n; j++)
                {
                    if (escapes && text[j] == '\\') { j++; continue; }
                    if (text[j] == ch) { if (j + 1 < n && text[j + 1] == ch) { j++; continue; } break; }
                }
                Wipe(i + 1, j);
                i = j + 1;
                continue;
            }
            if ((ch is 'C' or 'c') && (i == 0 || text[i - 1] == '\n') && i + 4 < n && text.Substring(i, 4).Equals("copy", StringComparison.OrdinalIgnoreCase))
            {
                var head = CopyHead().Match(text.Substring(i, Math.Min(2000, n - i)));
                if (head.Success)
                {
                    var start = i + head.Length;
                    var end = text.IndexOf("\n\\.", start, StringComparison.Ordinal);
                    var stop = end < 0 ? n : end + 3;
                    Wipe(start, stop);
                    i = stop;
                    continue;
                }
            }
            i++;
        }
        return new string(o);
    }

    static Func<int, int> Lines(string text)
    {
        var starts = new List<int> { 0 };
        for (var i = 0; i < text.Length; i++) if (text[i] == '\n') starts.Add(i + 1);
        return at => { var k = starts.BinarySearch(at); return (k >= 0 ? k : ~k - 1) + 1; };
    }

    static (string Inner, int End)? Group(string text, int open)
    {
        var depth = 0;
        for (var i = open; i < text.Length; i++)
        {
            if (text[i] == '(') depth++;
            else if (text[i] == ')') { depth--; if (depth == 0) return (text[(open + 1)..i], i); }
        }
        return null;
    }

    static List<(string Text, int At)> Parts(string text)
    {
        var o = new List<(string, int)>();
        int depth = 0, start = 0;
        for (var i = 0; i <= text.Length; i++)
        {
            var ch = i < text.Length ? text[i] : ',';
            if (ch == '(') depth++;
            else if (ch == ')') depth--;
            else if (ch == ',' && depth == 0 || i == text.Length) { o.Add((text[start..i], start)); start = i + 1; }
        }
        return o.Where(p => p.Item1.Trim().Length > 0).ToList();
    }

    static string? OnDelete(string text)
    {
        var m = OnDeleteRule().Match(text);
        if (!m.Success) return null;
        var a = Regex.Replace(m.Groups[1].Value.ToLowerInvariant(), @"\s+", " ");
        return a switch { "cascade" => "Cascade", "set null" => "SetNull", "set default" => "SetDefault", "restrict" => "Restrict", _ => "NoAction" };
    }

    static List<string> IdList(string s) => s.Split(',').Select(x => Name(x.Trim().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "").Name).Where(x => x.Length > 0).ToList();

    static void Definitions(Table t, string body, int at, Func<int, int> line, Schema s, string file)
    {
        foreach (var (raw, pat) in Parts(body))
        {
            var text = raw.Trim();
            var where = line(at + pat + (raw.Length - raw.TrimStart().Length));
            var constraint = ConstraintHead().Match(text);
            var rest = constraint.Success ? text[constraint.Length..] : text;
            var cname = constraint.Success ? Name(constraint.Groups[1].Value).Name : null;
            var fk = ForeignKey().Match(rest);
            if (fk.Success) { s.Relations.Add(new Relation(t.Key, IdList(fk.Groups[1].Value), KeyOf(fk.Groups[2].Value), OnDelete(rest), cname, file, where)); continue; }
            var pk = PrimaryKeyList().Match(rest);
            if (pk.Success)
            {
                foreach (var c in IdList(pk.Groups[1].Value))
                {
                    var k = t.Columns.FindIndex(x => x.Name.Equals(c, StringComparison.OrdinalIgnoreCase));
                    if (k >= 0) t.Columns[k] = t.Columns[k] with { Primary = true };
                }
                continue;
            }
            if (constraint.Success || TableConstraint().IsMatch(rest)) continue;
            var m = ColumnDef().Match(text);
            if (!m.Success) continue;
            var name = Name(m.Groups[1].Value).Name;
            if (name.Equals("like", StringComparison.OrdinalIgnoreCase) || name.Equals("period", StringComparison.OrdinalIgnoreCase)) continue;
            var words = m.Groups[2].Value.Trim().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            var type = string.Join(' ', words.TakeWhile(w => !ColumnStop().IsMatch(w)));
            type = Regex.Replace(Regex.Replace(type.Replace("[", "").Replace("]", "").Replace("\"", "").Replace("`", ""), @"\s*\(\s*", "("), @"\s*\)", ")");
            if (type.Length > 40) type = type[..40];
            var col = new Column(name, type, PrimaryKeyWords().IsMatch(m.Groups[2].Value), NotNullWords().IsMatch(m.Groups[2].Value), UniqueWord().IsMatch(m.Groups[2].Value));
            var i = t.Columns.FindIndex(x => x.Name.Equals(name, StringComparison.OrdinalIgnoreCase));
            if (i >= 0) t.Columns[i] = col; else t.Columns.Add(col);
            var r = InlineReference().Match(m.Groups[2].Value);
            if (r.Success) s.Relations.Add(new Relation(t.Key, new List<string> { name }, KeyOf(r.Groups[1].Value), OnDelete(m.Groups[2].Value), cname, file, where));
        }
    }

    /// <summary>What a piece of SQL does to tables: reads, writes (with the kind of change) and procedures it calls.</summary>
    public static (List<Use> Uses, bool Dynamic) Uses(string text)
    {
        var ctes = new HashSet<string>(CteName().Matches(text).Select(m => Name(m.Groups[1].Value).Name), StringComparer.OrdinalIgnoreCase);
        var aliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        // The alias is looked at, not taken: in `INTO @ids FROM Orders o` the FROM must still be seen.
        foreach (Match m in AliasDef().Matches(text))
        {
            var alias = Name(m.Groups[2].Value).Name;
            if (!NotAlias().IsMatch(alias)) aliases[alias] = m.Groups[1].Value;
        }
        var o = new List<Use>();
        void Add(string what, string raw, string? op = null)
        {
            var (name, schema) = Name(raw);
            if (what != "calls" && aliases.TryGetValue(name, out var real) && !Name(real).Name.Equals(name, StringComparison.OrdinalIgnoreCase)) (name, schema) = Name(real);
            if (name.Length == 0 || NotTables.Contains(name) || (schema != null && NotTables.Contains(schema)) || ctes.Contains(name) || name[0] is '@' or '#' || char.IsDigit(name[0]) || name.Length > 128) return;
            // The database's own catalog: pg_stat_activity, sqlite_master.
            if (name.StartsWith("pg_", StringComparison.OrdinalIgnoreCase) || name.StartsWith("sqlite_", StringComparison.OrdinalIgnoreCase)) return;
            if (!o.Any(u => u.What == what && u.Name.Equals(name, StringComparison.OrdinalIgnoreCase))) o.Add(new Use(what, name, op, schema));
        }
        foreach (Match m in Statement().Matches(text))
        {
            var word = Regex.Replace(m.Groups[1].Value.ToLowerInvariant(), @"\s+", " ").Trim();
            var before = text[Math.Max(0, m.Index - 60)..m.Index];
            if (m.Groups[3].Success && !Regex.IsMatch(word, "^(insert|merge|replace)")) continue;
            if (word is "from" or "join")
            {
                if (InsideFunction().IsMatch(before) || DistinctFrom().IsMatch(before)) continue;
                Add("reads", m.Groups[2].Value);
            }
            else if (word.StartsWith("update", StringComparison.Ordinal))
            {
                if (UpdateAfter().IsMatch(before) || Regex.IsMatch(Name(m.Groups[2].Value).Name, "^(set|statistics)$", RegexOptions.IgnoreCase)) continue;
                Add("writes", m.Groups[2].Value, "update");
            }
            else if (word.StartsWith("delete", StringComparison.Ordinal)) { if (!ChangeAfter().IsMatch(before)) Add("writes", m.Groups[2].Value, "delete"); }
            else if (word.StartsWith("insert", StringComparison.Ordinal) || word.StartsWith("replace", StringComparison.Ordinal)) { if (!ChangeAfter().IsMatch(before)) Add("writes", m.Groups[2].Value, "insert"); }
            else if (word.StartsWith("merge", StringComparison.Ordinal)) Add("writes", m.Groups[2].Value, "merge");
            else if (word.StartsWith("truncate", StringComparison.Ordinal)) Add("writes", m.Groups[2].Value, "truncate");
            else if (word.StartsWith("exec", StringComparison.Ordinal) || word.StartsWith("call", StringComparison.Ordinal))
            {
                if (!Regex.IsMatch(Name(m.Groups[2].Value).Name, "^(sp_executesql|immediate)$", RegexOptions.IgnoreCase)) Add("calls", m.Groups[2].Value);
            }
        }
        // A table the SQL changes is not also listed as read: `DELETE d FROM Devices d` deletes, and that is what counts.
        o.RemoveAll(u => u.What == "reads" && o.Any(w => w.What == "writes" && w.Name.Equals(u.Name, StringComparison.OrdinalIgnoreCase)));
        return (o, DynamicSql().IsMatch(text));
    }

    static Schema Parse(List<(string File, string Text)> files)
    {
        var s = new Schema();
        foreach (var (file, raw) in files)
        {
            var text = Blank(raw);
            var line = Lines(text);
            var taken = new List<(int A, int B)>();
            var heads = RoutineHead().Matches(text).ToList();
            for (var k = 0; k < heads.Count; k++)
            {
                var h = heads[k];
                var kind = h.Groups[2].Value.ToLowerInvariant();
                var at = h.Index + h.Groups[1].Length;
                var (name, schema) = Name(h.Groups[3].Value);
                var headEnd = h.Index + h.Length;
                var isAlter = Regex.IsMatch(h.Value[h.Groups[1].Length..], @"^\s*alter\b", RegexOptions.IgnoreCase);
                if (kind == "table")
                {
                    if (isAlter || Regex.IsMatch(h.Value, @"\b(temp|temporary)\b", RegexOptions.IgnoreCase) || name.StartsWith('#')) continue;
                    var after = text[headEnd..Math.Min(text.Length, headEnd + 400)];
                    var open = Regex.Match(after, @"^\s*\(");
                    var key = schema != null ? $"{schema}.{name}" : name;
                    if (!s.Tables.TryGetValue(key, out var t)) s.Tables[key] = t = new Table { Name = name, Schema = schema, File = file, Line = line(at) };
                    if (open.Success)
                    {
                        var g = Group(text, headEnd + open.Length - 1);
                        if (g == null) { s.Gaps.Add((file, line(at), $"CREATE TABLE {name}: its column list was not closed")); continue; }
                        Definitions(t, g.Value.Inner, headEnd + open.Length, line, s, file);
                        taken.Add((at, g.Value.End));
                    }
                    else if (Regex.IsMatch(after, @"^\s*as\b", RegexOptions.IgnoreCase))
                    {
                        var semi = text.IndexOf(';', headEnd);
                        var reads = Uses(text[headEnd..(semi < 0 ? text.Length : semi)]).Uses.Where(u => u.What == "reads").ToList();
                        if (reads.Count > 0) s.Routines.Add(new Routine("view", $"{name} (made from a query)", file, line(at), reads));
                    }
                    continue;
                }
                var nextHead = k + 1 < heads.Count ? heads[k + 1].Index : text.Length;
                var end = nextHead;
                var go = GoLine().Match(text[headEnd..nextHead]);
                if (go.Success) end = headEnd + go.Index;
                var dollar = Regex.Match(text[headEnd..end], @"\$(\w*)\$");
                if (dollar.Success)
                {
                    var close = text.IndexOf(dollar.Value, headEnd + dollar.Index + dollar.Length, StringComparison.Ordinal);
                    if (close > 0) { var semi = text.IndexOf(';', close); end = Math.Min(nextHead, semi < 0 ? text.Length : semi + 1); }
                }
                if (kind == "view") { var semi = text.IndexOf(';', headEnd); if (semi >= 0 && semi < end) end = semi + 1; }
                var body = text[headEnd..end];
                taken.Add((at, end));
                if (kind == "trigger")
                {
                    var pg = PgTrigger().Match(body);
                    var ms = MsTrigger().Match(body);
                    var events = (pg.Success ? pg.Groups[2].Value : ms.Success ? ms.Groups[3].Value : "").ToLowerInvariant()
                        .Split(new[] { ",", " or " }, StringSplitOptions.RemoveEmptyEntries).Select(e => e.Trim().Split(' ')[0])
                        .Where(e => e is "insert" or "update" or "delete" or "truncate").ToList();
                    var on = pg.Success ? KeyOf(pg.Groups[3].Value) : ms.Success ? KeyOf(ms.Groups[1].Value) : null;
                    var runs = TriggerRuns().Match(body);
                    var own = Uses(body[((pg.Success ? pg : ms).Success ? (pg.Success ? pg : ms).Length : 0)..]);
                    s.Routines.Add(new Routine("trigger", name, file, line(at), own.Uses, on, events, runs.Success ? Name(runs.Groups[1].Value).Name : null));
                    if (on == null) s.Gaps.Add((file, line(at), $"trigger {name}: the table it watches was not found"));
                    continue;
                }
                var (uses, dynamic) = Uses(body);
                s.Routines.Add(new Routine(kind == "proc" ? "procedure" : kind, schema != null ? $"{schema}.{name}" : name, file, line(at), kind == "view" ? uses.Where(u => u.What == "reads").ToList() : uses));
                if (dynamic) s.Gaps.Add((file, line(at), $"{kind} {name} builds SQL while it runs: the tables that SQL uses are not known"));
            }

            var ends = StatementEnd().Matches(text).Select(m => (m.Index, m.Index + m.Length)).ToList();
            ends.Add((text.Length, text.Length));
            for (int k = 0, from = 0; k < ends.Count; from = ends[k].Item2, k++)
            {
                var st = text[from..ends[k].Index];
                var lead = st.Length - st.TrimStart().Length;
                if (taken.Any(x => from + lead >= x.A && from + lead < x.B)) continue;
                var body = st.Trim();
                var alter = AlterTable().Match(body);
                if (alter.Success) { AlterTable(s, Find(s, KeyOf(alter.Groups[1].Value)), alter.Groups[2].Value, file, line(from + lead), line, from + lead + body.IndexOf(alter.Groups[2].Value, StringComparison.Ordinal)); continue; }
                var rename = RenameTable().Match(body);
                if (rename.Success) { RenameTable(s, Find(s, KeyOf(rename.Groups[1].Value)), KeyOf(rename.Groups[2].Value)); continue; }
                var drop = DropTable().Match(body);
                if (drop.Success) { foreach (var x in drop.Groups[1].Value.Split(',')) DropTable(s, Find(s, KeyOf(x))); continue; }
                var fill = Fill().Match(body);
                if (fill.Success)
                {
                    var w = fill.Groups[1].Value.Trim().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)[0].ToLowerInvariant();
                    // The table an alias or a CTE stands for, as the statement's own uses say; COPY names its table itself.
                    var table = w == "copy" ? KeyOf(fill.Groups[2].Value) : Uses(body).Uses.FirstOrDefault(u => u.What == "writes") is { } wu ? (wu.Schema != null ? $"{wu.Schema}.{wu.Name}" : wu.Name) : null;
                    if (table != null && table.Length > 0 && table[0] is not ('@' or '#') && !Regex.IsMatch(table, "^(set|only)$", RegexOptions.IgnoreCase))
                        s.Fills.Add((file, line(from + lead), table, w is "copy" or "replace" ? "insert" : w));
                }
            }
        }
        return s;
    }

    static void AlterTable(Schema s, string name, string actions, string file, int at, Func<int, int> line, int offset)
    {
        if (!s.Tables.TryGetValue(name, out var t)) { var (bare, schema) = Name(name); s.Tables[name] = t = new Table { Name = bare, Schema = schema, File = file, Line = at }; }
        var to = RenameTo().Match(actions.Trim());
        if (to.Success) { RenameTable(s, name, KeyOf(to.Groups[1].Value)); return; }
        foreach (var (raw, pat) in Parts(actions))
        {
            var a = Regex.Replace(raw.Trim(), @"^with\s+(no)?check\s+", "", RegexOptions.IgnoreCase);
            var where = offset + pat;
            var add = AddHead().Match(a);
            if (add.Success) { Definitions(t, Regex.Replace(a[add.Length..], @"^\(([\s\S]*)\)$", "$1"), where + add.Length, line, s, file); continue; }
            var dropCol = DropColumn().Match(a);
            if (dropCol.Success && !Regex.IsMatch(a, @"^drop\s+(constraint|index|key|primary|foreign)\b", RegexOptions.IgnoreCase))
            {
                var c = Name(dropCol.Groups[1].Value).Name;
                t.Columns.RemoveAll(x => x.Name.Equals(c, StringComparison.OrdinalIgnoreCase));
                s.Relations.RemoveAll(r => r.Table.Equals(name, StringComparison.OrdinalIgnoreCase) && r.Columns.Count == 1 && r.Columns[0].Equals(c, StringComparison.OrdinalIgnoreCase));
                continue;
            }
            var dropFk = DropConstraint().Match(a);
            if (dropFk.Success) { var c = Name(dropFk.Groups[1].Value).Name; s.Relations.RemoveAll(r => r.Table.Equals(name, StringComparison.OrdinalIgnoreCase) && string.Equals(r.Constraint, c, StringComparison.OrdinalIgnoreCase)); continue; }
            var ren = RenameColumn().Match(a);
            if (ren.Success)
            {
                var from = Name(ren.Groups[1].Value).Name; var into = Name(ren.Groups[2].Value).Name;
                for (var i = 0; i < t.Columns.Count; i++) if (t.Columns[i].Name.Equals(from, StringComparison.OrdinalIgnoreCase)) t.Columns[i] = t.Columns[i] with { Name = into };
                foreach (var r in s.Relations.Where(r => r.Table.Equals(name, StringComparison.OrdinalIgnoreCase))) r.Columns = r.Columns.Select(c => c.Equals(from, StringComparison.OrdinalIgnoreCase) ? into : c).ToList();
                continue;
            }
            var type = AlterColumnType().Match(a);
            if (type.Success && !Regex.IsMatch(type.Groups[2].Value.Trim(), @"^(set|drop|add)\b", RegexOptions.IgnoreCase))
            {
                var k = t.Columns.FindIndex(x => x.Name.Equals(Name(type.Groups[1].Value).Name, StringComparison.OrdinalIgnoreCase));
                var words = type.Groups[2].Value.Trim().Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).TakeWhile(w => !ColumnStop().IsMatch(w) && !w.Equals("using", StringComparison.OrdinalIgnoreCase)).ToList();
                if (k >= 0 && words.Count > 0) t.Columns[k] = t.Columns[k] with { Type = string.Join(' ', words).Replace("[", "").Replace("]", "").Replace("\"", "") };
                continue;
            }
            var change = ChangeColumn().Match(a);
            if (change.Success)
            {
                t.Columns.RemoveAll(x => x.Name.Equals(Name(change.Groups[1].Value).Name, StringComparison.OrdinalIgnoreCase));
                Definitions(t, change.Groups[2].Value, where, line, s, file);
            }
        }
    }

    static void RenameTable(Schema s, string from, string to)
    {
        if (!s.Tables.Remove(from, out var t)) return;
        // ALTER TABLE meetings.A RENAME TO B keeps the schema.
        var (name, schema) = Name(to);
        (t.Name, t.Schema) = (name, schema ?? t.Schema);
        to = t.Key;
        s.Tables[to] = t;
        foreach (var r in s.Relations)
        {
            if (r.Table.Equals(from, StringComparison.OrdinalIgnoreCase)) r.Table = to;
            if (r.Parent.Equals(from, StringComparison.OrdinalIgnoreCase)) r.Parent = to;
        }
    }

    static void DropTable(Schema s, string name)
    {
        s.Tables.Remove(name);
        s.Relations.RemoveAll(r => r.Table.Equals(name, StringComparison.OrdinalIgnoreCase) || r.Parent.Equals(name, StringComparison.OrdinalIgnoreCase));
    }

    static void Write(Facts facts, Schema s)
    {
        Entity Table(string key, string? file = null, int? line = null)
        {
            var (name, schema) = Name(key);
            var e = facts.Entity($"db:table:{key.ToLowerInvariant()}", "db_table", name, file, line);
            if (schema != null) e.Attrs["schema"] = schema;
            return e;
        }
        // A reference that names no schema, from a table in one: a table of that name in the same schema, when there is one.
        string Near(string key, string from) => !key.Contains('.') && Name(from).Schema is { } sc && s.Tables.ContainsKey($"{sc}.{key}") ? $"{sc}.{key}" : Find(s, key);
        foreach (var t in s.Tables.Values)
        {
            var e = Table(t.Key, t.File, t.Line);
            if (t.Schema != null) e.Attrs["schema"] = t.Schema;
            if (!e.Attrs.ContainsKey("columns") && t.Columns.Count > 0)
                e.Attrs["columns"] = t.Columns.Select(c => string.Join(' ', new[] { c.Name, c.Type, c.Primary ? "primary key" : "", c.NotNull && !c.Primary ? "not null" : "", c.Unique ? "unique" : "" }.Where(x => x.Length > 0))).ToList();
        }
        var related = new HashSet<string>(facts.Edges.Values.Where(e => e.Rel == "relates_to").Select(e => $"{e.Src}>{e.Dst}"), StringComparer.Ordinal);
        foreach (var r in s.Relations)
        {
            var src = Table(r.Table).Id; var dst = Table(Near(r.Parent, r.Table)).Id;
            if (!related.Add($"{src}>{dst}")) continue;
            var e = facts.Edge(src, "relates_to", dst, r.File, r.Line);
            e.Attrs["via"] = "SQL";
            e.Attrs["property"] = string.Join(", ", r.Columns);
            e.Attrs["kind"] = "one";
            if (r.OnDelete != null) e.Attrs["on_delete"] = r.OnDelete;
        }
        foreach (var r in s.Routines)
        {
            var (kind, id) = r.Kind switch
            {
                "view" => ("db_view", $"db:view:{r.Name.ToLowerInvariant()}"),
                "trigger" => ("db_trigger", $"db:trigger:{r.Name.ToLowerInvariant()}"),
                _ => ("db_procedure", $"db:procedure:{r.Name.ToLowerInvariant()}"),
            };
            var e = facts.Entity(id, kind, r.Name, r.File, r.Line);
            if (r.Kind == "function") e.Attrs["function"] = true;
            foreach (var u in r.Uses)
            {
                if (u.What == "calls") { facts.Edge(e.Id, "calls_procedure", facts.Entity($"db:procedure:{u.Name.ToLowerInvariant()}", "db_procedure", u.Name).Id, r.File, r.Line).Attrs["via"] = "SQL"; continue; }
                var g = facts.Edge(e.Id, u.What == "writes" ? "writes_table" : "reads_table", Table(Find(s, u.Schema != null ? $"{u.Schema}.{u.Name}" : u.Name)).Id, r.File, r.Line);
                g.Attrs["via"] = "SQL";
                if (u.Op != null) g.Attrs["op"] = u.Op;
            }
            if (r.Kind == "trigger" && r.On != null)
            {
                e.Attrs["on"] = r.On;
                if (r.Events is { Count: > 0 }) e.Attrs["events"] = r.Events;
                var w = facts.Edge(e.Id, "watches_table", Table(Find(s, r.On)).Id, r.File, r.Line);
                w.Attrs["via"] = "SQL";
                if (r.Events is { Count: > 0 }) w.Attrs["events"] = r.Events;
                if (r.Runs != null) facts.Edge(e.Id, "calls_procedure", facts.Entity($"db:procedure:{r.Runs.ToLowerInvariant()}", "db_procedure", r.Runs).Id, r.File, r.Line).Attrs["via"] = "SQL";
            }
        }
        foreach (var (file, line, table, op) in s.Fills)
        {
            if (!file.EndsWith(".sql", StringComparison.OrdinalIgnoreCase)) continue;
            var script = facts.Entity($"sql:script:{file}", "sql_script", Path.GetFileName(file), file, 1);
            var g = facts.Edge(script.Id, "writes_table", Table(Find(s, table)).Id, file, line);
            g.Attrs["via"] = "SQL script";
            g.Attrs["op"] = op;
        }
        foreach (var (file, line, reason) in s.Gaps) facts.Gap(reason, null, file, line);
        Views(facts);
    }

    /// <summary>A view read as if it were a table (`FROM CipherView`, in SQL or in the code): the reads go to the view.</summary>
    /// <summary>
    /// Tables are keyed by their schema when one is named. A name found in one schema only is one table, whether a use
    /// names the schema or not (ordering.Orders and Orders). A name found in two schemas is two tables, each called by
    /// its schema (meetings.Members), and a use that names no schema is kept apart and said to be not known.
    /// </summary>
    public static void Unify(Facts facts)
    {
        static string SchemaOf(Entity e) => e.Attrs.GetValueOrDefault("schema") as string ?? e.Id["db:table:".Length..e.Id.LastIndexOf('.')];
        var into = new Dictionary<string, string>(StringComparer.Ordinal); // a qualified id -> the one table of its name
        foreach (var g in facts.Entities.Values.Where(e => e.Kind == "db_table").GroupBy(e => e.Name.ToLowerInvariant()).ToList())
        {
            var bareId = $"db:table:{g.Key}";
            var qualified = g.Where(e => e.Id != bareId).OrderBy(e => e.Id, StringComparer.Ordinal).ToList();
            if (qualified.Count == 0) continue;
            var schemas = qualified.Select(SchemaOf).Distinct(StringComparer.OrdinalIgnoreCase).Order(StringComparer.OrdinalIgnoreCase).ToList();
            if (schemas.Count == 1) { foreach (var q in qualified) into[q.Id] = bareId; continue; }
            foreach (var q in qualified)
            {
                var named = new Entity { Id = q.Id, Kind = q.Kind, Name = $"{SchemaOf(q)}.{q.Name}", File = q.File, LineStart = q.LineStart, LineEnd = q.LineEnd, Provenance = q.Provenance };
                foreach (var (k, v) in q.Attrs) named.Attrs[k] = v;
                facts.Entities[q.Id] = named;
            }
            if (!facts.Entities.TryGetValue(bareId, out var bare)) continue;
            bare.Attrs["schemas"] = schemas;
            facts.Gap("table named without its schema, and there is a table of that name in more than one schema", bareId, bare.File, bare.LineStart,
                $"{bare.Name} is in {string.Join(" and ", schemas)}: which one this code uses was not worked out");
        }
        if (into.Count == 0) return;
        foreach (var (from, to) in into)
        {
            var q = facts.Entities[from];
            var one = facts.Entity(to, "db_table", q.Name, q.File, q.LineStart, q.LineEnd, q.Provenance);
            if (one.File == null) (one.File, one.LineStart, one.LineEnd) = (q.File, q.LineStart, q.LineEnd);
            if (q.Provenance == "parsed") one.Provenance = "parsed";
            foreach (var (k, v) in q.Attrs)
            {
                if (k == "columns" && one.Attrs.GetValueOrDefault(k) is List<string> have && v is List<string> more)
                    one.Attrs[k] = have.Concat(more.Where(c => !have.Any(h => h.Split(' ')[0].Equals(c.Split(' ')[0], StringComparison.OrdinalIgnoreCase)))).ToList();
                else one.Attrs.TryAdd(k, v);
            }
            facts.Entities.Remove(from);
        }
        foreach (var e in facts.Edges.Values.Where(e => into.ContainsKey(e.Src) || into.ContainsKey(e.Dst)).ToList())
        {
            facts.Edges.Remove(e.Id);
            var moved = facts.Edge(into.GetValueOrDefault(e.Src, e.Src), e.Rel, into.GetValueOrDefault(e.Dst, e.Dst), e.File, e.Line, e.Provenance, e.Origin);
            foreach (var (k, v) in e.Attrs) moved.Attrs.TryAdd(k, v);
        }
        foreach (var g in facts.Gaps.Values.Where(g => g.Entity != null && into.ContainsKey(g.Entity)).ToList())
        {
            facts.Gaps.Remove(g.Id);
            var moved = facts.Gap(g.Reason, into[g.Entity!], g.File, g.Line, g.Attrs.GetValueOrDefault("detail") as string);
            foreach (var (k, v) in g.Attrs) moved.Attrs.TryAdd(k, v);
        }
    }

    /// <summary>A procedure named after a type (Cipher_DeleteById) counts only when a .sql file defines it.</summary>
    public static void Prune(Facts facts)
    {
        var dropped = new HashSet<string>(StringComparer.Ordinal);
        foreach (var e in facts.Edges.Values.Where(e => e.Attrs.ContainsKey("named_after") && facts.Entities.TryGetValue(e.Dst, out var p) && p.File == null).ToList())
        {
            facts.Edges.Remove(e.Id);
            dropped.Add(e.Dst);
        }
        foreach (var id in dropped.Where(id => !facts.Edges.Values.Any(e => e.Src == id || e.Dst == id))) facts.Entities.Remove(id);
    }

    public static void Views(Facts facts)
    {
        var views = facts.Entities.Values.Where(e => e.Kind == "db_view").GroupBy(e => e.Name.ToLowerInvariant()).ToDictionary(g => g.Key, g => g.First().Id);
        if (views.Count == 0) return;
        foreach (var t in facts.Entities.Values.Where(e => e.Kind == "db_table" && e.File == null && views.ContainsKey(e.Name.ToLowerInvariant())).ToList())
        {
            var view = views[t.Name.ToLowerInvariant()];
            foreach (var g in facts.Edges.Values.Where(g => g.Src == t.Id || g.Dst == t.Id).ToList())
            {
                facts.Edges.Remove(g.Id);
                var moved = facts.Edge(g.Src == t.Id ? view : g.Src, g.Rel, g.Dst == t.Id ? view : g.Dst, g.File, g.Line, g.Provenance, g.Origin);
                foreach (var (k, v) in g.Attrs) moved.Attrs[k] = v;
            }
            facts.Entities.Remove(t.Id);
        }
    }

    [GeneratedRegex(@"(^|[/._-])(down|rollback|revert|undo)([/._-][^/]*)?\.sql$|(^|/)down/", RegexOptions.IgnoreCase)]
    private static partial Regex DownFile();
    [GeneratedRegex(@"`\w+`|\bENGINE\s*=|\bAUTO_INCREMENT\b", RegexOptions.IgnoreCase)]
    private static partial Regex MySqlLike();
    [GeneratedRegex(@"/\*[\s\S]*?\*/|--[^\n]*")]
    private static partial Regex SqlComments();
    [GeneratedRegex(@"^copy\s+[^;]*?\bfrom\s+stdin[^;]*;", RegexOptions.IgnoreCase)]
    private static partial Regex CopyHead();
    [GeneratedRegex(@"\bon\s+delete\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)", RegexOptions.IgnoreCase)]
    private static partial Regex OnDeleteRule();
    [GeneratedRegex(@"^constraint\s+(\S+)\s+", RegexOptions.IgnoreCase)]
    private static partial Regex ConstraintHead();
    [GeneratedRegex(@"^foreign\s+key\s*(?:" + Ident + @"\s*)?\(([^)]*)\)\s*references\s+(" + QName + ")", RegexOptions.IgnoreCase)]
    private static partial Regex ForeignKey();
    [GeneratedRegex(@"^primary\s+key\s*(?:clustered|nonclustered)?\s*\(([^)]*)\)", RegexOptions.IgnoreCase)]
    private static partial Regex PrimaryKeyList();
    [GeneratedRegex(@"^(constraint|unique|check|key|index|fulltext|spatial|exclude|period|primary)\b", RegexOptions.IgnoreCase)]
    private static partial Regex TableConstraint();
    [GeneratedRegex(@"^(" + Ident + @")\s*(.*)$", RegexOptions.Singleline)]
    private static partial Regex ColumnDef();
    [GeneratedRegex(@"^(constraint|not|null|default|primary|unique|references|check|generated|identity|collate|auto_increment|autoincrement|comment|on|character|charset|as|sparse|rowguidcol|filestream|masked|encrypted|unsigned|zerofill)\b", RegexOptions.IgnoreCase)]
    private static partial Regex ColumnStop();
    [GeneratedRegex(@"\bprimary\s+key\b", RegexOptions.IgnoreCase)]
    private static partial Regex PrimaryKeyWords();
    [GeneratedRegex(@"\bnot\s+null\b", RegexOptions.IgnoreCase)]
    private static partial Regex NotNullWords();
    [GeneratedRegex(@"\bunique\b", RegexOptions.IgnoreCase)]
    private static partial Regex UniqueWord();
    [GeneratedRegex(@"\breferences\s+(" + QName + ")", RegexOptions.IgnoreCase)]
    private static partial Regex InlineReference();
    [GeneratedRegex(@"(?:\bwith(?:\s+recursive)?|,)\s*(" + Ident + @")\s*(?:\([^)]*\)\s*)?as\s*(?:not\s+)?(?:materialized\s*)?\(", RegexOptions.IgnoreCase)]
    private static partial Regex CteName();
    [GeneratedRegex(@"\b(?:from|join|update|into)\s+(" + QName + @")(?=\s+(?:as\s+)?(" + Ident + "))", RegexOptions.IgnoreCase)]
    private static partial Regex AliasDef();
    [GeneratedRegex(@"^(where|on|set|inner|left|right|full|cross|join|group|order|limit|values|select|using|with|returning|output|when|union|having|window|default|as|natural|outer|for|lateral|offset|fetch|from|into|apply|pivot|unpivot|tablesample|go|begin|end|declare|if|else|insert|update|delete|merge|exec|execute|option|except|intersect|top)$", RegexOptions.IgnoreCase)]
    private static partial Regex NotAlias();
    [GeneratedRegex(@"\b(insert\s+(?:ignore\s+)?(?:into\s+)?|replace\s+into\s+|merge\s+(?:into\s+)?|update\s+(?:only\s+)?|delete\s+(?:from\s+)?|truncate\s+(?:table\s+)?|from\s+|join\s+|exec(?:ute)?\s+|call\s+)(" + QName + @")(\s*\()?", RegexOptions.IgnoreCase)]
    private static partial Regex Statement();
    [GeneratedRegex(@"(extract|substring|trim|overlay|position)\s*\([^()]*$", RegexOptions.IgnoreCase)]
    private static partial Regex InsideFunction();
    [GeneratedRegex(@"\bdistinct\s*$", RegexOptions.IgnoreCase)]
    private static partial Regex DistinctFrom();
    [GeneratedRegex(@"\b(on|for|do|key|or|before|after|of)[ \t]*$", RegexOptions.IgnoreCase)]
    private static partial Regex UpdateAfter();
    [GeneratedRegex(@"\b(on|for|or|before|after|instead\s+of)[ \t]*$", RegexOptions.IgnoreCase)]
    private static partial Regex ChangeAfter();
    [GeneratedRegex(@"\bexec(?:ute)?\s*\(?\s*N?'|\bexec(?:ute)?\s*\(\s*@|\bsp_executesql\b|\bexecute\s+(?:immediate\s+)?format\s*\(|\bexecute\s+(?!function|procedure)[a-z_]\w*\s*(?:;|using|\|\|)", RegexOptions.IgnoreCase)]
    private static partial Regex DynamicSql();
    [GeneratedRegex(@"(^|\n)[ \t]*(?:create|alter)\s+(?:or\s+(?:replace|alter)\s+)?(?:definer\s*=\s*\S+\s+)?(?:(?:temp|temporary|materialized|recursive|secure|unlogged|global|local|algorithm\s*=\s*\w+|sql\s+security\s+\w+|constraint)\s+)*(table|view|procedure|proc|function|trigger)\s+(?:if\s+not\s+exists\s+)?(" + QName + ")", RegexOptions.IgnoreCase)]
    private static partial Regex RoutineHead();
    [GeneratedRegex(@"\n[ \t]*go[ \t]*(\r?\n|$)", RegexOptions.IgnoreCase)]
    private static partial Regex GoLine();
    [GeneratedRegex(@"^\s*(before|after|instead\s+of)\s+([\w\s]+?)\s+on\s+(" + QName + ")", RegexOptions.IgnoreCase)]
    private static partial Regex PgTrigger();
    [GeneratedRegex(@"^\s*on\s+(" + QName + @")\s+(?:with\s+\w+\s+)?(after|for|instead\s+of)\s+([\w\s,]+?)\s+(?:not\s+for\s+replication\s+)?as\b", RegexOptions.IgnoreCase)]
    private static partial Regex MsTrigger();
    [GeneratedRegex(@"\bexecute\s+(?:function|procedure)\s+(" + QName + @")\s*\(", RegexOptions.IgnoreCase)]
    private static partial Regex TriggerRuns();
    [GeneratedRegex(@";|\n[ \t]*go[ \t]*(?=\r?\n|$)", RegexOptions.IgnoreCase)]
    private static partial Regex StatementEnd();
    [GeneratedRegex(@"^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(" + QName + @")\s+([\s\S]*)$", RegexOptions.IgnoreCase)]
    private static partial Regex AlterTable();
    [GeneratedRegex(@"^rename\s+table\s+(" + QName + @")\s+to\s+(" + QName + ")", RegexOptions.IgnoreCase)]
    private static partial Regex RenameTable();
    [GeneratedRegex(@"^drop\s+table\s+(?:if\s+exists\s+)?(" + QName + @"(?:\s*,\s*" + QName + ")*)", RegexOptions.IgnoreCase)]
    private static partial Regex DropTable();
    [GeneratedRegex(@"^(insert\s+(?:ignore\s+)?(?:into\s+)?|replace\s+into\s+|copy\s+|update\s+|delete\s+(?:from\s+)?|merge\s+(?:into\s+)?|truncate\s+(?:table\s+)?)(" + QName + ")", RegexOptions.IgnoreCase)]
    private static partial Regex Fill();
    [GeneratedRegex(@"^rename\s+to\s+(" + QName + ")", RegexOptions.IgnoreCase)]
    private static partial Regex RenameTo();
    [GeneratedRegex(@"^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?", RegexOptions.IgnoreCase)]
    private static partial Regex AddHead();
    [GeneratedRegex(@"^drop\s+(?:column\s+)?(?:if\s+exists\s+)?(" + Ident + ")", RegexOptions.IgnoreCase)]
    private static partial Regex DropColumn();
    [GeneratedRegex(@"^drop\s+(?:constraint|foreign\s+key)\s+(?:if\s+exists\s+)?(" + Ident + ")", RegexOptions.IgnoreCase)]
    private static partial Regex DropConstraint();
    [GeneratedRegex(@"^rename\s+(?:column\s+)?(" + Ident + @")\s+to\s+(" + Ident + ")", RegexOptions.IgnoreCase)]
    private static partial Regex RenameColumn();
    [GeneratedRegex(@"^(?:alter|modify)\s+(?:column\s+)?(" + Ident + @")\s+(?:set\s+data\s+)?(?:type\s+)?([\s\S]*)$", RegexOptions.IgnoreCase)]
    private static partial Regex AlterColumnType();
    [GeneratedRegex(@"^change\s+(?:column\s+)?(" + Ident + @")\s+([\s\S]*)$", RegexOptions.IgnoreCase)]
    private static partial Regex ChangeColumn();
}
