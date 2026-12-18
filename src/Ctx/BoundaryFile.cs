using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace Ctx;

/// <summary>One way in or out of a repository: a route it serves, a route it calls, a message it consumes or publishes.</summary>
/// <param name="Dir">"serves" (others reach this repository through it) or "calls" (this repository reaches out).</param>
/// <param name="Kind">http, message, queue, grpc or wcf.</param>
/// <param name="Key">What is matched between repositories: "GET /orders/{}", a message type, a queue name, a gRPC service.</param>
public sealed record Door(string Dir, string Kind, string Key, string Text, string Member, string? File, int? Line,
                          string Via, string? Host, bool Partial, bool Inferred);

/// <summary>
/// .ctx/boundary.json and .ctx/boundary.md: the repository's ways in and out, in a form another repository can
/// fetch without the code. `contexus link` reads this file from each service and matches them.
/// </summary>
public static class BoundaryFile
{
    public const string Name = "boundary.json";

    static readonly Dictionary<string, string> Rels = new(StringComparer.Ordinal)
    {
        ["serves_http"] = "serves", ["consumes"] = "serves", ["serves_grpc"] = "serves",
        ["calls_http"] = "calls", ["publishes"] = "calls", ["calls_grpc"] = "calls",
        ["serves_wcf"] = "serves", ["calls_wcf"] = "calls",
    };

    public static List<Door> From(Facts facts)
    {
        var doors = facts.Edges.Values.SelectMany(e => From(facts, e)).ToList();
        return doors.Distinct().OrderBy(d => d.Dir, StringComparer.Ordinal).ThenBy(d => d.Kind, StringComparer.Ordinal)
            .ThenBy(d => d.Key, StringComparer.Ordinal).ThenBy(d => d.File, StringComparer.Ordinal).ThenBy(d => d.Line)
            .ThenBy(d => d.Member, StringComparer.Ordinal).ThenBy(d => d.Text, StringComparer.Ordinal).ToList();
    }

    /// <summary>The way in or out an edge stands for: none, or one.</summary>
    public static IEnumerable<Door> From(Facts facts, Edge e)
    {
        if (!Rels.TryGetValue(e.Rel, out var dir) || !facts.Entities.TryGetValue(e.Dst, out var dst)) yield break;
        if (e.Attrs.ContainsKey("test")) yield break; // a test calling the service it tests is not a way in or out
        if (dst.Kind is "grpc_method" or "wcf_operation" or "ui_event") yield break; // the service says it; an event of a screen is not a way between services
        var kind = dst.Kind switch { "http_route" => "http", "queue" => "queue", "grpc_service" => "grpc", "wcf_service" => "wcf", _ => "message" };
        yield return new Door(dir, kind, dst.Name, e.Attrs.GetValueOrDefault("text") as string ?? dst.Name,
                              facts.Entities.TryGetValue(e.Attrs.GetValueOrDefault("handler") as string ?? e.Src, out var src) ? src.Name : "", e.File, e.Line,
                              e.Attrs.GetValueOrDefault("via") as string ?? "", e.Attrs.GetValueOrDefault("host") as string,
                              e.Attrs.ContainsKey("partial"), e.Provenance == "inferred");
    }

    /// <summary>Writes boundary.json and boundary.md. Both change only when the code does.</summary>
    public static void Write(string outDir, List<Door> doors)
    {
        File.WriteAllText(Path.Combine(outDir, Name), Json(doors));
        File.WriteAllText(Path.Combine(outDir, "boundary.md"), Redact.Text(Page(doors)).ReplaceLineEndings("\n"));
    }

