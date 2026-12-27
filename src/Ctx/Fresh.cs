using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace Ctx;

/// <summary>What the reader writes down for the check before each answer, which the code after the readers makes:
/// the files that shape the facts besides the code, with their fingerprints, and the files that differed from the
/// commit when they were read.</summary>
public static partial class Fresh
{

    [GeneratedRegex(@"\.(cs|vb|cshtml|razor|aspx|ascx|master|asmx|svc)$", RegexOptions.IgnoreCase)]
    private static partial Regex Source();
    // Files that shape the facts without being read as code: projects, solutions, build settings, and the settings and
    // SQL files the reader takes facts from (a new appsettings.Development.json is a change, like a new source file).
    [GeneratedRegex(@"(^|/)([^/]+\.(csproj|vbproj|fsproj|sln|slnx|props|targets)|global\.json|nuget\.config|packages\.config|packages\.lock\.json|appsettings[^/]*\.json|local\.settings\.json|launchSettings\.json|(web|app)(\.[^/]+)?\.config|[^/]+\.sql)$", RegexOptions.IgnoreCase)]
    private static partial Regex Project();
    [GeneratedRegex(@"\.(csproj|vbproj)$", RegexOptions.IgnoreCase)]
    private static partial Regex ProjectFile();
    [GeneratedRegex(@"(^|/)\.env(\.[^/]+)?$")]
    private static partial Regex Env();
    [GeneratedRegex(@"^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=", RegexOptions.Multiline)]
    private static partial Regex EnvName();

    /// <summary>What a file must look like to change this reader's facts, for the check before each answer, which is
    /// made from the store by code that knows no reader: the patterns above, as the store keeps them.</summary>
    public static readonly string Covers =
        """{"source":"\\.(cs|vb|cshtml|razor|aspx|ascx|master|asmx|svc)$","watched":"(^|/)([^/]+\\.(csproj|vbproj|fsproj|sln|slnx|props|targets)|global\\.json|nuget\\.config|packages\\.config|packages\\.lock\\.json|appsettings[^/]*\\.json|local\\.settings\\.json|launchSettings\\.json|(web|app)(\\.[^/]+)?\\.config|[^/]+\\.sql|\\.env(\\.[^/]+)?)$","skip":"""
        + JsonSerializer.Serialize(Loader.SkippedFolders) + ""","any_case":true,"restore":true}""";

    // The folders the reader never enters (Loader), and no others: a file in one of them is not read, so it is neither
    // watched nor new. With a list of its own here, a file under packages or TestResults was new after every read.
    static bool Skipped(string p) => Loader.IsIgnoredPath(p);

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
        // The restore output of each project (obj/project.assets.json, not in git): it decides which packages the
        // reader can resolve, so a restore made after the read is a change. One that is not there is kept as "absent".
        foreach (var project in Listed(root).Where(p => !Skipped(p) && ProjectFile().IsMatch(p)))
        {
            var dir = project.Contains('/') ? project[..project.LastIndexOf('/')] + "/" : "";
            var assets = dir + "obj/project.assets.json";
            watched[assets] = Fingerprint(root, assets) ?? "absent";
        }
        return new Dictionary<string, string>(watched, StringComparer.Ordinal);
    }

    /// <summary>At index time: the files that differed from the commit when they were read. git stops naming one once
    /// the edit is undone, so these are looked at again every time.</summary>
    public static List<string> Uncommitted(string root, string commit, IReadOnlyDictionary<string, string> read) =>
        commit.Length == 0 ? [] : Candidates(root, commit).Where(p => read.ContainsKey(p) || Counts(p)).Distinct().Order(StringComparer.Ordinal).ToList();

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

}
