using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Ctx;

/// <summary>A place where the service that answers a question may be.</summary>
/// <param name="Where">What to give `contexus link`: a folder, written from the repository.</param>
/// <param name="Serves">How many of the question's calls the folder's own context serves; 0 when only its name or a
/// deployment file points to it.</param>
public sealed record Suggestion(string Where, string Why, int Serves);

/// <summary>One question for the user: the calls to one place that nothing in the repository answers.</summary>
/// <param name="Target">What `contexus link --external` takes to say the place is outside the system: a host, a
/// gRPC or WCF service, "messages", "queues", or "no-host" for HTTP calls whose host is not in the code.</param>
public sealed record OpenTarget(string Kind, string Target, string Label, List<Door> Calls, List<Suggestion> Suggestions);

/// <summary>
/// The calls of a repository that nothing in it answers, as questions: where is the service that answers them?
/// `index` writes the calls to .ctx/cache/outside.json, `link` the ones the listed services answered to
/// .ctx/cache/linked.json, and `link --external` the places outside the system to .ctx/services.txt. What is
/// left is open. Nothing here asks: the person at a terminal (`link`) or the agent in front of the user does.
/// </summary>
public static class Outside
{
    public const string CalledName = "outside.json";
    public const string LinkedName = "linked.json";

    /// <summary>One call, by what it calls and which member calls it: not by its line, which moves when the file is edited.</summary>
    internal static string Key(Door d) => $"{d.Kind}\t{d.Key}\t{d.Host}\t{d.File}\t{d.Member}";

    public static void Write(string outDir, List<Door> calls)
    {
        var cache = Path.Combine(outDir, "cache");
        Directory.CreateDirectory(cache);
        File.WriteAllText(Path.Combine(cache, ".gitignore"), "*\n");
        File.WriteAllText(Path.Combine(cache, CalledName), BoundaryFile.Json(calls));
    }

    internal static void WriteLinked(string outDir, IEnumerable<Door> answered)
    {
        var cache = Path.Combine(outDir, "cache");
        Directory.CreateDirectory(cache);
        File.WriteAllText(Path.Combine(cache, ".gitignore"), "*\n");
        File.WriteAllText(Path.Combine(cache, LinkedName), JsonSerializer.Serialize(answered.Select(Key).Distinct().Order(StringComparer.Ordinal)));
    }

    static HashSet<string> Linked(string ctx)
    {
        var path = Path.Combine(ctx, "cache", LinkedName);
        try { return File.Exists(path) ? JsonSerializer.Deserialize<List<string>>(File.ReadAllText(path))?.ToHashSet(StringComparer.Ordinal) ?? [] : []; }
        catch (JsonException) { return []; }
    }

    /// <summary>The calls nothing in the repository answers, as `index` found them.</summary>
    public static List<Door> Called(string root)
    {
        var ctx = Path.Combine(root, ".ctx");
        var cached = Path.Combine(ctx, "cache", CalledName);
        var own = Path.Combine(ctx, BoundaryFile.Name);
        try
        {
            if (File.Exists(cached)) return BoundaryFile.Parse(File.ReadAllText(cached)).Where(d => d.Dir == "calls").ToList();
            // Indexed by an earlier version: the calls no route or handler of the repository answers.
            if (File.Exists(own)) return Linker.NotServedHere(BoundaryFile.Parse(File.ReadAllText(own)));
        }
        catch (JsonException) { }
        return [];
    }

    /// <summary>Services are listed, but `link` has not matched them with the calls `index` found last: some open
    /// places may be answered by them already.</summary>
    public static bool Unmatched(string root)
    {
        var cache = Path.Combine(Path.GetFullPath(root), ".ctx", "cache");
        if (Linker.Listed(root) == 0) return false;
        var linked = new FileInfo(Path.Combine(cache, LinkedName));
        var called = new FileInfo(Path.Combine(cache, CalledName));
        return !linked.Exists || (called.Exists && linked.LastWriteTimeUtc < called.LastWriteTimeUtc);
    }

    public const string RunLinkFirst = "Services are listed in .ctx/services.txt but not matched since the last index: run contexus link, and what they answer is no longer open.";