    /// <summary>The doors in the form of boundary.json.</summary>
    public static string Json(List<Door> doors)
    {
        using var stream = new MemoryStream();
        using (var w = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = true, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            w.WriteStartObject();
            w.WriteNumber("format", 1);
            foreach (var dir in new[] { "serves", "calls" })
            {
                w.WriteStartArray(dir);
                foreach (var d in doors.Where(d => d.Dir == dir))
                {
                    w.WriteStartObject();
                    w.WriteString("kind", d.Kind);
                    w.WriteString("key", d.Key);
                    w.WriteString("text", d.Text);
                    w.WriteString("member", d.Member);
                    if (d.File != null) w.WriteString("file", d.File);
                    if (d.Line != null) w.WriteNumber("line", d.Line.Value);
                    if (d.Via.Length > 0) w.WriteString("via", d.Via);
                    if (d.Host != null) w.WriteString("host", d.Host);
                    if (d.Partial) w.WriteBoolean("partial", true);
                    if (d.Inferred) w.WriteBoolean("inferred", true);
                    w.WriteEndObject();
                }
                w.WriteEndArray();
            }
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(stream.ToArray()).ReplaceLineEndings("\n") + "\n";
    }

    static string Cell(string? s) => (s ?? "").Replace("|", "\\|").Replace("\n", " ");
    static string Where(Door d) => d.File == null ? "" : $"`{d.File}:{d.Line}`";

    public static string Note(Door d) =>
        string.Join("; ", new[]
        {
            d.Via.Length > 0 ? d.Via : null,
            d.Host != null ? $"host {d.Host}" : null,
            d.Partial ? "a prefix may come in front" : null,
            d.Inferred && !d.Partial ? "worked out, not written in the code" : null,
        }.Where(x => x != null));

    static string Page(List<Door> doors)
    {
        var sb = new StringBuilder();
        sb.AppendLine("# Boundary").AppendLine();
        sb.AppendLine("What this repository offers to other services and what it calls, read from the code. The same list is in `boundary.json`, which `contexus link` in another repository reads to find the connections between the two. Calls made by test projects are left out.").AppendLine();
        if (doors.Count == 0) { sb.AppendLine("Nothing found: no HTTP routes or calls, no messages, no gRPC services in the code that was read."); return sb.ToString(); }

        void Table(string title, string dir, string kind, string first, string second)
        {
            var rows = doors.Where(d => d.Dir == dir && d.Kind == kind).ToList();
            if (rows.Count == 0) return;
            sb.AppendLine($"## {title}").AppendLine();
            sb.AppendLine($"| {first} | {second} | Where | Note |").AppendLine("|---|---|---|---|");
            // A route with an optional part answers to two keys but is written once.
            foreach (var line in rows.Select(d => $"| `{Cell(kind == "http" ? d.Text : d.Key)}` | `{Cell(d.Member)}` | {Where(d)} | {Cell(Note(d))} |").Distinct())
                sb.AppendLine(line);
            sb.AppendLine();
        }
        Table("HTTP routes served", "serves", "http", "Route", "Handled by");
        Table("HTTP calls made", "calls", "http", "Call", "Made by");
        Table("Messages consumed", "serves", "message", "Message", "Handled by");
        Table("Messages published", "calls", "message", "Message", "Published by");
        Table("Queues and topics read", "serves", "queue", "Name", "Read by");
        Table("Queues and topics written", "calls", "queue", "Name", "Written by");
        Table("gRPC services served", "serves", "grpc", "Service", "Implemented by");
        Table("gRPC services called", "calls", "grpc", "Service", "Called by");
        Table("WCF services served", "serves", "wcf", "Contract", "Implemented by");
        Table("WCF services called", "calls", "wcf", "Contract", "Called by");
        return sb.ToString();
    }

    // ---------------------------------------------------------------- reading a file from another repository

    const int MaxDoors = 50_000;

    /// <summary>Text from another repository, made safe to put on a Markdown page: one line, no code marks, not long.</summary>
    public static string Clean(string? s, int max = 240)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(Math.Min(s.Length, max));
        foreach (var c in s)
        {
            if (sb.Length >= max) { sb.Append('…'); break; }
            sb.Append(char.IsControl(c) ? ' ' : c is '`' or '|' or '[' or ']' or '<' or '>' ? '_' : c);
        }
        return sb.ToString().Trim();
    }

    /// <summary>Reads a boundary.json. The file may come from a repository we do not control, so nothing in it
    /// is trusted: unknown shapes are skipped and every string is cleaned.</summary>
    public static List<Door> Parse(string json)
    {
        var doors = new List<Door>();
        using var doc = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 8 });
        if (doc.RootElement.ValueKind != JsonValueKind.Object) throw new JsonException("not a boundary file");
        static string? Str(JsonElement o, string name) => o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        static bool Flag(JsonElement o, string name) => o.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;
        foreach (var dir in new[] { "serves", "calls" })
        {
            if (!doc.RootElement.TryGetProperty(dir, out var list) || list.ValueKind != JsonValueKind.Array) continue;
            foreach (var o in list.EnumerateArray())
            {
                if (doors.Count >= MaxDoors) return doors;
                if (o.ValueKind != JsonValueKind.Object) continue;
                var kind = Str(o, "kind");
                var key = Clean(Str(o, "key"));
                if (kind is not ("http" or "message" or "queue" or "grpc" or "wcf") || key.Length == 0) continue;
                int? line = o.TryGetProperty("line", out var l) && l.ValueKind == JsonValueKind.Number && l.TryGetInt32(out var n) ? n : null;
                var file = Clean(Str(o, "file"));
                var host = Clean(Str(o, "host"));
                doors.Add(new Door(dir, kind, key, Clean(Str(o, "text")) is { Length: > 0 } t ? t : key, Clean(Str(o, "member")),
                                   file.Length > 0 ? file : null, line, Clean(Str(o, "via"), 60), host.Length > 0 ? host : null,
                                   Flag(o, "partial"), Flag(o, "inferred")));
            }
        }
        return doors;
    }
}
