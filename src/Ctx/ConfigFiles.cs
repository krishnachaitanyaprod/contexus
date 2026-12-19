using System.Text;
using System.Text.Json;
using System.Xml;
using System.Xml.Linq;

namespace Ctx;

/// <summary>The values of the config keys that are safe to know (no secrets), with where each was set, so an
/// address or a queue name the code takes from configuration can be filled in.</summary>
public sealed class ConfigStore
{
    readonly Dictionary<string, List<(string Dir, int Rank, string Value)>> _values = new(StringComparer.OrdinalIgnoreCase);

    public void Add(string key, string dir, int rank, string value)
    {
        if (value.Length == 0 || value.Contains(Redact.Mark, StringComparison.Ordinal)) return;
        if (!_values.TryGetValue(key, out var list)) _values[key] = list = [];
        list.Add((dir, rank, value));
    }

    /// <summary>The value a key has for the code in a file. A repository can hold several services, each with
    /// its own settings, so the settings nearest to the code win; a key set only somewhere else counts when
    /// every place agrees on the value.</summary>
    public string? Get(string key, string codeFile)
    {
        if (!_values.TryGetValue(key, out var list)) return null;
        var near = list.Where(v => v.Dir.Length == 0 || codeFile.StartsWith(v.Dir + "/", StringComparison.OrdinalIgnoreCase)).ToList();
        if (near.Count > 0)
        {
            var deepest = near.Max(v => v.Dir.Length);
            return near.Where(v => v.Dir.Length == deepest).OrderBy(v => v.Rank).First().Value;
        }
        var best = list.Min(v => v.Rank);
        var values = list.Where(v => v.Rank == best).Select(v => v.Value).Distinct(StringComparer.Ordinal).ToList();
        return values.Count == 1 ? values[0] : null;
    }
}

/// <summary>
/// Reads the settings files of a repository: appsettings*.json, web.config and app.config, local.settings.json,
/// launchSettings.json, .env files. For each key it records the name, the file and line, and the value when the
/// value is not a secret. Files that hold data (seed files, fixtures, dumps) are not settings and are not opened.
///   config_file --sets--> config_key      value, environment
/// </summary>
public static class ConfigFiles
{
    const int MaxKeysPerFile = 2000;
    const int MaxValue = 200;

    public static string KeyId(string key) => "config:key:" + key.ToLowerInvariant();

    public static ConfigStore Read(string root, Facts facts)
    {
        var store = new ConfigStore();
        // Values come only from settings files git tracks, and never from .env files: those hold what one machine or
        // one deployment uses (often real hosts and secrets), which must not reach a context people commit and share.
        var tracked = facts.Tracked ??= TrackedFiles(root);
        foreach (var path in Loader.FindFiles(root, f => Kind(Path.GetFileName(f)) != null).Order(StringComparer.Ordinal))
        {
            var rel = Path.GetRelativePath(root, path).Replace('\\', '/');
            var name = Path.GetFileName(path);
            var kind = Kind(name)!;
            var file = facts.Entity($"config:file:{rel}", "config_file", rel, rel, 1);
            file.Attrs["format"] = kind;
            var environment = Environment(name);
            if (environment != null) file.Attrs["environment"] = environment;
            var keepValues = kind != "environment file" && (tracked == null || tracked.Contains(rel));
            if (!keepValues) file.Attrs["values"] = kind == "environment file" ? "left out: an environment file" : "left out: not tracked by git";
            List<(string Key, string? Value, int Line)> rows;
            try
            {
                rows = kind switch
                {
                    "appsettings" => Json(File.ReadAllBytes(path), ""),
                    "Azure Functions settings" => Json(File.ReadAllBytes(path), "").Select(r => (r.Key.StartsWith("Values:", StringComparison.OrdinalIgnoreCase) ? r.Key[7..] : r.Key, r.Value, r.Line)).ToList(),
                    "launch settings" => Launch(File.ReadAllBytes(path), keepValues ? file : new Entity { Id = file.Id, Kind = file.Kind, Name = file.Name }),
                    "environment file" => Env(File.ReadAllLines(path)),
                    _ => Xml(path, file, facts, rel),
                };
            }
            catch (Exception e) when (e is JsonException or XmlException or IOException or UnauthorizedAccessException or InvalidOperationException)
            {
                facts.Gap("settings file not readable", file.Id, rel, 1, e.Message.Split('\n')[0]);
                continue;
            }
            facts.Files[rel] = Facts.FileHash(path);
            var dir = Path.GetDirectoryName(rel)?.Replace('\\', '/') ?? "";
            if (kind == "launch settings") dir = Path.GetDirectoryName(dir)?.Replace('\\', '/') ?? ""; // Properties/launchSettings.json speaks for the project above it
            var rank = kind switch
            {
                "environment file" => 2,
                "launch settings" => 3,
                _ => environment == null ? 0 : environment.Equals("Development", StringComparison.OrdinalIgnoreCase) ? 1 : 4,
            };
            if (rows.Count > MaxKeysPerFile)
            {
                facts.Gap("settings file has more keys than are recorded", file.Id, rel, 1, $"{rows.Count} keys, the first {MaxKeysPerFile} are kept");
                rows = rows.Take(MaxKeysPerFile).ToList();
            }
            foreach (var (rawKey, value, line) in rows)
            {
                var key = rawKey.Replace("__", ":");
                var edge = facts.Edge(file.Id, "sets", facts.Entity(KeyId(key), "config_key", key).Id, rel, line);
                if (environment != null) edge.Attrs["environment"] = environment;
                if (value == null || !keepValues) continue;
                var safe = Redact.Setting(key, value);
                if (safe == null) continue;
                if (safe.Length > MaxValue) safe = safe[..MaxValue] + "…";
                edge.Attrs["value"] = safe;
                store.Add(key, dir, rank, safe.Length > MaxValue ? "" : safe);
            }
        }
        return store;
    }