    /// <summary>The questions still open: not answered by a service listed at the last `link`, not outside the system.</summary>
    public static List<OpenTarget> Open(string root)
    {
        root = Path.GetFullPath(root);
        var ctx = Path.Combine(root, ".ctx");
        var linked = Linked(ctx);
        var external = Linker.Externals(ctx);
        var open = Called(root).Where(c => !linked.Contains(Key(c))).GroupBy(Group)
            .Where(g => !external.Contains(g.Key.Target))
            .Select(g => new OpenTarget(g.Key.Kind, g.Key.Target, Label(g.Key.Kind, g.Key.Target),
                                        g.DistinctBy(Key).OrderBy(c => c.File, StringComparer.Ordinal).ThenBy(c => c.Line).ToList(), []))
            .OrderBy(q => Order(q.Kind)).ThenByDescending(q => q.Calls.Count).ThenBy(q => q.Target, StringComparer.Ordinal).ToList();
        Suggest(root, open);
        return open;
    }

    /// <summary>What `--external` names for a call: its host, its service, "messages" or "queues".</summary>
    internal static string TargetOf(Door d) => Group(d).Target;

    static (string Kind, string Target) Group(Door d) => d.Kind switch
    {
        "http" => ("http", d.Host is { Length: > 0 } host ? host.ToLowerInvariant() : "no-host"),
        "grpc" or "wcf" => (d.Kind, d.Key),
        "queue" => ("queue", "queues"),
        _ => ("message", "messages"),
    };

    static int Order(string kind) => kind switch { "http" => 0, "grpc" => 1, "wcf" => 2, "message" => 3, _ => 4 };

    static string Label(string kind, string target) => (kind, target) switch
    {
        ("http", "no-host") => "HTTP calls whose host is not in the code",
        ("http", _) => $"HTTP calls to host `{target}`",
        ("grpc", _) => $"gRPC service `{target}`",
        ("wcf", _) => $"WCF service `{target}`",
        ("message", _) => "Messages published that nothing here consumes",
        _ => "Queues and topics written that nothing here reads",
    };

    /// <summary>What a call is, in a few words: the route, the message, the queue.</summary>
    public static string What(Door d) => d.Kind == "http" ? d.Text : d.Key;

    // ---------------------------------------------------------------- suggestions

    /// <summary>Where each service may be, from what is on this machine already: a folder beside the repository
    /// whose own context serves the calls, a compose file that builds the service from a folder outside the
    /// repository, a folder beside it named like the host. Only folder names and committed context files are read.</summary>
    static void Suggest(string root, List<OpenTarget> questions)
    {
        if (questions.Count == 0) return;
        var listed = Linker.ListedFolders(root);
        var composed = Composed(root);
        var parent = Path.GetDirectoryName(root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        List<string> siblings;
        try
        {
            siblings = parent == null ? [] : Directory.EnumerateDirectories(parent)
                .Where(d => !Path.GetFileName(d).StartsWith('.') && !Same(d, root)).Order(StringComparer.Ordinal).Take(500).ToList();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { siblings = []; }
        var contexts = new Dictionary<string, List<Door>>(StringComparer.Ordinal);
        foreach (var s in siblings)
        {
            var file = Path.Combine(s, ".ctx", BoundaryFile.Name);
            try { if (File.Exists(file)) contexts[s] = BoundaryFile.Parse(File.ReadAllText(file)).Where(d => d.Dir == "serves").ToList(); }
            catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException) { }
        }
        foreach (var q in questions)
        {
            var found = new List<Suggestion>();
            foreach (var (folder, serves) in contexts)
            {
                var n = q.Calls.Count(c => serves.Any(s => s.Kind == c.Kind && Linker.Score(c, s) >= 0));
                if (n > 0) found.Add(new Suggestion(Rel(root, folder), $"its own context serves {(q.Calls.Count == 1 ? "this call" : n == q.Calls.Count ? $"all {n} of these calls" : $"{n} of these {q.Calls.Count} calls")}", n));
            }
            var name = q.Kind switch { "http" when q.Target != "no-host" => q.Target, "grpc" or "wcf" => q.Target[(q.Target.LastIndexOf('.') + 1)..], _ => null };
            if (name != null)
            {
                var letters = Linker.Letters(name);
                foreach (var c in composed.Where(c => Alike(Linker.Letters(c.Service), letters)))
                    found.Add(new Suggestion(c.Folder, $"{c.File} builds the service `{c.Service}` from it", 0));
                foreach (var s in siblings.Where(s => !contexts.ContainsKey(s) && Alike(Linker.Letters(Path.GetFileName(s)), letters) && LooksLikeCode(s)))
                    found.Add(new Suggestion(Rel(root, s), $"it is named like the {(q.Kind == "http" ? "host" : "service")} and has no context of its own yet", 0));
            }
            q.Suggestions.AddRange(found.Where(f => !listed.Contains(Path.GetFullPath(f.Where, root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)))
                .GroupBy(f => f.Where, StringComparer.Ordinal).Select(g => g.OrderByDescending(f => f.Serves).First())
                .OrderByDescending(f => f.Serves).ThenBy(f => f.Where, StringComparer.Ordinal).Take(3));
        }
    }

    /// <summary>"billingapi" and "billing", "orderingapi" and "orderingapi": one holds the other, and neither is a
    /// word as short as "api" or "web".</summary>
    static bool Alike(string a, string b) => a.Length >= 4 && b.Length >= 4 && (a.Contains(b, StringComparison.Ordinal) || b.Contains(a, StringComparison.Ordinal));

    static bool Same(string a, string b) => string.Equals(Path.GetFullPath(a).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                                                          Path.GetFullPath(b).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar),
                                                          OperatingSystem.IsWindows() || OperatingSystem.IsMacOS() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal);

