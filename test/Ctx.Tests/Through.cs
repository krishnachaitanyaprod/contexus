using System.Diagnostics;
using System.Text.Json;

namespace Ctx.Tests;

/// <summary>
/// The tests run the tool as a person does: this build reads the .NET code, and everything after that is the shared
/// core, run with Node.js. The classes below keep the calls the tests were written with and pass each to the
/// command line, so a test checks the one implementation there is.
/// </summary>
public static class Tool
{
    public sealed record Ran(int Code, string Out, string Err);

    public static Ran Run(params string[] args) => RunIn(null, args);

    public static Ran RunIn(string? folder, params string[] args)
    {
        var entry = global::Ctx.Core.Entry() ?? throw new InvalidOperationException("The core was not found: build it first (npm run build in js/).");
        var start = new ProcessStartInfo("node") { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true, StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8 };
        if (folder != null) start.WorkingDirectory = folder;
        start.ArgumentList.Add(entry);
        foreach (var a in args) start.ArgumentList.Add(a);
        start.Environment["CONTEXUS_DOTNET"] = global::Ctx.Core.Self();
        start.Environment["CONTEXUS_NO_BACKGROUND"] = "1";
        using var p = Process.Start(start)!;
        p.StandardInput.Close();
        var err = p.StandardError.ReadToEndAsync();
        var text = p.StandardOutput.ReadToEnd();
        p.WaitForExit();
        return new Ran(p.ExitCode, text, err.Result);
    }
}

public sealed record ConnectionsResult(int Inside, int Outside);

/// <summary>What one `contexus index` did. The facts are the reader's own, read when a test asks for them.</summary>
public sealed class IndexResult(Func<Facts> facts, IReadOnlyList<string> problems, ConnectionsResult connections, string outDir)
{
    readonly Lazy<Facts> _facts = new(facts);
    public Facts Facts => _facts.Value;
    public IReadOnlyList<string> Problems => problems;
    public ConnectionsResult Connections => connections;
    public string OutDir => outDir;
}

public static class Indexer
{
    public static Task<IndexResult?> RunAsync(string root, bool restore, string version, Action<string> log, bool typePages = false, bool noBuild = false)
    {
        var args = new List<string> { "index", root, "--json", "--force" };
        if (!noBuild) { args.Add("--build"); if (!restore) args.Add("--no-restore"); }
        if (typePages) { args.Add("--pages"); args.Add("full"); }
        var ran = Tool.Run([.. args]);
        foreach (var line in ran.Err.Split('\n', StringSplitOptions.RemoveEmptyEntries)) log(line);
        if (ran.Code != 0) return Task.FromResult<IndexResult?>(null);
        using var doc = JsonDocument.Parse(ran.Out);
        var json = doc.RootElement;
        var problems = json.TryGetProperty("problems", out var p) && p.ValueKind == JsonValueKind.Array ? p.EnumerateArray().Select(x => x.GetString() ?? "").ToList() : [];
        var connections = new ConnectionsResult(json.GetProperty("connections_inside").GetInt32(), json.GetProperty("calls_nothing_here_answers").GetInt32());
        Facts Read()
        {
            var store = Path.Combine(Path.GetTempPath(), "ctx-tests-part-" + Guid.NewGuid().ToString("N")[..8] + ".db");
            try { return global::Ctx.Indexer.HarvestAsync(root, store, restore && !noBuild, version, _ => { }, sourceOnly: noBuild, "", workTree: true).GetAwaiter().GetResult()!.Facts; }
            finally { foreach (var f in new[] { store, store + "-wal", store + "-shm" }) if (File.Exists(f)) File.Delete(f); }
        }
        return Task.FromResult<IndexResult?>(new IndexResult(Read, problems, connections, Path.Combine(root, ".ctx")));
    }
}

public static class Query
{
    /// <summary>The log CTX_TESTS_LOG asks for. The tests run once for each .NET version, at the same time, and Windows
    /// lets only one process write a file: so each run has its own file, named after its process.</summary>
    public static void Log(string text)
    {
        if (Environment.GetEnvironmentVariable("CTX_TESTS_LOG") is not { Length: > 0 } log) return;
        lock (typeof(Query)) File.AppendAllText($"{log}.{Environment.ProcessId}", text);
    }

