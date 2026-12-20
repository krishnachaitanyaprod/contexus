using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace Ctx;

/// <summary>One way in or out of a repository: a route it serves, a route it calls, a message it consumes or publishes.</summary>
/// <param name="Dir">"serves" (others reach this repository through it) or "calls" (this repository reaches out).</param>
/// <param name="Kind">http, message, queue, grpc or wcf.</param>
/// <param name="Key">What is matched between repositories: "GET /orders/{}", a message type, a queue name, a gRPC service.</param>
public sealed record Door(string Dir, string Kind, string Key, string Text, string Member, string? File, int? Line,
                          string Via, string? Host, bool Partial, bool Inferred)
{
    /// <summary>For a way in: what the code behind it uses of what comes in and what it does, so that another
    /// repository can see more than where its consumer is. Not part of what makes two doors the same door.</summary>
    public Acts Does { get; init; } = Acts.None;
}

/// <summary>One thing the code behind a way in does, with where.</summary>
/// <param name="What">uses (a member of the message or request), reads or writes (a table), publishes, enqueues, calls.</param>
public sealed record Act(string What, string Name, string? Op, string? File, int? Line, bool Inferred);

/// <summary>What a door's code does: at most <see cref="Most"/> acts, and how many more there were.</summary>
public sealed class Acts : List<Act>
{
    public const int Most = 24;
    public static readonly Acts None = [];
    public int More { get; set; }
    /// <summary>True when the reader that wrote this records which members of what comes in the code reads. Without it an empty list of uses says nothing.</summary>
    public bool ReadsRecorded { get; set; }
    /// <summary>The members the message (or the data a route takes) has in this repository's own copy of it: Type.Member.</summary>
    public List<string> Carries { get; } = [];
    public int CarriesMore { get; set; }
    /// <summary>Where the whole object is given to code that was not followed: what is read there is not known.</summary>
    public List<Act> HandedOn { get; } = [];
    public const int MostCarried = 40, MostHanded = 8;
    public bool Any => Count > 0 || ReadsRecorded || Carries.Count > 0 || HandedOn.Count > 0;
    public override bool Equals(object? other) => other is Acts; // two doors differing only here are one door
    public override int GetHashCode() => 0;
}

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
        var from = facts.Edges.Values.ToLookup(e => e.Src, StringComparer.Ordinal);
        var ownerOf = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var m in facts.Edges.Values.Where(e => e.Rel == "has_member")) ownerOf.TryAdd(m.Dst, m.Src);
        var doors = facts.Edges.Values.SelectMany(e => From(facts, e).Select(d => d.Dir == "serves" ? d with { Does = DoesOf(facts, e, d.Kind, from, ownerOf) } : d)).ToList();
        // One door from two edges keeps the fuller account.
        doors = doors.GroupBy(d => d).Select(g => g.OrderByDescending(d => d.Does.Count + d.Does.More).First()).ToList();
        return doors.OrderBy(d => d.Dir, StringComparer.Ordinal).ThenBy(d => d.Kind, StringComparer.Ordinal)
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

    static readonly Dictionary<string, string> Effects = new(StringComparer.Ordinal)
    {
        ["writes_table"] = "writes", ["reads_table"] = "reads", ["publishes"] = "publishes", ["enqueues"] = "enqueues",
        ["calls_http"] = "calls", ["calls_grpc"] = "calls",
    };
    const int Reach = 3, MostReached = 80;

    /// <summary>
    /// What the code behind a way in does, from the facts already read: the handler and what it calls, to three
    /// calls away. "uses" are members of the message (or of the data classes the handler takes) that this code reads.
    /// A member handed on as a whole object, or read by reflection or serialisation, is not seen: an empty list is
    /// not "nothing is read".
    /// </summary>
    static Acts DoesOf(Facts facts, Edge door, string kind, ILookup<string, Edge> from, Dictionary<string, string> ownerOf)
    {
        var start = door.Attrs.GetValueOrDefault("handler") as string ?? door.Src;
        var depth = new Dictionary<string, int>(StringComparer.Ordinal) { [start] = 0 };
        var order = new List<string> { start };
        for (var i = 0; i < order.Count && order.Count < MostReached; i++)
        {
            if (depth[order[i]] >= Reach) continue;
            foreach (var c in from[order[i]].Where(x => x.Rel is "calls" or "resolves_to" && !x.Attrs.ContainsKey("test"))
                         .OrderBy(x => x.File, StringComparer.Ordinal).ThenBy(x => x.Line).ThenBy(x => x.Dst, StringComparer.Ordinal))
                if (facts.Entities.TryGetValue(c.Dst, out var to) && to.File != null && to.Kind != "external" && depth.TryAdd(c.Dst, depth[order[i]] + 1)) order.Add(c.Dst);
        }

        // The classes that carry what comes in: the message, or the data classes the handler takes; then their bases and the classes of their members.
        bool Data(string type) => facts.Entities.TryGetValue(type, out var t) && t.File != null && t.Kind is "class" or "record" or "struct" or "interface"
                                  && !from[type].Any(m => m.Rel == "has_member" && facts.Entities.TryGetValue(m.Dst, out var member) && member.Kind == "method");
        var carried = new HashSet<string>(StringComparer.Ordinal);
        void Take(string type, int level)
        {
            if (level > 3 || !facts.Entities.TryGetValue(type, out var t) || t.File == null || !carried.Add(type)) return;
            foreach (var x in from[type])
            {
                if (x.Rel == "inherits") Take(x.Dst, level + 1);
                if (x.Rel == "has_member") foreach (var u in from[x.Dst].Where(u => u.Rel == "uses_type" && Data(u.Dst))) Take(u.Dst, level + 1);
            }
        }
        if (kind is "message" or "queue") Take(door.Dst, 0);
        else foreach (var u in from[start].Where(u => u.Rel == "uses_type" && Data(u.Dst))) Take(u.Dst, 0);

        static string Short(string name) => string.Join('.', name.Split('.').TakeLast(2));
        var uses = new List<Act>();
        var effects = new List<Act>();
        foreach (var id in order)
            foreach (var e in from[id].Where(e => !e.Attrs.ContainsKey("test")).OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line).ThenBy(e => e.Dst, StringComparer.Ordinal))
            {
                if (!facts.Entities.TryGetValue(e.Dst, out var dst)) continue;
                if (e.Rel == "uses" && ownerOf.TryGetValue(e.Dst, out var owner) && carried.Contains(owner))
                {
                    if (!uses.Any(a => a.Name == Short(dst.Name))) uses.Add(new Act("uses", Short(dst.Name), null, e.File, e.Line, e.Provenance == "inferred"));
                }
                else if (Effects.TryGetValue(e.Rel, out var what) && e.Id != door.Id)
                {
                    var name = e.Rel == "calls_http" ? e.Attrs.GetValueOrDefault("text") as string ?? dst.Name : dst.Name;
                    var op = e.Attrs.GetValueOrDefault("op") as string;
                    if (!effects.Any(a => a.What == what && a.Name == name && a.Op == op)) effects.Add(new Act(what, name, op, e.File, e.Line, e.Provenance == "inferred"));
                }
            }
        var all = uses.Concat(effects).ToList();
        var acts = new Acts { More = Math.Max(0, all.Count - Acts.Most), ReadsRecorded = true };
        acts.AddRange(all.Take(Acts.Most));
        // What its own copy of the message carries: the members a sender may fill, read here or not.
        var members = carried.OrderBy(t => t, StringComparer.Ordinal).SelectMany(t => from[t].Where(m => m.Rel == "has_member")
                .Select(m => facts.Entities.TryGetValue(m.Dst, out var member) && member.Kind is "property" or "field" ? Short(member.Name) : null).OfType<string>().Order(StringComparer.Ordinal))
            .Distinct(StringComparer.Ordinal).ToList();
        acts.Carries.AddRange(members.Take(Acts.MostCarried));
        acts.CarriesMore = Math.Max(0, members.Count - Acts.MostCarried);
        // Given whole to a call that the walk above did not enter (another package, or more than three calls away): unknown from here on.
        var walked = order.ToHashSet(StringComparer.Ordinal);
        foreach (var id in order)
            foreach (var e in from[id].Where(e => e.Rel == "hands_on" && carried.Contains(e.Dst) && !e.Attrs.ContainsKey("test")).OrderBy(e => e.File, StringComparer.Ordinal).ThenBy(e => e.Line))
            {
                var names = e.Attrs.GetValueOrDefault("to") as IEnumerable<object> ?? (e.Attrs.GetValueOrDefault("to") as IEnumerable<string>)?.Cast<object>() ?? [];
                var ids = (e.Attrs.GetValueOrDefault("to_ids") as IEnumerable<string>)?.ToList() ?? (e.Attrs.GetValueOrDefault("to_ids") as IEnumerable<object>)?.Select(x => x.ToString()!).ToList() ?? [];
                var followed = ids.Where(walked.Contains).Select(i => facts.Entities.TryGetValue(i, out var m) ? string.Join('.', m.Name.Split('(')[0].Split('.').TakeLast(2)) : "").ToHashSet(StringComparer.Ordinal);
                foreach (var name in names.Select(n => n.ToString()!).Where(n => !followed.Contains(n)).Order(StringComparer.Ordinal))
                    if (acts.HandedOn.Count < Acts.MostHanded && !acts.HandedOn.Any(a => a.Name == name)) acts.HandedOn.Add(new Act("hands_on", name, null, e.File, e.Line, false));
            }
        return acts;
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
                    if (d.Does.ReadsRecorded) w.WriteBoolean("reads_recorded", true);
                    if (d.Does.Carries.Count > 0)
                    {
                        w.WriteStartArray("carries");
                        foreach (var m in d.Does.Carries) w.WriteStringValue(m);
                        w.WriteEndArray();
                        if (d.Does.CarriesMore > 0) w.WriteNumber("carries_more", d.Does.CarriesMore);
                    }
                    if (d.Does.HandedOn.Count > 0)
                    {
                        w.WriteStartArray("handed_on");
                        foreach (var a in d.Does.HandedOn)
                        {
                            w.WriteStartObject();
                            w.WriteString("to", a.Name);
                            if (a.File != null) w.WriteString("file", a.File);
                            if (a.Line != null) w.WriteNumber("line", a.Line.Value);
                            w.WriteEndObject();
                        }
                        w.WriteEndArray();
                    }
                    if (d.Does.Count > 0)
                    {
                        w.WriteStartArray("does");
                        foreach (var a in d.Does)
                        {
                            w.WriteStartObject();
                            w.WriteString("what", a.What);
                            w.WriteString("name", a.Name);
                            if (a.Op != null) w.WriteString("op", a.Op);
                            if (a.File != null) w.WriteString("file", a.File);
                            if (a.Line != null) w.WriteNumber("line", a.Line.Value);
                            if (a.Inferred) w.WriteBoolean("inferred", true);
                            w.WriteEndObject();
                        }
                        w.WriteEndArray();
                        if (d.Does.More > 0) w.WriteNumber("does_more", d.Does.More);
                    }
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
                var does = new Acts();
                if (o.TryGetProperty("does", out var list2) && list2.ValueKind == JsonValueKind.Array)
                {
                    foreach (var a in list2.EnumerateArray())
                    {
                        if (does.Count >= Acts.Most) break;
                        if (a.ValueKind != JsonValueKind.Object || Str(a, "what") is not ("uses" or "reads" or "writes" or "publishes" or "enqueues" or "calls") || Clean(Str(a, "name")) is not { Length: > 0 } actName) continue;
                        int? actLine = a.TryGetProperty("line", out var al) && al.ValueKind == JsonValueKind.Number && al.TryGetInt32(out var an) ? an : null;
                        does.Add(new Act(Str(a, "what")!, actName, Clean(Str(a, "op"), 40) is { Length: > 0 } op ? op : null, Clean(Str(a, "file")) is { Length: > 0 } af ? af : null, actLine, Flag(a, "inferred")));
                    }
                    if (o.TryGetProperty("does_more", out var dm) && dm.ValueKind == JsonValueKind.Number && dm.TryGetInt32(out var more) && more > 0) does.More = more;
                }
                if (Flag(o, "reads_recorded")) does.ReadsRecorded = true;
                if (o.TryGetProperty("carries", out var carriesList) && carriesList.ValueKind == JsonValueKind.Array)
                    foreach (var m in carriesList.EnumerateArray())
                        if (does.Carries.Count < Acts.MostCarried && m.ValueKind == JsonValueKind.String && Clean(m.GetString(), 120) is { Length: > 0 } carriedName) does.Carries.Add(carriedName);
                if (o.TryGetProperty("carries_more", out var cm) && cm.ValueKind == JsonValueKind.Number && cm.TryGetInt32(out var carriesMore) && carriesMore > 0) does.CarriesMore = carriesMore;
                if (o.TryGetProperty("handed_on", out var handedList) && handedList.ValueKind == JsonValueKind.Array)
                    foreach (var h in handedList.EnumerateArray())
                    {
                        if (does.HandedOn.Count >= Acts.MostHanded || h.ValueKind != JsonValueKind.Object || Clean(Str(h, "to"), 120) is not { Length: > 0 } toName) continue;
                        int? handedLine = h.TryGetProperty("line", out var hl) && hl.ValueKind == JsonValueKind.Number && hl.TryGetInt32(out var hn) ? hn : null;
                        does.HandedOn.Add(new Act("hands_on", toName, null, Clean(Str(h, "file")) is { Length: > 0 } hf ? hf : null, handedLine, false));
                    }
                doors.Add(new Door(dir, kind, key, Clean(Str(o, "text")) is { Length: > 0 } t ? t : key, Clean(Str(o, "member")),
                                   file.Length > 0 ? file : null, line, Clean(Str(o, "via"), 60), host.Length > 0 ? host : null,
                                   Flag(o, "partial"), Flag(o, "inferred")) { Does = does });
            }
        }
        return doors;
    }
}
