using System.Security.Cryptography;
using System.Text;

namespace Ctx;

/// <summary>Something in the repo that has a name: a project, a package, a type, a member.</summary>
public sealed class Entity
{
    public required string Id { get; init; }
    public required string Kind { get; init; }
    public required string Name { get; init; }
    public string? File { get; set; }
    public int? LineStart { get; set; }
    public int? LineEnd { get; set; }
    /// <summary>parsed: the compiler resolved it. inferred: a best candidate, or read without full references.</summary>
    public string Provenance { get; set; } = "parsed";
    public SortedDictionary<string, object?> Attrs { get; } = new(StringComparer.Ordinal);
}

/// <summary>A fact linking two entities, with the file and line that prove it.</summary>
public sealed class Edge
{
    public required string Id { get; init; }
    public required string Src { get; init; }
    public required string Rel { get; init; }
    public required string Dst { get; init; }
    public string Disc { get; init; } = "";
    public string Provenance { get; init; } = "parsed";
    public string? Origin { get; init; }
    public string? File { get; init; }
    public int? Line { get; init; }
    public SortedDictionary<string, object?> Attrs { get; } = new(StringComparer.Ordinal);
}

public static class EdgeRules
{
    /// <summary>The id of the harvester's rule behind an inferred fact (docs/schema-v1.md). A resolved fact has none.</summary>
    public static Edge Rule(this Edge e, string id)
    {
        if (e.Provenance == "inferred") e.Attrs["rule"] = id;
        return e;
    }
}

/// <summary>Something the reader saw but could not resolve. A gap says "the answer here may be incomplete".</summary>
public sealed class Gap
{
    public required string Id { get; init; }
    public string? Entity { get; init; }
    public required string Reason { get; init; }
    public string? File { get; init; }
    public int? Line { get; init; }
    public SortedDictionary<string, object?> Attrs { get; } = new(StringComparer.Ordinal);
}

/// <summary>
/// The facts of one indexing run, before they reach the store. Ids are hashes of a fact's identity,
/// so two runs over the same code produce the same store.
/// </summary>
public sealed class Facts
{
    public Dictionary<string, Entity> Entities { get; } = new(StringComparer.Ordinal);
    public Dictionary<string, Edge> Edges { get; } = new(StringComparer.Ordinal);
    public Dictionary<string, Gap> Gaps { get; } = new(StringComparer.Ordinal);
    /// <summary>The files git tracks, or null when the root is not in a git checkout: settings values come only from these.</summary>
    public HashSet<string>? Tracked { get; set; }
    /// <summary>Files a tool wrote (marked auto-generated, or named like a designer or a service reference file).</summary>
    public HashSet<string> Generated { get; } = new(StringComparer.Ordinal);
    /// <summary>Indexed files: repo-relative path to content hash.</summary>
    public SortedDictionary<string, string> Files { get; } = new(StringComparer.Ordinal);

    /// <summary>Relations that hold at most once per (src, dst): their identity ignores the line.</summary>
    static readonly HashSet<string> Single = new(StringComparer.Ordinal)
    {
        "inherits", "implements", "overrides", "declares", "has_member", "references_project",
        "references_package", "uses_type", "contains_project",
    };

    public Entity Entity(string id, string kind, string name, string? file = null, int? lineStart = null,
                         int? lineEnd = null, string provenance = "parsed")
    {
        if (Entities.TryGetValue(id, out var e))
        {
            e.File ??= file;
            e.LineStart ??= lineStart;
            e.LineEnd ??= lineEnd ?? lineStart;
            return e;
        }
        return Entities[id] = new Entity
        {
            Id = id, Kind = kind, Name = name, File = file, LineStart = lineStart,
            LineEnd = lineEnd ?? lineStart, Provenance = provenance,
        };
    }

    public Edge Edge(string src, string rel, string dst, string? file = null, int? line = null,
                     string provenance = "parsed", string? origin = "source")
    {
        var disc = Single.Contains(rel) ? "" : $"{file}:{line}";
        var id = Sha(src, rel, dst, disc, provenance);
        if (Edges.TryGetValue(id, out var e)) return e;
        return Edges[id] = new Edge
        {
            Id = id, Src = src, Rel = rel, Dst = dst, Disc = disc, Provenance = provenance,
            Origin = origin, File = file, Line = line,
        };
    }

    public Gap Gap(string reason, string? entity, string? file, int? line, string? detail = null)
    {
        var id = Sha(file ?? "", line?.ToString() ?? "", reason, entity ?? "", detail ?? "");
        if (Gaps.TryGetValue(id, out var g)) return g;
        g = Gaps[id] = new Gap { Id = id, Entity = entity, Reason = reason, File = file, Line = line };
        if (detail != null) g.Attrs["detail"] = detail;
        return g;
    }

    /// <summary>Same hash as the Rails engine: SHA1 of the parts joined by NUL, first 16 hex digits.</summary>
    public static string Sha(params string[] parts)
    {
        var bytes = SHA1.HashData(Encoding.UTF8.GetBytes(string.Join('\0', parts)));
        return Convert.ToHexString(bytes).ToLowerInvariant()[..16];
    }

    public static string FileHash(string path) => HashOf(System.IO.File.ReadAllBytes(path));

    public static string HashOf(byte[] bytes) => Convert.ToHexString(SHA1.HashData(bytes)).ToLowerInvariant();
}
