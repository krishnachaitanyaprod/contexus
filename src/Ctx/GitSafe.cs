using System.Collections.Concurrent;
using System.Diagnostics;

namespace Ctx;

/// <summary>
/// A repository's own .git/config and hooks can name commands git runs: an fsmonitor, a clean or smudge filter, a
/// diff driver, a hook on checkout, a signature check. A folder copied or unpacked keeps them, so every git call
/// turns them off. Reading the config to find the drivers runs nothing.
/// </summary>
static class GitSafe
{
    static readonly ConcurrentDictionary<string, string[]> Known = new(StringComparer.Ordinal);
    static readonly string NoHooks = OperatingSystem.IsWindows() ? "NUL" : "/dev/null";

    public static string[] Settings(string? root) => Known.GetOrAdd(root ?? "", _ =>
    {
        List<string> s = ["-c", "core.fsmonitor=false", "-c", $"core.hooksPath={NoHooks}", "-c", "log.showSignature=false"];
        var listed = "";
        if (root != null)
            try
            {
                var psi = new ProcessStartInfo("git", ["-C", root, "config", "--name-only", "--get-regexp", @"^(filter|diff)\."])
                    { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
                using var p = Process.Start(psi)!; p.StandardInput.Close();
                p.ErrorDataReceived += (_, _) => { };
                p.BeginErrorReadLine();
                listed = p.StandardOutput.ReadToEnd();
                p.WaitForExit();
            }
            catch (Exception) { /* none set, or not a repository */ }
        foreach (var key in listed.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Distinct())
        {
            var parts = key.Split('.');
            if (parts.Length < 3) continue;
            var name = string.Join('.', parts[1..^1]);
            if (parts[0] == "filter") s.AddRange(["-c", $"filter.{name}.clean=", "-c", $"filter.{name}.smudge=", "-c", $"filter.{name}.process=", "-c", $"filter.{name}.required=false"]);
            else s.AddRange(["-c", $"diff.{name}.textconv=", "-c", $"diff.{name}.command="]);
        }
        return [.. s];
    });

    /// <summary>git's arguments for a command in root (with -C unless at is false: git runs in root), with the
    /// repository's own commands off; diff, log and show use no external diff or text conversion.</summary>
    public static string[] Args(string? root, IEnumerable<string> rest, bool at = true)
    {
        var args = rest.ToList();
        var i = 0;
        while (i < args.Count && args[i] == "-c") i += 2;
        if (i < args.Count && args[i] is "diff" or "log" or "show") args.InsertRange(i + 1, ["--no-ext-diff", "--no-textconv"]);
        return [.. root != null && at ? new[] { "-C", root } : [], .. Settings(root), .. args];
    }
}
