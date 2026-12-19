using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace Ctx;

/// <summary>Is .ctx/ still what the code says? The code is compared with what the last read saw, without reading it
/// again: git names the files that may have changed since the commit that was read, and only those are fingerprinted.
/// A .NET read takes seconds to minutes and may restore packages, so it is never started by a question: the answer
/// says what changed instead.</summary>
public static partial class Fresh
{
    public sealed record Stale(List<string> Changed, string? Version);

    [GeneratedRegex(@"\.(cs|vb|cshtml|razor|aspx|ascx|master|asmx|svc)$", RegexOptions.IgnoreCase)]
    private static partial Regex Source();
    // Files that shape the facts without being read as code: projects, solutions, build settings.
    [GeneratedRegex(@"(^|/)([^/]+\.(csproj|vbproj|fsproj|sln|slnx|props|targets)|global\.json|nuget\.config|packages\.config)$", RegexOptions.IgnoreCase)]
    private static partial Regex Project();
    [GeneratedRegex(@"(^|/)\.env(\.[^/]+)?$")]
    private static partial Regex Env();
    [GeneratedRegex(@"^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=", RegexOptions.Multiline)]
    private static partial Regex EnvName();

    static bool Skipped(string p) => p.Split('/').Any(x => x is "bin" or "obj" or "node_modules" or ".git" or ".ctx");

    /// <summary>A file the last read did not see that would change the facts if it were read.</summary>
    static bool Counts(string p) => !Skipped(p) && (Source().IsMatch(p) || Project().IsMatch(p) || Env().IsMatch(p));