    /// <summary>The files git tracks under the root, or null when the root is not in a git checkout.</summary>
    internal static HashSet<string>? TrackedFiles(string root)
    {
        var list = Indexer.Git(root, "-c", "core.quotepath=off", "ls-files", "-z");
        return list == null ? null : new HashSet<string>(list.Split('\0', StringSplitOptions.RemoveEmptyEntries), StringComparer.Ordinal);
    }

    static string? Kind(string name)
    {
        var n = name.ToLowerInvariant();
        if (n.StartsWith("appsettings", StringComparison.Ordinal) && n.EndsWith(".json", StringComparison.Ordinal)) return "appsettings";
        if (n == "local.settings.json") return "Azure Functions settings";
        if (n == "launchsettings.json") return "launch settings";
        if (n is "web.config" or "app.config" || ((n.StartsWith("web.", StringComparison.Ordinal) || n.StartsWith("app.", StringComparison.Ordinal)) && n.EndsWith(".config", StringComparison.Ordinal))) return "XML config";
        if (n == ".env" || n.StartsWith(".env.", StringComparison.Ordinal)) return "environment file";
        return null;
    }

    /// <summary>appsettings.Production.json -> Production, Web.Release.config -> Release, .env.staging -> staging.</summary>
    static string? Environment(string name)
    {
        var parts = name.Split('.', StringSplitOptions.RemoveEmptyEntries);
        if (name.StartsWith(".env.", StringComparison.OrdinalIgnoreCase)) return parts.Length > 1 ? parts[^1] : null;
        return parts.Length == 3 && parts[0].ToLowerInvariant() is "appsettings" or "web" or "app" ? parts[1] : null;
    }

    // ---------------------------------------------------------------- JSON

    static Func<long, int> Lines(ReadOnlySpan<byte> bytes)
    {
        var starts = new List<long> { 0 };
        for (var i = 0; i < bytes.Length; i++) if (bytes[i] == (byte)'\n') starts.Add(i + 1);
        return offset =>
        {
            var at = starts.BinarySearch(offset);
            return at >= 0 ? at + 1 : ~at;
        };
    }

