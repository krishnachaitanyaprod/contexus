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
        var start = new ProcessStartInfo("node") { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true };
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
    /// <summary>One question, asked of the command line. The check of the code against the last read is the tool's own.</summary>
    public static int Run(string command, List<string> args, TextWriter output, TextWriter error, object? stale = null)
    {
        var ran = Tool.Run([command, .. args]);
        if (Environment.GetEnvironmentVariable("CTX_TESTS_LOG") is { Length: > 0 } log) lock (typeof(Query)) File.AppendAllText(log, $"\n##### {command} {string.Join(' ', args.Where(x => !x.StartsWith('/')))} -> {ran.Code}\n{ran.Out}{ran.Err}");
        output.Write(ran.Out);
        error.Write(ran.Err);
        return ran.Code;
    }
}
