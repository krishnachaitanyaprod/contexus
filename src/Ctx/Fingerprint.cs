using System.Reflection;
using System.Security.Cryptography;
using System.Text;

namespace Ctx;

/// <summary>
/// Which build of the reader this is. The build writes the hash of every source file it compiled into the program
/// (sources.sha256); the fingerprint is the hash of that list. A store says which fingerprint wrote it, and
/// `contexus fingerprint --source` compares the list with a checkout, so a program built from older source than
/// the one in front of you is seen before its results are used.
/// </summary>
public static class Fingerprint
{
    static readonly Lazy<SortedDictionary<string, string>> Built = new(() =>
    {
        var map = new SortedDictionary<string, string>(StringComparer.Ordinal);
        using var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("sources.sha256");
        if (s == null) return map;
        using var r = new StreamReader(s);
        while (r.ReadLine() is { } line)
            if (line.LastIndexOf('=') is > 0 and var at) map[line[..at].Replace('\\', '/')] = line[(at + 1)..].ToLowerInvariant();
        return map;
    });

    /// <summary>The source files this program was built from, with the hash each had.</summary>
    public static IReadOnlyDictionary<string, string> Sources => Built.Value;

    static string Of(IEnumerable<KeyValuePair<string, string>> files) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', files.Select(f => $"{f.Key}={f.Value}"))))).ToLowerInvariant()[..16];

    /// <summary>Sixteen hex digits that change when any source file of the reader does. Empty when the build did not record its sources.</summary>
    public static string Own => Built.Value.Count == 0 ? "" : Of(Built.Value);

    /// <summary>The source files in a checkout of the reader (the folder that holds Ctx.csproj) that differ from the ones this program was built from.</summary>
    public static List<string> Differs(string sourceDir)
    {
        var now = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var f in Directory.EnumerateFiles(sourceDir, "*", SearchOption.AllDirectories))
        {
            var rel = Path.GetRelativePath(sourceDir, f).Replace('\\', '/');
            if (rel.StartsWith("bin/", StringComparison.Ordinal) || rel.StartsWith("obj/", StringComparison.Ordinal)) continue;
            if (!rel.EndsWith(".cs", StringComparison.Ordinal) && !rel.EndsWith(".csproj", StringComparison.Ordinal)) continue;
            now[rel] = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(f))).ToLowerInvariant();
        }
        return now.Keys.Union(Built.Value.Keys).Where(k => now.GetValueOrDefault(k) != Built.Value.GetValueOrDefault(k)).Order(StringComparer.Ordinal).ToList();
    }
}
