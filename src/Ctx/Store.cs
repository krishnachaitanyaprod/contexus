using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Ctx;

/// <summary>
/// The facts as one SQLite file, .ctx/store.db. The tables are the ones the Rails engine writes
/// (meta, files, entities, edges, gaps), so a Rails store and a .NET store can be read by the same queries.
/// The file is rebuilt from the code, so it is ignored by git by default.
/// </summary>
public static class Store
{
    /// <summary>4: an edge's id no longer holds its line (Facts.StoredEdgeIds), and meta says what was installed beside the code.</summary>
    public const string SchemaVersion = "4";

    const string Schema = """
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE files (path TEXT PRIMARY KEY, hash TEXT NOT NULL, commit_sha TEXT NOT NULL);
        CREATE TABLE entities (
          id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
          file TEXT, line_start INT, line_end INT,
          provenance TEXT NOT NULL, commit_sha TEXT NOT NULL, file_hash TEXT,
          stale INT DEFAULT 0, attrs TEXT, content_hash TEXT
        );
        CREATE TABLE edges (
          id TEXT PRIMARY KEY, src TEXT NOT NULL REFERENCES entities(id), rel TEXT NOT NULL, dst TEXT NOT NULL,
          disc TEXT, attrs TEXT, provenance TEXT NOT NULL, origin TEXT, review INT DEFAULT 0,
          evidence_file TEXT, evidence_line INT, commit_sha TEXT NOT NULL, stale INT DEFAULT 0, content_hash TEXT
        );
        CREATE TABLE search (id TEXT PRIMARY KEY, words TEXT NOT NULL, context TEXT NOT NULL, role INT NOT NULL, line TEXT NOT NULL);
        CREATE TABLE gaps (
          id TEXT PRIMARY KEY, entity TEXT, reason TEXT, file TEXT, line INT, commit_sha TEXT,
          stale INT DEFAULT 0, attrs TEXT, content_hash TEXT
        );
        """;

    // Built once the rows are in: faster than keeping them up to date row by row.
    const string Indexes = """
        CREATE INDEX edges_src ON edges(src, rel);
        CREATE INDEX edges_dst ON edges(dst, rel);
        CREATE INDEX entities_kind ON entities(kind, name);
        """;

    static readonly JsonSerializerOptions Json = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    public static string Attrs(SortedDictionary<string, object?> attrs) =>
        JsonSerializer.Serialize(attrs.Where(kv => kv.Value != null).ToDictionary(kv => kv.Key, kv => kv.Value), Json);

    /// <summary>Writes a complete new store next to the old one, then swaps it in, so a reader never sees half a build.</summary>
    public static void Write(string path, Facts facts, IReadOnlyDictionary<string, string> meta, string commit)
    {
        // Each reading its own file, renamed into place when complete: a question asked meanwhile reads the last whole store.
        var tmp = $"{path}.tmp{Environment.ProcessId}";
        foreach (var f in new[] { tmp, tmp + "-journal" }) File.Delete(f);
        using (var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = tmp, Pooling = false }.ToString()))
        {
            db.Open();
            // A new file, swapped in only when complete: it needs no journal.
            Run(db, "PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;");
            Run(db, Schema);
            var stored = facts.StoredEdgeIds();
            using var tx = db.BeginTransaction();

            Insert(db, tx, "INSERT INTO meta(key, value) VALUES ($a, $b)",
                   meta.OrderBy(kv => kv.Key, StringComparer.Ordinal).Select(kv => new object?[] { kv.Key, kv.Value }));
            Insert(db, tx, "INSERT INTO files(path, hash, commit_sha) VALUES ($a, $b, $c)",
                   facts.Files.Select(kv => new object?[] { kv.Key, kv.Value, commit }));
            Insert(db, tx, """
                INSERT INTO entities(id, kind, name, file, line_start, line_end, provenance, commit_sha, file_hash, attrs, content_hash)
                VALUES ($a, $b, $c, $d, $e, $f, $g, $h, $i, $j, $k)
                """,
                facts.Entities.Values.OrderBy(e => e.Id, StringComparer.Ordinal).Select(e =>
                {
                    var attrs = Attrs(e.Attrs);
                    return new object?[]
                    {
                        e.Id, e.Kind, e.Name, e.File, e.LineStart, e.LineEnd, e.Provenance, commit,
                        e.File != null ? facts.Files.GetValueOrDefault(e.File) : null, attrs,
                        Facts.Sha(e.Kind, e.Name, e.File ?? "", e.LineStart?.ToString() ?? "", e.LineEnd?.ToString() ?? "", e.Provenance, attrs),
                    };
                }));
            Insert(db, tx, """
                INSERT INTO edges(id, src, rel, dst, disc, attrs, provenance, origin, evidence_file, evidence_line, commit_sha, content_hash)
                VALUES ($a, $b, $c, $d, $e, $f, $g, $h, $i, $j, $k, $l)
                """,
                facts.Edges.Values.OrderBy(e => e.Id, StringComparer.Ordinal).Select(e =>
                {
                    var attrs = Attrs(e.Attrs);
                    return new object?[]
                    {
                        stored[e.Id].Id, e.Src, e.Rel, e.Dst, stored[e.Id].Disc, attrs, e.Provenance, e.Origin, e.File, e.Line, commit,
                        Facts.Sha(e.File ?? "", e.Line?.ToString() ?? "", attrs),
                    };
                }));
            Insert(db, tx, """
                INSERT INTO gaps(id, entity, reason, file, line, commit_sha, attrs, content_hash)
                VALUES ($a, $b, $c, $d, $e, $f, $g, $h)
                """,
                facts.Gaps.Values.OrderBy(g => g.Id, StringComparer.Ordinal).Select(g =>
                {
                    var attrs = Attrs(g.Attrs);
                    return new object?[] { g.Id, g.Entity, g.Reason, g.File, g.Line, commit, attrs, Facts.Sha(g.Reason, attrs) };
                }));
            // What `find` reads: the words of each thing and of what surrounds it (see Search).
            Insert(db, tx, "INSERT INTO search(id, words, context, role, line) VALUES ($a, $b, $c, $d, $e)",
                   Search.Rows(facts).Select(r => new object?[] { r.Id, r.Words, r.Context, r.Role, r.Line }));
            using (var cmd = db.CreateCommand()) { cmd.Transaction = tx; cmd.CommandText = Indexes; cmd.ExecuteNonQuery(); }
            tx.Commit();
        }
        File.Move(tmp, path, overwrite: true);
    }

    static void Run(SqliteConnection db, string sql)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    static void Insert(SqliteConnection db, SqliteTransaction tx, string sql, IEnumerable<object?[]> rows)
    {
        using var cmd = db.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        var names = "abcdefghijkl";
        var count = sql.Count(c => c == '$');
        var ps = Enumerable.Range(0, count).Select(i => cmd.Parameters.Add(new SqliteParameter { ParameterName = "$" + names[i] })).ToArray();
        foreach (var row in rows)
        {
            for (var i = 0; i < count; i++) ps[i].Value = row[i] ?? DBNull.Value;
            cmd.ExecuteNonQuery();
        }
    }
}
