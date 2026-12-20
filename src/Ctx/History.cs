using System.Diagnostics;
using System.Text.RegularExpressions;

namespace Ctx;

/// <summary>
/// When the code an answer names last changed, read from git when asked, never stored. The commit, its date and its
/// subject are read out, the subject masked like a value in code; never who made it. The same as js/src/history.ts.
/// </summary>
static partial class History
{
    internal sealed record Range(string File, long Start, long End, string Name);
    /// <summary>Where a commit changed a range: the first changed line in it as the lines are now, and the range's name.</summary>
    internal sealed record Place(string File, long Line, string Name);
    internal sealed record Change(string Sha, long Time, string Subject, List<Place> Places);
    sealed record Hunk(long OldStart, long OldCount, long NewStart, long NewCount);

    /// <summary>
    /// One `git log -L` over every range (it follows each range back through the commits, and sees lines taken out as
    /// well as lines put in), then the diff of each of the newest commits laid over the lines as they are now, to say
    /// which ranges it changed. Merges are left out: the commit under one is the change.
    /// </summary>
    internal static (List<Change> Changes, List<string> Uncommitted)? Read(string root, List<Range> ranges, int newest = 3)
    {
        if (ranges.Count == 0 || Git(root, ["rev-parse", "--is-inside-work-tree"])?.Trim() != "true") return null;
        var files = ranges.Select(r => r.File).Distinct(StringComparer.Ordinal).ToList();
        var inHead = (Git(root, ["ls-tree", "-r", "--name-only", "HEAD", "--", .. files]) ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.Ordinal);
        // Lines not committed yet: the ranges they fall in, and where the rest of each range was at HEAD.
        var now = Hunks(Git(root, ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--relative", "HEAD", "--", .. files]) ?? "");
        var uncommitted = ranges.Where(r => !inHead.Contains(r.File) || HunksOf(now, r.File).Any(h => Touches(h, r))).Select(r => r.Name).Distinct().ToList();
        var tracked = ranges.Where(r => inHead.Contains(r.File)).Select(r =>
        {
            var hs = HunksOf(now, r.File);
            var start = Back(r.Start, hs);
            return r with { Start = start, End = Math.Max(start, Back(r.End, hs)) };
        }).ToList();
        if (tracked.Count == 0) return ([], uncommitted);
        var skip = ShallowBoundary(root).Concat(IgnoredRevs(root)).ToHashSet(StringComparer.Ordinal);
        var log = Git(root, ["log", "-n", (newest + Math.Min(skip.Count, 20)).ToString(), "--no-merges", "--no-patch", "--format=%x01%H %ct %s",
            .. tracked.Select(r => $"-L{r.Start},{r.End}:{r.File}")], 8000);
        if (log == null) return null;
        var changes = new List<Change>();
        foreach (var l in log.Split('\n'))
        {
            var m = Logged().Match(l);
            if (!m.Success || skip.Contains(m.Groups[1].Value) || changes.Count >= newest) continue;
            changes.Add(new Change(m.Groups[1].Value, long.Parse(m.Groups[2].Value), SubjectOf(m.Groups[3].Value), ChangedBy(root, m.Groups[1].Value, ranges)));
        }
        return (changes, uncommitted);
    }

    /// <summary>The ranges (as the lines are now) a commit's own changes fall in; the innermost when one holds another.</summary>
    static List<Place> ChangedBy(string root, string sha, List<Range> ranges)
    {
        var files = ranges.Select(r => r.File).Distinct(StringComparer.Ordinal).ToList();
        var own = Hunks(Git(root, ["show", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--relative", "--format=", sha, "--", .. files]) ?? "");
        var since = Hunks(Git(root, ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--relative", sha, "--", .. files]) ?? "");
        // A file moved since the commit: its changes are under the name it had then, laid over the lines now across the move.
        var there = (Git(root, ["ls-tree", "-r", "--name-only", sha, "--", .. files]) ?? "").Split('\n').ToHashSet(StringComparer.Ordinal);
        foreach (var f in files.Where(f => !own.ContainsKey(f) && !there.Contains(f)))
        {
            if (PathAt(root, sha, f) is not { } old || old == f) continue;
            if (!Hunks(Git(root, ["show", "-U0", "--no-color", "--no-ext-diff", "--no-renames", "--relative", "--format=", sha, "--", old]) ?? "").TryGetValue(old, out var then)) continue;
            own[f] = then;
            since[f] = HunksOf(Hunks(Git(root, ["diff", "-U0", "--no-color", "--no-ext-diff", "-M", "--relative", sha, "--", old, f]) ?? ""), f);
        }
        var at = new Dictionary<Range, long>();
        foreach (var r in ranges)
            if (HunksOf(own, r.File).Select(h => h with { NewStart = Ahead(h.NewStart, HunksOf(since, r.File)) }).FirstOrDefault(h => Touches(h, r)) is { } h)
                at[r] = Math.Min(Math.Max(h.NewStart, r.Start), r.End);
        var hit = at.Keys.ToList();
        return hit.Where(r => !hit.Any(o => o != r && o.File == r.File && o.Start >= r.Start && o.End <= r.End && (o.Start > r.Start || o.End < r.End)))
                  .Select(r => new Place(r.File, at[r], r.Name)).ToList();
    }

    /// <summary>The name a file had at a commit, following it back through moves.</summary>
    static string? PathAt(string root, string sha, string file)
    {
        var text = Git(root, ["log", "--follow", "--relative", "--name-only", "--format=%x01%H", "HEAD", $"^{sha}^@", "--", file]);
        var parts = text?.Split('\x01').Select(x => x.Trim().Split('\n')).FirstOrDefault(x => x[0] == sha);
        return parts?.Skip(1).Select(x => x.Trim()).FirstOrDefault(x => x.Length > 0);
    }

    /// <summary>A change touches a range when lines it put in fall inside it, or lines it took out were inside it.</summary>
    static bool Touches(Hunk h, Range r) =>
        h.NewCount > 0 ? h.NewStart <= r.End && h.NewStart + h.NewCount - 1 >= r.Start : h.NewStart >= r.Start && h.NewStart < r.End;

    /// <summary>A line as it is now, where it was in the older version the hunks start from.</summary>
    static long Back(long line, List<Hunk> hs)
    {
        long shift = 0;
        foreach (var h in hs)
        {
            var end = h.NewStart + h.NewCount - 1;
            if (h.NewCount > 0 && line >= h.NewStart && line <= end) return Math.Max(1, h.OldStart);
            if (line > (h.NewCount > 0 ? end : h.NewStart)) shift += h.NewCount - h.OldCount;
        }
        return Math.Max(1, line - shift);
    }

    /// <summary>A line of an older version, where it is now.</summary>
    static long Ahead(long line, List<Hunk> hs)
    {
        long shift = 0;
        foreach (var h in hs)
        {
            var end = h.OldStart + h.OldCount - 1;
            if (h.OldCount > 0 && line >= h.OldStart && line <= end) return h.NewStart;
            if (line > (h.OldCount > 0 ? end : h.OldStart)) shift += h.NewCount - h.OldCount;
        }
        return line + shift;
    }

    static List<Hunk> HunksOf(Dictionary<string, List<Hunk>> hunks, string file) => hunks.TryGetValue(file, out var hs) ? hs : [];

    static Dictionary<string, List<Hunk>> Hunks(string diff)
    {
        var result = new Dictionary<string, List<Hunk>>(StringComparer.Ordinal);
        string? file = null;
        foreach (var l in diff.Split('\n'))
        {
            if (l.StartsWith("diff --git ", StringComparison.Ordinal)) { file = null; continue; }
            if (l.StartsWith("+++ ", StringComparison.Ordinal)) { file = l == "+++ /dev/null" ? null : l[6..]; continue; }
            var m = HunkHeader().Match(l);
            if (!m.Success || file == null) continue;
            long N(int g, long missing) => m.Groups[g].Success ? long.Parse(m.Groups[g].Value) : missing;
            if (!result.TryGetValue(file, out var list)) result[file] = list = [];
            list.Add(new Hunk(N(1, 0), N(2, 1), N(3, 0), N(4, 1)));
        }
        return result;
    }

    /// <summary>The commits a shallow clone stops at: git log would take them for the change that made every line.</summary>
    static IEnumerable<string> ShallowBoundary(string root)
    {
        var path = Git(root, ["rev-parse", "--git-path", "shallow"])?.Trim();
        var file = string.IsNullOrEmpty(path) ? null : Path.GetFullPath(path, root);
        return file != null && File.Exists(file) ? File.ReadAllLines(file).Where(x => Sha().IsMatch(x)) : [];
    }

    /// <summary>Commits the repository says to look past (reformatting, mass renames): `.git-blame-ignore-revs`.</summary>
    static IEnumerable<string> IgnoredRevs(string root)
    {
        var file = Path.Combine(root, ".git-blame-ignore-revs");
        return File.Exists(file) ? File.ReadAllLines(file).Select(x => x.Trim()).Where(x => Sha().IsMatch(x)) : [];
    }

    /// <summary>A subject without the people it names that can be found: a pull request's branch owner, @names, addresses, numbers and keys.</summary>
    internal static string SubjectOf(string s)
    {
        s = MergeFrom().Replace(s, "$1").Replace('"', '\'');
        s = Mention().Replace(Redact.Value(s), "$1@[masked]");
        return s.Length > 90 ? s[..87].TrimEnd() + "..." : s;
    }

    internal static string Day(long time) => DateTimeOffset.FromUnixTimeSeconds(time).UtcDateTime.ToString("yyyy-MM-dd");

    static string? Git(string root, string[] args, int timeoutMs = 10_000)
    {
        try
        {
            var psi = new ProcessStartInfo("git", GitSafe.Args(root, ["-c", "core.quotepath=off", .. args])) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
            using var p = Process.Start(psi)!; p.StandardInput.Close();
            p.ErrorDataReceived += (_, _) => { };
            p.BeginErrorReadLine();
            var read = p.StandardOutput.ReadToEndAsync();
            if (!p.WaitForExit(timeoutMs)) { try { p.Kill(); } catch (InvalidOperationException) { } return null; }
            return p.ExitCode == 0 ? read.GetAwaiter().GetResult() : null;
        }
        catch (Exception) { return null; }
    }

    [GeneratedRegex(@"^\x01([0-9a-f]{40}) (\d+) (.*)$")] private static partial Regex Logged();
    [GeneratedRegex(@"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")] private static partial Regex HunkHeader();
    [GeneratedRegex(@"^[0-9a-f]{40}$")] private static partial Regex Sha();
    [GeneratedRegex(@"^(Merge pull request #\d+|Merge branch '[^']*') (?:from|of) \S+")] private static partial Regex MergeFrom();
    [GeneratedRegex(@"(^|[\s(])@[A-Za-z0-9][\w-]*(?:/[\w.-]+)?")] private static partial Regex Mention();
}