    /// <summary>A file's fingerprint, null when it is not there. For a settings file only the names in it count, never its values.</summary>
    static string? Fingerprint(string root, string rel)
    {
        var abs = Path.Combine(root, rel);
        if (!File.Exists(abs)) return null;
        if (!Env().IsMatch(rel)) return Facts.FileHash(abs);
        var names = EnvName().Matches(File.ReadAllText(abs)).Select(m => m.Groups[1].Value);
        return "names:" + Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(string.Join('\n', names)))).ToLowerInvariant();
    }

    /// <summary>At index time: the fingerprints of the project and settings files the facts depend on, besides the files read.</summary>
    public static Dictionary<string, string> Watched(string root, IReadOnlyDictionary<string, string> read)
    {
        var paths = Listed(root).Where(p => !Skipped(p) && (Project().IsMatch(p) && !read.ContainsKey(p) || Env().IsMatch(p)))
            .Concat(Directory.EnumerateFiles(root, ".env*").Select(Path.GetFileName).OfType<string>()); // ignored by git, read all the same
        var watched = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var p in paths.Distinct())
            if (Fingerprint(root, p) is { } f) watched[p] = f;
        return new Dictionary<string, string>(watched, StringComparer.Ordinal);
    }

    /// <summary>At index time: the files that differed from the commit when they were read. git stops naming one once
    /// the edit is undone, so these are looked at again every time.</summary>
    public static List<string> Uncommitted(string root, string commit, IReadOnlyDictionary<string, string> read) =>
        commit.Length == 0 ? [] : Candidates(root, commit).Where(p => read.ContainsKey(p) || Counts(p)).Distinct().Order(StringComparer.Ordinal).ToList();

    /// <summary>What changed since the last read of this folder by this tool, or null when nothing did.</summary>
    /// <summary>True when the last read was made by this version of the .NET tool and no file it depends on changed since.</summary>
    public static bool UpToDate(string root, string version)
    {
        var path = Path.Combine(root, ".ctx", "store.db");
        if (!File.Exists(path)) return false;
        using (var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString()))
        {
            db.Open();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT value FROM meta WHERE key = 'engine'";
            if (cmd.ExecuteScalar() as string != "dotnet") return false;
        }
        return Check(root, version) == null;
    }

    public static Stale? Check(string root, string version)
    {
        var path = Path.Combine(root, ".ctx", "store.db");
        if (!File.Exists(path)) return null;
        var meta = new Dictionary<string, string>(StringComparer.Ordinal);
        var stored = new Dictionary<string, string>(StringComparer.Ordinal);
        using (var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString()))
        {
            db.Open();
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT key, value FROM meta";
                using var r = cmd.ExecuteReader();
                while (r.Read()) if (!r.IsDBNull(1)) meta[r.GetString(0)] = r.GetString(1);
            }
            if (meta.GetValueOrDefault("engine") != "dotnet") return null;
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT path, hash FROM files";
                using var r = cmd.ExecuteReader();
                while (r.Read()) stored[r.GetString(0)] = r.GetString(1);
            }
        }
        var watch = Json<Dictionary<string, string>>(meta.GetValueOrDefault("watched")) ?? [];
        var edited = Json<List<string>>(meta.GetValueOrDefault("uncommitted")) ?? [];
        var changed = new SortedSet<string>(StringComparer.Ordinal);
        // A settings file is compared by the names in it, whatever the reader kept for it.
        bool Differs(string p) => (!Env().IsMatch(p) && stored.TryGetValue(p, out var s) ? s : watch.GetValueOrDefault(p)) != Fingerprint(root, p);
        foreach (var p in watch.Keys) if (Differs(p)) changed.Add(p);
        foreach (var p in stored.Keys) if (!File.Exists(Path.Combine(root, p))) changed.Add(p);
        foreach (var p in Candidates(root, meta.GetValueOrDefault("snapshot") ?? "").Concat(edited))
            if (!changed.Contains(p) && (stored.ContainsKey(p) || watch.ContainsKey(p) || Counts(p)) && Differs(p)) changed.Add(p);
        var other = meta.GetValueOrDefault("pipeline_version") is var v && v != version ? v ?? "an older version" : null;
        return changed.Count == 0 && other == null ? null : new Stale([.. changed], other);
    }

    static T? Json<T>(string? text) where T : class
    {
        try { return text == null ? null : JsonSerializer.Deserialize<T>(text); } catch (JsonException) { return null; }
    }

    /// <summary>The files that may differ from the commit read last: changed since it, or not in git. Every file when git cannot say.</summary>
    static IEnumerable<string> Candidates(string root, string commit)
    {
        static IEnumerable<string> Split(string s) => s.Split('\0', StringSplitOptions.RemoveEmptyEntries);
        if (commit.Length > 0
            && Indexer.GitText(root, "-c", "core.quotepath=off", "diff", "--name-only", "-z", "--no-renames", "--relative", commit) is { } diff
            && Indexer.GitText(root, "-c", "core.quotepath=off", "ls-files", "-z", "--others", "--exclude-standard") is { } untracked)
            return Split(diff).Concat(Split(untracked)).ToList();
        return Listed(root);
    }

    static List<string> Listed(string root) =>
        Indexer.GitText(root, "-c", "core.quotepath=off", "ls-files", "-z", "--cached", "--others", "--exclude-standard") is { } listed
            ? [.. listed.Split('\0', StringSplitOptions.RemoveEmptyEntries)]
            : Directory.EnumerateFiles(root, "*", new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint })
                .Select(f => Path.GetRelativePath(root, f).Replace('\\', '/')).Where(p => !Skipped(p)).ToList();

    /// <summary>One line for a person: what changed, which of it is in this answer, and how to read it again.</summary>
    public static string Note(Stale s, IReadOnlyList<string> inAnswer)
    {
        const string again = "Run `contexus index` to read the code again.";
        var version = s.Version != null ? $"The last read was made by Contexus {s.Version}. " : "";
        if (s.Changed.Count == 0) return $"Note: {version}{again}";
        var shown = string.Join(", ", inAnswer.Take(3)) + (inAnswer.Count > 3 ? $" and {inAnswer.Count - 3} more" : "");
        var files = s.Changed.Count == 1 ? "1 file" : $"{s.Changed.Count} files";
        var what = s.Changed.Count == 1 && inAnswer.Count == 1 ? $"{inAnswer[0]}, which this answer uses, changed since the last read."
            : inAnswer.Count > 0 ? $"{files} changed since the last read, {inAnswer.Count} of them in this answer ({shown})."
            : $"{files} changed since the last read. None of them is in this answer, but anything new in them is missing from it too.";
        return $"Note: {version}{what} {again}";
    }

    public static JsonObject ToJson(Stale s, IReadOnlyList<string> inAnswer)
    {
        var o = new JsonObject { ["files"] = s.Changed.Count, ["in_this_answer"] = new JsonArray([.. inAnswer.Select(p => (JsonNode)JsonValue.Create(p))]) };
        if (s.Version != null) o["read_by_version"] = s.Version;
        o["read_again_with"] = "contexus index";
        return o;
    }
}