    static List<(string Key, string? Value, int Line)> Json(byte[] bytes, string prefix)
    {
        ReadOnlySpan<byte> span = bytes;
        var bom = span.StartsWith(Encoding.UTF8.Preamble) ? 3 : 0;
        var line = Lines(span);
        var rows = new List<(string, string?, int)>();
        var reader = new Utf8JsonReader(span[bom..], new JsonReaderOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true, MaxDepth = 32 });
        if (reader.Read()) Walk(ref reader, prefix, rows, line, bom);
        return rows;
    }

    static void Walk(ref Utf8JsonReader r, string prefix, List<(string, string?, int)> rows, Func<long, int> line, int bom)
    {
        var at = line(r.TokenStartIndex + bom);
        switch (r.TokenType)
        {
            case JsonTokenType.StartObject:
                while (r.Read() && r.TokenType != JsonTokenType.EndObject)
                {
                    var name = r.GetString() ?? "";
                    if (!r.Read()) return;
                    Walk(ref r, prefix.Length == 0 ? name : prefix + ":" + name, rows, line, bom);
                }
                break;
            case JsonTokenType.StartArray:
                var n = 0;
                while (r.Read() && r.TokenType != JsonTokenType.EndArray)
                {
                    // A long list in a settings file is data more than it is settings: the first few say what it is.
                    if (n < 20) Walk(ref r, $"{prefix}:{n}", rows, line, bom);
                    else r.Skip();
                    n++;
                }
                break;
            case JsonTokenType.String: rows.Add((prefix, r.GetString(), at)); break;
            case JsonTokenType.Number: rows.Add((prefix, Encoding.UTF8.GetString(r.ValueSpan), at)); break;
            case JsonTokenType.True: rows.Add((prefix, "true", at)); break;
            case JsonTokenType.False: rows.Add((prefix, "false", at)); break;
            case JsonTokenType.Null: rows.Add((prefix, null, at)); break;
        }
    }

    /// <summary>Properties/launchSettings.json: how the project is started on a developer's machine. The
    /// environment variables of each profile are settings; the addresses it listens on go on the file.</summary>
    static List<(string Key, string? Value, int Line)> Launch(byte[] bytes, Entity file)
    {
        var rows = new List<(string, string?, int)>();
        var urls = new List<string>();
        foreach (var (key, value, line) in Json(bytes, ""))
        {
            var parts = key.Split(':');
            if (parts.Length >= 4 && parts[0] == "profiles" && parts[2] == "environmentVariables") rows.Add((string.Join(':', parts[3..]), value, line));
            else if (parts.Length == 3 && parts[0] == "profiles" && parts[2] == "applicationUrl" && value != null)
                urls.AddRange(value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(u => Redact.Value(u)));
        }
        if (urls.Count > 0) file.Attrs["listens_on"] = urls.Distinct().Order(StringComparer.Ordinal).ToList();
        return rows;
    }

    // ---------------------------------------------------------------- .env

    static List<(string Key, string? Value, int Line)> Env(string[] lines)
    {
        var rows = new List<(string, string?, int)>();
        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i].Trim();
            if (line.StartsWith("export ", StringComparison.Ordinal)) line = line[7..].TrimStart();
            var eq = line.IndexOf('=');
            if (line.Length == 0 || line[0] == '#' || eq <= 0) continue;
            rows.Add((line[..eq].Trim(), line[(eq + 1)..].Trim().Trim('"', '\''), i + 1));
        }
        return rows;
    }

    // ---------------------------------------------------------------- web.config, app.config

    static List<(string Key, string? Value, int Line)> Xml(string path, Entity file, Facts facts, string rel)
    {
        var rows = new List<(string, string?, int)>();
        // No DTDs and no external entities: the file comes from the repository, not from us.
        using var reader = XmlReader.Create(path, new XmlReaderSettings { DtdProcessing = DtdProcessing.Ignore, XmlResolver = null });
        var doc = XDocument.Load(reader, LoadOptions.SetLineInfo);
        static int Line(XObject o) => ((IXmlLineInfo)o).LineNumber;
        foreach (var add in doc.Descendants().Where(e => e.Name.LocalName == "add" && e.Parent?.Name.LocalName == "appSettings"))
            if (add.Attribute("key")?.Value is { Length: > 0 } key) rows.Add(("appSettings:" + key, add.Attribute("value")?.Value, Line(add)));
        foreach (var add in doc.Descendants().Where(e => e.Name.LocalName == "add" && e.Parent?.Name.LocalName == "connectionStrings"))
            if (add.Attribute("name")?.Value is { Length: > 0 } name) rows.Add(("ConnectionStrings:" + name, add.Attribute("connectionString")?.Value, Line(add)));

        // WCF: the services this application offers and the ones it calls, as its config names them.
        static string Short(string contract) => contract[(contract.LastIndexOf('.') + 1)..];
        foreach (var endpoint in doc.Descendants().Where(e => e.Name.LocalName == "endpoint" && e.Attribute("contract") != null))
        {
            var contract = Short(endpoint.Attribute("contract")!.Value);
            if (contract.Length == 0 || contract == "IMetadataExchange") continue;
            var serves = endpoint.Parent?.Name.LocalName == "service";
            if (!serves && endpoint.Parent?.Name.LocalName != "client") continue;
            var edge = facts.Edge(file.Id, serves ? "serves_wcf" : "calls_wcf", facts.Entity($"wcf:service:{contract}", "wcf_service", contract).Id, rel, Line(endpoint));
            edge.Attrs["via"] = "WCF endpoint in config";
            if (endpoint.Attribute("address")?.Value is { Length: > 0 } address)
            {
                edge.Attrs["text"] = $"{contract} at {Redact.Value(address)}";
                if (Routes.CallPath(Redact.Value(address)).Host is { } host) edge.Attrs["host"] = host;
            }
        }
        return rows;
    }
}
