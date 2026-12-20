using System.Diagnostics;

namespace Ctx;

public sealed record IndexResult(Facts Facts, int Pages, int ProjectsRead, int ProjectsFull, int ProjectsSkipped,
                                 IReadOnlyList<string> Problems, string OutDir, int Masked, ConnectionsResult Connections);

/// <summary>One indexing run: load the projects, read the facts, write .ctx/.</summary>
public static class Indexer
{
    public static async Task<IndexResult?> RunAsync(string root, bool restore, string version, Action<string> log, bool typePages = false, bool noBuild = false)
    {
        root = Path.GetFullPath(root);
        var started = Stopwatch.StartNew();
        using var load = await Loader.LoadAsync(root, restore, log, sourceOnly: noBuild);
        if (load.Projects.Count == 0 && load.Skipped.Count == 0) return null;

        var facts = new Facts();
        await new CoreReader(root, facts).ReadAsync(load);

        var masked = Redact.Apply(facts, root);
        Timing.Mark("redact");
        var outDir = Path.Combine(root, ".ctx");
        Directory.CreateDirectory(outDir);
        var commit = Git(root, "rev-parse", "HEAD") ?? "";
        Store.Write(Path.Combine(outDir, "store.db"), facts, new Dictionary<string, string>
        {
            ["schema_version"] = Store.SchemaVersion,
            ["engine"] = "dotnet",
            ["pipeline_version"] = version,
            ["snapshot"] = commit,
            ["branch"] = Git(root, "rev-parse", "--abbrev-ref", "HEAD") ?? "",
            // For the check before each answer: how long a read takes, and the files that shape the facts besides the code.
            ["read_seconds"] = started.Elapsed.TotalSeconds.ToString("F1", System.Globalization.CultureInfo.InvariantCulture),
            // Read without the build (--no-build): a read started by a question does the same.
            ["reading"] = noBuild ? "source" : "build",
            ["watched"] = System.Text.Json.JsonSerializer.Serialize(Fresh.Watched(root, facts.Files)),
            ["uncommitted"] = System.Text.Json.JsonSerializer.Serialize(Fresh.Uncommitted(root, commit, facts.Files)),
            ["environment"] = System.Text.Json.JsonSerializer.Serialize(Facts.Environment(root, facts.Entities.Values.Where(e => e.Kind == "project" && e.File != null).Select(e => e.File!), load.FromMachine)),
        }, commit);
        Timing.Mark("store");
        BoundaryFile.Write(outDir, BoundaryFile.From(facts));
        var connections = Connections.Write(outDir, facts);
        Timing.Mark("boundary and connections");
        var pages = new Specs(facts, outDir, version, typePages).Write() + 2;
        Timing.Mark("pages");
        return new IndexResult(facts, pages, load.Projects.Count, load.Projects.Count(p => p.Mode == "msbuild"),
                               load.Skipped.Count, load.Problems.Select(p => Redact.Text(p, root)).Distinct().ToList(), outDir, masked, connections);
    }

    /// <summary>The facts of a folder as one store file and nothing else: no pages, nothing written into the
    /// folder. What `diff` compares. Null when the folder has no code to read.</summary>
    public static async Task<Facts?> SnapshotAsync(string root, string store, bool restore, string version, Action<string> log, bool sourceOnly, string commit)
    {
        root = Path.GetFullPath(root);
        using var load = await Loader.LoadAsync(root, restore, log, sourceOnly);
        if (load.Projects.Count == 0 && load.Skipped.Count == 0) return null;
        var started = Stopwatch.StartNew();
        var facts = new Facts();
        await new CoreReader(root, facts).ReadAsync(load);
        Redact.Apply(facts, root);
        Directory.CreateDirectory(Path.GetDirectoryName(store)!);
        Store.Write(store, facts, new Dictionary<string, string>
        {
            ["schema_version"] = Store.SchemaVersion, ["engine"] = "dotnet", ["pipeline_version"] = version, ["snapshot"] = commit,
            ["reading"] = sourceOnly ? "source" : "build", ["branch"] = "", ["uncommitted"] = "[]",
            ["read_seconds"] = started.Elapsed.TotalSeconds.ToString("F1", System.Globalization.CultureInfo.InvariantCulture),
            ["watched"] = System.Text.Json.JsonSerializer.Serialize(Fresh.Watched(root, facts.Files)),
            ["environment"] = System.Text.Json.JsonSerializer.Serialize(Facts.Environment(root, facts.Entities.Values.Where(e => e.Kind == "project" && e.File != null).Select(e => e.File!), load.FromMachine)),
        }, commit);
        return facts;
    }

    /// <summary>The ways in and out of a folder, read from its source files only: nothing is written into the
    /// folder (no restore, no build). What `link` uses for a service that has no context of its own. Null when
    /// the folder has no code to read.</summary>
    public static async Task<List<Door>?> BoundaryAsync(string root, Action<string> log)
    {
        root = Path.GetFullPath(root);
        using var load = await Loader.LoadAsync(root, restore: false, log, sourceOnly: true);
        if (load.Projects.Count == 0 && load.Skipped.Count == 0) return null;
        var facts = new Facts();
        await new CoreReader(root, facts).ReadAsync(load);
        Redact.Apply(facts, root);
        return BoundaryFile.From(facts);
    }

    /// <summary>What git prints, as it prints it (a file at a commit): null when git says no.</summary>
    internal static string? GitText(string root, params string[] gitArgs)
    {
        try
        {
            var psi = new ProcessStartInfo("git", GitSafe.Args(root, gitArgs)) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
            using var p = Process.Start(psi)!; p.StandardInput.Close();
            p.ErrorDataReceived += (_, _) => { };
            p.BeginErrorReadLine();
            var text = p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            return p.ExitCode == 0 ? text : null;
        }
        catch (Exception) { return null; }
    }

    internal static string? Git(string root, params string[] gitArgs)
    {
        try
        {
            var psi = new ProcessStartInfo("git", GitSafe.Args(root, gitArgs)) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
            using var p = Process.Start(psi)!; p.StandardInput.Close();
            var text = p.StandardOutput.ReadToEnd().Trim();
            p.WaitForExit();
            return p.ExitCode == 0 && text.Length > 0 ? text : null;
        }
        catch (Exception) { return null; }
    }
}