    /// <summary>One question, asked of the command line. The check of the code against the last read is the tool's own.</summary>
    public static int Run(string command, List<string> args, TextWriter output, TextWriter error, object? stale = null)
    {
        var ran = Tool.Run([command, .. args]);
        Log($"\n##### {command} {string.Join(' ', args.Where(x => !x.StartsWith('/')))} -> {ran.Code}\n{ran.Out}{ran.Err}");
        output.Write(ran.Out);
        error.Write(ran.Err);
        return ran.Code;
    }
}

public sealed class LinkException(string message) : Exception(message);
public sealed record LinkResult(string Page, int Listed, int Read, int Outgoing, int Incoming, int Unmatched, IReadOnlyList<string> Problems, int External = 0);
public sealed record Suggestion(string Where, string Why, int Serves);
public sealed record OpenTarget(string Kind, string Target, string Label, List<Suggestion> Suggestions);

public static class Linker
{
    public static Task<LinkResult> RunAsync(string root, IReadOnlyList<string> add, Action<string> log) => Task.FromResult(Run(root, add, log));

    /// <summary>`contexus link` with what it is given, never asking at the terminal.</summary>
    public static LinkResult Run(string root, IReadOnlyList<string> add, Action<string> log)
    {
        var ran = Tool.Run(["link", "--in", root, "--json", "--no-ask", .. add]);
        foreach (var line in ran.Err.Split('\n', StringSplitOptions.RemoveEmptyEntries)) log(line);
        if (!ran.Out.TrimStart().StartsWith('{') || !ran.Out.Contains("\"services\"")) throw new LinkException((ran.Err + ran.Out).Trim());
        using var doc = JsonDocument.Parse(ran.Out);
        var (s, c) = (doc.RootElement.GetProperty("services"), doc.RootElement.GetProperty("connections"));
        return new LinkResult(Path.Combine(root, doc.RootElement.GetProperty("wrote").GetString()!), s.GetProperty("listed").GetInt32(), s.GetProperty("read").GetInt32(),
            c.GetProperty("out_of_this_repository").GetInt32(), c.GetProperty("into_it").GetInt32(), c.GetProperty("calls_with_no_match").GetInt32(),
            s.GetProperty("not_read").EnumerateArray().Select(x => x.ToString()).ToList(), c.GetProperty("of_them_outside_the_system").GetInt32());
    }

    /// <summary>`contexus link --external`: the places it says it marked.</summary>
    public static List<string> MarkExternal(string root, IReadOnlyList<string> targets)
    {
        var said = Tool.Run(["link", "--in", root, "--external", .. targets]).Out.Split('\n')[0];
        const string marked = "Marked as outside the system (kept in .ctx/services.txt): ";
        return said.StartsWith(marked, StringComparison.Ordinal) ? [.. said[marked.Length..].Split(", ")] : [];
    }

    /// <summary>The services listed in .ctx/services.txt, without the places marked as outside the system.</summary>
    public static int Listed(string root) =>
        File.ReadAllLines(Path.Combine(root, ".ctx", "services.txt")).Count(l => l.Trim().Length > 0 && !l.StartsWith('#') && !l.StartsWith("external ", StringComparison.Ordinal));
}

public static class Outside
{
    static JsonElement Report(string root) => JsonDocument.Parse(Tool.Run("link", "--in", root, "--open", "--json").Out).RootElement;

    /// <summary>`contexus link --open`: the places this repository calls that nothing answers yet.</summary>
    public static List<OpenTarget> Open(string root) => Report(root).GetProperty("open").EnumerateArray().Select(q => new OpenTarget(
        q.GetProperty("kind").GetString()!, q.GetProperty("target").GetString()!, q.GetProperty("label").GetString()!,
        q.GetProperty("suggestions").EnumerateArray().Select(s => new Suggestion(s.GetProperty("where").GetString()!, s.GetProperty("why").GetString()!, s.GetProperty("serves").GetInt32())).ToList())).ToList();

    /// <summary>Services are listed but were not matched since the last index: the report says to run link first.</summary>
    public static bool Unmatched(string root) => Report(root).TryGetProperty("listed_services_not_matched", out var said) && said.ValueKind == JsonValueKind.String;
}