    internal static string Rel(string root, string folder) => Path.GetRelativePath(root, folder).Replace('\\', '/');

    /// <summary>A folder with .NET code in its first three levels.</summary>
    static bool LooksLikeCode(string folder)
    {
        try
        {
            var options = new EnumerationOptions { RecurseSubdirectories = true, MaxRecursionDepth = 3, IgnoreInaccessible = true };
            return Directory.EnumerateFiles(folder, "*.*", options).Any(f => Path.GetExtension(f).ToLowerInvariant() is ".sln" or ".slnx" or ".csproj" or ".vbproj");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
    }

    /// <summary>Compose services built from a folder outside the repository: the code of another service.</summary>
    static List<(string Service, string Folder, string File)> Composed(string root)
    {
        var path = Path.Combine(root, ".ctx", "store.db");
        var found = new List<(string, string, string)>();
        if (!File.Exists(path)) return found;
        try
        {
            using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
            db.Open();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT name, file, json_extract(attrs, '$.build_context') FROM entities WHERE kind = 'compose_service' AND json_extract(attrs, '$.build_context') LIKE '../%'";
            using var r = cmd.ExecuteReader();
            while (r.Read())
                if (!r.IsDBNull(2) && Directory.Exists(Path.GetFullPath(r.GetString(2), root)))
                    found.Add((r.GetString(0), Path.GetRelativePath(root, Path.GetFullPath(r.GetString(2), root)).Replace('\\', '/'), r.IsDBNull(1) ? "a compose file" : r.GetString(1)));
        }
        catch (SqliteException) { }
        return found;
    }

    // ---------------------------------------------------------------- printing

    /// <summary>The open questions as text: one line each, with what may answer it.</summary>
    public static void Print(TextWriter output, List<OpenTarget> open, string indent = "  ")
    {
        foreach (var q in open)
        {
            var examples = q.Kind is "message" or "queue" ? $": {string.Join(", ", q.Calls.Select(What).Distinct().Take(4))}{(q.Calls.Select(What).Distinct().Count() > 4 ? ", …" : "")}" : "";
            output.WriteLine($"{indent}- {q.Label} ({Plural(q.Calls.Count, "call")}{examples})");
            foreach (var s in q.Suggestions) output.WriteLine($"{indent}    perhaps {s.Where}: {s.Why}");
        }
    }

    public static string HowToAnswer =>
        "Say once where each one is: contexus link <git address or folder>. One outside the system (a payment provider, say): " +
        "contexus link --external <host, service, messages or queues>.";

    public static object Json(List<OpenTarget> open) => open.Select(q => new
    {
        kind = q.Kind,
        target = q.Target,
        label = q.Label.Replace("`", ""),
        calls = q.Calls.Select(c => new { call = What(c), member = c.Member, file = c.File, line = c.Line }),
        suggestions = q.Suggestions.Select(s => new { where = s.Where, why = s.Why, serves = s.Serves }),
    }).ToList();

    static string Plural(int n, string word) => n == 1 ? $"1 {word}" : $"{n} {word}s";
}
