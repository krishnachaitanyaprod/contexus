using System.Diagnostics;

namespace Ctx;

/// <summary>One read of a folder: load the projects, read the facts, write one store file.</summary>
public static class Indexer
{
    /// <summary>What one harvest found, besides the facts: what the person is told.</summary>
    public sealed record Harvested(Facts Facts, int ProjectsRead, int ProjectsFull, int ProjectsSkipped, IReadOnlyList<string> Problems, int Masked);

    /// <summary>What this reader records beyond the relations every reader has: the code after the readers asks the store, not the reader's name.</summary>
    public const string Records = "member_reads,hands_on,sends,subscriptions";

    /// <summary>The facts of a folder as one store file and nothing else: no pages, nothing written into the
    /// folder. This is the whole of what the reader hands on: everything after it works from this file. `workTree`:
    /// the folder is a checkout, so the commit, the branch and the files that differ from it are asked of git;
    /// otherwise the folder is a commit's files and `commit` is that commit. Null when there is no code to read.</summary>
    public static async Task<Harvested?> HarvestAsync(string root, string store, bool restore, string version, Action<string> log, bool sourceOnly, string commit, bool workTree = false)
    {
        root = Loader.LongPath(root);
        var started = Stopwatch.StartNew();
        using var load = await Loader.LoadAsync(root, restore, log, sourceOnly);
        if (load.Projects.Count == 0 && load.Skipped.Count == 0) return null;
        var facts = new Facts();
        await new CoreReader(root, facts).ReadAsync(load);
        var masked = Redact.Apply(facts, root);
        if (workTree) commit = Git(root, "rev-parse", "HEAD") ?? "";
        var problems = load.Problems.Select(p => Redact.Text(p, root)).Distinct().ToList();
        var full = load.Projects.Count(p => p.Mode == "msbuild");
        Directory.CreateDirectory(Path.GetDirectoryName(store)!);
        Store.Write(store, facts, new Dictionary<string, string>
        {
            ["schema_version"] = Store.SchemaVersion, ["engine"] = "dotnet", ["pipeline_version"] = version, ["snapshot"] = commit,
            ["fingerprint"] = Fingerprint.Own, ["records"] = Records, ["covers"] = Fresh.Covers,
            // Read without the build: a read started by a question does the same.
            ["reading"] = sourceOnly ? "source" : "build",
            ["branch"] = workTree ? Git(root, "rev-parse", "--abbrev-ref", "HEAD") ?? "" : "",
            ["uncommitted"] = workTree ? System.Text.Json.JsonSerializer.Serialize(Fresh.Uncommitted(root, commit, facts.Files)) : "[]",
            ["read_seconds"] = started.Elapsed.TotalSeconds.ToString("F1", System.Globalization.CultureInfo.InvariantCulture),
            // For the check before each answer: the files that shape the facts besides the code.
            ["watched"] = System.Text.Json.JsonSerializer.Serialize(Fresh.Watched(root, facts.Files)),
            ["environment"] = System.Text.Json.JsonSerializer.Serialize(Facts.Environment(root, facts.Entities.Values.Where(e => e.Kind == "project" && e.File != null).Select(e => e.File!), load.FromMachine)),
            ["summary"] = System.Text.Json.JsonSerializer.Serialize(new { projects_read = load.Projects.Count, projects_full = full, projects_not_read = load.Skipped.Count, masked, problems = load.Projects.Count > full ? problems.Take(10).ToList() : [] }),
        }, commit);
        return new Harvested(facts, load.Projects.Count, full, load.Skipped.Count, problems, masked);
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
