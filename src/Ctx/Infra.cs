using System.Text.RegularExpressions;
using YamlDotNet.Core;
using YamlDotNet.RepresentationModel;

namespace Ctx;

/// <summary>
/// Reads how the code is built, packaged and run: Dockerfiles, docker-compose files, Kubernetes manifests,
/// build pipelines (GitHub Actions, Azure Pipelines, GitLab), Bicep and Terraform files. Names, images, ports
/// and the names of settings are kept; a setting's value goes through the same masking as every other value.
///   dockerfile --packages--> project              compose_service --builds--> dockerfile
///   compose_service / k8s_resource --sets--> config_key
/// </summary>
public static partial class Infra
{
    public static void Read(string root, Facts facts)
    {
        facts.Tracked ??= ConfigFiles.TrackedFiles(root);
        BuildFiles(root, facts);
        // Database files hold rows, not code: they are never opened, only named.
        var data = Loader.FindFiles(root, f => DataFile().IsMatch(f)).Select(f => Rel(root, f)).Order(StringComparer.Ordinal).ToList();
        if (data.Count > 0) facts.Gap("database files: they hold data, so they are never opened", null, data[0], null,
            $"{data.Count} file{(data.Count == 1 ? "" : "s")}: {string.Join(", ", data.Take(5))}{(data.Count > 5 ? ", …" : "")}");
        var dockerfiles = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase); // repo path -> entity id
        var files = Loader.FindFiles(root, f => Kind(root, f) != null).Order(StringComparer.Ordinal).ToList();
        foreach (var path in files.Where(f => Kind(root, f) == "dockerfile"))
        {
            var rel = Rel(root, path);
            try { dockerfiles[rel] = Dockerfile(path, rel, facts); facts.Files[rel] = Facts.FileHash(path); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { facts.Gap("infrastructure file not readable", null, rel, 1, e.Message); }
        }
        foreach (var path in files)
        {
            var kind = Kind(root, path)!;
            if (kind == "dockerfile") continue;
            var rel = Rel(root, path);
            try
            {
                if (kind == "bicep") Bicep(File.ReadAllLines(path), rel, facts);
                else if (kind == "terraform") Terraform(File.ReadAllLines(path), rel, facts);
                else if (!Yaml(path, rel, kind, facts, dockerfiles)) continue;
                facts.Files[rel] = Facts.FileHash(path);
            }
            catch (YamlException e)
            {
                // Helm templates are YAML only after they are rendered; anything else that fails is worth a line.
                if (!File.ReadAllText(path).Contains("{{", StringComparison.Ordinal))
                    facts.Gap("infrastructure file not readable", null, rel, (int)e.Start.Line, e.Message.Split('\n')[0]);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { facts.Gap("infrastructure file not readable", null, rel, 1, e.Message); }
        }
    }

    /// <summary>The files that set things for every project at once: the SDK in global.json, the package
    /// versions in Directory.Packages.props, the shared settings in Directory.Build.props.</summary>
    static void BuildFiles(string root, Facts facts)
    {
        foreach (var path in Loader.FindFiles(root, f => Path.GetFileName(f).ToLowerInvariant() is "global.json" or "directory.packages.props" or "directory.build.props" or "directory.build.targets").Order(StringComparer.Ordinal))
        {
            var rel = Rel(root, path);
            try
            {
                var e = facts.Entity($"infra:build:{rel}", "build_file", rel, rel, 1);
                if (path.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
                {
                    using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllText(path), new System.Text.Json.JsonDocumentOptions { CommentHandling = System.Text.Json.JsonCommentHandling.Skip, AllowTrailingCommas = true });
                    if (doc.RootElement.TryGetProperty("sdk", out var sdk) && sdk.ValueKind == System.Text.Json.JsonValueKind.Object)
                        foreach (var p in sdk.EnumerateObject()) e.Attrs["sdk_" + System.Text.RegularExpressions.Regex.Replace(p.Name, "([a-z])([A-Z])", "$1_$2").ToLowerInvariant()] = p.Value.ToString();
                    if (doc.RootElement.TryGetProperty("msbuild-sdks", out var sdks) && sdks.ValueKind == System.Text.Json.JsonValueKind.Object)
                        e.Attrs["msbuild_sdks"] = sdks.EnumerateObject().Select(p => $"{p.Name} {p.Value}").ToList();
                }
                else
                {
                    var doc = System.Xml.Linq.XDocument.Load(path);
                    // A version written as $(AspNetVersion) is filled in from the same file, where it is set.
                    var set = doc.Descendants().Where(x => x.Name.LocalName == "PropertyGroup").SelectMany(g => g.Elements()).Where(x => !x.HasElements)
                        .GroupBy(x => x.Name.LocalName, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.Last().Value.Trim(), StringComparer.OrdinalIgnoreCase);
                    string Fill(string? text) => System.Text.RegularExpressions.Regex.Replace(text ?? "", @"\$\((\w+)\)", m => set.GetValueOrDefault(m.Groups[1].Value, m.Value));
                    var packages = doc.Descendants().Where(x => x.Name.LocalName is "PackageVersion" or "GlobalPackageReference" or "PackageReference")
                        .Select(x => $"{x.Attribute("Include")?.Value ?? x.Attribute("Update")?.Value} {Fill(x.Attribute("Version")?.Value)}".Trim()).Where(x => x.Length > 0).Distinct().Order(StringComparer.Ordinal).ToList();
                    if (packages.Count > 0) e.Attrs["packages"] = packages;
                    var settings = doc.Descendants().Where(x => x.Name.LocalName == "PropertyGroup").SelectMany(g => g.Elements()).Where(x => !x.HasElements && x.Value.Trim().Length > 0)
                        .Select(x => Redact.Setting(x.Name.LocalName, x.Value.Trim()) is { } v ? $"{x.Name.LocalName} = {v}" : x.Name.LocalName).Distinct().ToList();
                    if (settings.Count > 0) e.Attrs["settings"] = settings;
                }
                facts.Files[rel] = Facts.FileHash(path);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Text.Json.JsonException or System.Xml.XmlException) { facts.Gap("infrastructure file not readable", null, rel, 1, e.Message.Split('\n')[0]); }
        }
    }

    internal static string Rel(string root, string path) => Path.GetRelativePath(root, path).Replace('\\', '/');

    static string? Kind(string root, string path)
    {
        var name = Path.GetFileName(path).ToLowerInvariant();
        if (name == "dockerfile" || name.StartsWith("dockerfile.", StringComparison.Ordinal) || name.EndsWith(".dockerfile", StringComparison.Ordinal)) return "dockerfile";
        if (name.EndsWith(".bicep", StringComparison.Ordinal)) return "bicep";
        if (name.EndsWith(".tf", StringComparison.Ordinal)) return "terraform";
        if (!name.EndsWith(".yml", StringComparison.Ordinal) && !name.EndsWith(".yaml", StringComparison.Ordinal)) return null;
        var rel = Rel(root, path).ToLowerInvariant();
        if (rel.Contains(".github/workflows/", StringComparison.Ordinal)) return "GitHub Actions";
        if (name.StartsWith("docker-compose", StringComparison.Ordinal) || name.StartsWith("compose", StringComparison.Ordinal)) return "compose";
        if (name == ".gitlab-ci.yml") return "GitLab CI";
        if (name.StartsWith("azure-pipelines", StringComparison.Ordinal) || rel.Contains("/pipelines/", StringComparison.Ordinal) || rel.StartsWith("pipelines/", StringComparison.Ordinal) || rel.Contains(".azuredevops/", StringComparison.Ordinal)) return "Azure Pipelines";
        return "yaml"; // decided by what is inside: a Kubernetes manifest has apiVersion and kind
    }

    // ---------------------------------------------------------------- Dockerfile

    [GeneratedRegex(@"\.(sqlite3?|db3?|mdb|accdb|mdf|ldf|realm|duckdb)$", RegexOptions.IgnoreCase)]
    private static partial Regex DataFile();

    [GeneratedRegex(@"[\w.\-]+\.dll", RegexOptions.IgnoreCase)]
    private static partial Regex Dll();

    static string Dockerfile(string path, string rel, Facts facts)
    {
        var e = facts.Entity($"infra:dockerfile:{rel}", "dockerfile", rel, rel, 1);
        var images = new List<string>();
        var ports = new List<string>();
        var stages = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var lines = File.ReadAllLines(path);
        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i].Trim();
            var space = line.IndexOf(' ');
            if (space < 0 || line[0] == '#') continue;
            var (word, rest) = (line[..space].ToUpperInvariant(), line[(space + 1)..].Trim());
            switch (word)
            {
                case "FROM":
                    var parts = rest.Split(' ', StringSplitOptions.RemoveEmptyEntries).Where(p => !p.StartsWith("--", StringComparison.Ordinal)).ToList();
                    if (parts.Count == 0) break;
                    if (!stages.Contains(parts[0]) && !images.Contains(parts[0])) images.Add(Redact.Text(parts[0]));
                    if (parts.Count >= 3 && parts[1].Equals("AS", StringComparison.OrdinalIgnoreCase)) stages.Add(parts[2]);
                    break;
                case "EXPOSE":
                    ports.AddRange(rest.Split(' ', StringSplitOptions.RemoveEmptyEntries));
                    break;
                case "ENTRYPOINT" or "CMD":
                    e.Attrs["starts"] = Redact.Value(rest);
                    // ENTRYPOINT ["dotnet", "Orders.Api.dll"] names the project this image runs.
                    if (Dll().Match(rest) is { Success: true } dll)
                    {
                        var assembly = Path.GetFileNameWithoutExtension(dll.Value);
                        var project = facts.Entities.Values.FirstOrDefault(p => p.Kind == "project" &&
                            (string.Equals(p.Attrs.GetValueOrDefault("assembly") as string, assembly, StringComparison.OrdinalIgnoreCase) || p.Name.Equals(assembly, StringComparison.OrdinalIgnoreCase)));
                        if (project != null) facts.Edge(e.Id, "packages", project.Id, rel, i + 1);
                    }
                    break;
            }
        }
        if (images.Count > 0) e.Attrs["base_images"] = images;
        if (ports.Count > 0) e.Attrs["exposes"] = ports.Distinct().ToList();
        return e.Id;
    }

    // ---------------------------------------------------------------- YAML

    static YamlNode? Get(YamlNode? node, string key) =>
        node is YamlMappingNode map && map.Children.TryGetValue(new YamlScalarNode(key), out var value) ? value : null;

    static string? Text(YamlNode? node) => (node as YamlScalarNode)?.Value;

    static IEnumerable<(string Key, YamlNode Value)> Pairs(YamlNode? node) =>
        node is YamlMappingNode map ? map.Children.Where(c => c.Key is YamlScalarNode).Select(c => (((YamlScalarNode)c.Key).Value ?? "", c.Value)) : [];

    static IEnumerable<YamlNode> Items(YamlNode? node) => node is YamlSequenceNode seq ? seq.Children : [];

    static int Line(YamlNode node) => (int)node.Start.Line;

    static bool Yaml(string path, string rel, string kind, Facts facts, Dictionary<string, string> dockerfiles)
    {
        var stream = new YamlStream();
        using (var reader = new StreamReader(path)) stream.Load(reader);
        var read = false;
        foreach (var doc in stream.Documents)
        {
            var root = doc.RootNode;
            if (kind == "compose" && Get(root, "services") is { } services) { Compose(services, rel, facts, dockerfiles); read = true; }
            else if (Text(Get(root, "apiVersion")) != null && Text(Get(root, "kind")) is { } k8s) { Kubernetes(root, k8s, rel, facts); read = true; }
            else if (kind is "GitHub Actions" or "Azure Pipelines" or "GitLab CI") { Pipeline(root, rel, kind, facts); read = true; }
            else if (kind == "yaml" && Get(root, "services") is { } alsoServices && Pairs(alsoServices).Any(s => Get(s.Value, "image") != null || Get(s.Value, "build") != null))
            { Compose(alsoServices, rel, facts, dockerfiles); read = true; }
        }
        return read;
    }

    /// <summary>A setting given to a container: the name always, the value when it is not a secret and the file is
    /// tracked by git (an untracked override holds what one machine uses).</summary>
    static void Setting(Facts facts, string src, string name, string? value, string rel, int line, string? from = null)
    {
        var key = name.Replace("__", ":");
        var edge = facts.Edge(src, "sets", facts.Entity(ConfigFiles.KeyId(key), "config_key", key).Id, rel, line);
        if (from != null) edge.Attrs["from"] = from;
        else if (value != null && (facts.Tracked == null || facts.Tracked.Contains(rel)))
        {
            var safe = Redact.Setting(key, value);
            if (safe != null) edge.Attrs["value"] = safe.Length > 200 ? safe[..200] + "…" : safe;
        }
    }

    static void Environment(Facts facts, string src, YamlNode? env, string rel)
    {
        // Either a map (KEY: value) or a list ("KEY=value").
        foreach (var (key, value) in Pairs(env)) Setting(facts, src, key, Text(value), rel, Line(value));
        foreach (var item in Items(env))
            if (Text(item) is { } pair)
            {
                var eq = pair.IndexOf('=');
                Setting(facts, src, eq < 0 ? pair : pair[..eq], eq < 0 ? null : pair[(eq + 1)..], rel, Line(item));
            }
    }

    static void Compose(YamlNode services, string rel, Facts facts, Dictionary<string, string> dockerfiles)
    {
        string Id(string name) => $"infra:compose:{rel}#{name}";
        var dir = Path.GetDirectoryName(rel)?.Replace('\\', '/') ?? "";
        foreach (var (name, node) in Pairs(services))
        {
            var e = facts.Entity(Id(name), "compose_service", name, rel, Line(node));
            if (Text(Get(node, "image")) is { } image) e.Attrs["image"] = Redact.Text(image);
            var ports = Items(Get(node, "ports")).Select(p => Text(p) ?? Text(Get(p, "published")) + ":" + Text(Get(p, "target"))).Where(p => !string.IsNullOrEmpty(p)).ToList();
            if (ports.Count > 0) e.Attrs["ports"] = ports;
            var build = Get(node, "build");
            var context = Text(build) ?? Text(Get(build, "context"));
            if (context != null)
            {
                var file = Text(Get(build, "dockerfile")) ?? "Dockerfile";
                // What the build may copy from: the folder, as the repository has it.
                // A folder outside the repository (../billing) stays outside: it is where another service's code is.
                e.Attrs["build_context"] = Normalize(Path.Combine(dir, context), keepOutside: true) is { Length: > 0 } folder ? Redact.Value(folder) : ".";
                var target = Normalize(Path.Combine(dir, context, file));
                // docker-compose resolves the Dockerfile against the build context, some files against the compose file.
                var found = dockerfiles.GetValueOrDefault(target) ?? dockerfiles.GetValueOrDefault(Normalize(Path.Combine(dir, file)));
                if (found != null) facts.Edge(e.Id, "builds", found, rel, Line(build!));
                else e.Attrs["build"] = Redact.Value(target);
            }
            var depends = Get(node, "depends_on");
            foreach (var other in Items(depends).Select(Text).Concat(Pairs(depends).Select(p => (string?)p.Key)).Where(o => !string.IsNullOrEmpty(o)))
                facts.Edge(e.Id, "depends_on", facts.Entity(Id(other!), "compose_service", other!, rel, null).Id, rel, Line(depends!));
            Environment(facts, e.Id, Get(node, "environment"), rel);
        }
    }

    static string Normalize(string path, bool keepOutside = false)
    {
        var parts = new List<string>();
        foreach (var p in path.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (p == ".") continue;
            if (p == ".." && parts.Count > 0 && parts[^1] != "..") parts.RemoveAt(parts.Count - 1);
            else if (p != ".." || keepOutside) parts.Add(p);
        }
        return string.Join('/', parts);
    }

    static void Kubernetes(YamlNode root, string kind, string rel, Facts facts)
    {
        var name = Text(Get(Get(root, "metadata"), "name")) ?? "unnamed";
        var e = facts.Entity($"infra:k8s:{rel}#{kind}/{name}", "k8s_resource", $"{kind}/{name}", rel, Line(root));
        e.Attrs["type"] = kind;
        if (Text(Get(Get(root, "metadata"), "namespace")) is { } ns) e.Attrs["namespace"] = ns;
        // Deployment, StatefulSet, DaemonSet, Job: spec.template.spec.containers. CronJob: one level deeper. Pod: spec.containers.
        var spec = Get(root, "spec");
        var pod = Get(Get(spec, "template"), "spec") ?? Get(Get(Get(Get(spec, "jobTemplate"), "spec"), "template"), "spec") ?? spec;
        if (Text(Get(spec, "replicas")) is { } replicas) e.Attrs["replicas"] = replicas;
        var images = new List<string>();
        var ports = new List<string>();
        foreach (var container in Items(Get(pod, "containers")).Concat(Items(Get(pod, "initContainers"))))
        {
            if (Text(Get(container, "image")) is { } image) images.Add(Redact.Text(image));
            ports.AddRange(Items(Get(container, "ports")).Select(p => Text(Get(p, "containerPort"))).Where(p => p != null)!);
            foreach (var env in Items(Get(container, "env")))
            {
                if (Text(Get(env, "name")) is not { } key) continue;
                var from = Get(env, "valueFrom");
                var source = Get(from, "secretKeyRef") is { } secret ? $"secret {Text(Get(secret, "name"))}"
                    : Get(from, "configMapKeyRef") is { } map ? $"config map {Text(Get(map, "name"))}" : from != null ? "the cluster" : null;
                Setting(facts, e.Id, key, Text(Get(env, "value")), rel, Line(env), source);
            }
        }
        // A Service: the ports it opens and the pods it points at.
        ports.AddRange(Items(Get(spec, "ports")).Select(p => Text(Get(p, "port"))).Where(p => p != null)!);
        if (kind == "Ingress")
            e.Attrs["hosts"] = Items(Get(spec, "rules")).Select(r => Text(Get(r, "host"))).Where(h => h != null).Select(h => Redact.Value(h)).ToList();
        if (kind == "ConfigMap")
            foreach (var (key, value) in Pairs(Get(root, "data")))
                Setting(facts, e.Id, key, Text(value) is { } v && !v.Contains('\n') ? v : null, rel, Line(value));
        if (kind == "Secret")
            foreach (var (key, value) in Pairs(Get(root, "data")).Concat(Pairs(Get(root, "stringData"))))
                Setting(facts, e.Id, key, null, rel, Line(value), "this secret"); // the name of the key, never what it holds
        if (images.Count > 0) e.Attrs["images"] = images.Distinct().ToList();
        if (ports.Count > 0) e.Attrs["ports"] = ports.Distinct().ToList();
    }

    [GeneratedRegex(@"^\s*dotnet\s+\w+[^\n]*", RegexOptions.Multiline)]
    private static partial Regex DotnetCommand();

    static void Pipeline(YamlNode root, string rel, string kind, Facts facts)
    {
        if (root is not YamlMappingNode) return;
        var e = facts.Entity($"infra:pipeline:{rel}", "pipeline", Text(Get(root, "name")) ?? rel, rel, 1);
        e.Attrs["type"] = kind;
        // "on" is read as the boolean true by some YAML readers; here it stays the word.
        var trigger = Get(root, "on") ?? Get(root, "true") ?? Get(root, "trigger");
        var triggers = Text(trigger) is { } single ? [single]
            : Items(trigger).Select(Text).Concat(Pairs(trigger).Select(p => (string?)p.Key)).Where(t => t != null).Select(t => t!).ToList();
        if (triggers.Count > 0) e.Attrs["triggers"] = triggers;

        var jobs = new List<string>();
        var runners = new List<string>();
        void Runner(YamlNode? job)
        {
            // GitHub: runs-on. Azure: pool, by image or by name. GitLab: image, tags.
            var pool = Get(job, "pool");
            foreach (var node in new[] { Get(job, "runs-on"), Get(pool, "vmImage"), Get(pool, "name"), pool, Get(job, "image"), Get(Get(job, "image"), "name"), Get(job, "tags") })
            foreach (var text in Items(node).Select(Text).Append(Text(node)))
                if (!string.IsNullOrWhiteSpace(text)) runners.Add(Redact.Text(text));
        }
        Runner(root);
        var uses = new List<string>();
        var commands = new List<string>();
        var stepNames = new List<string>();
        var sdks = new List<string>();
        void Steps(YamlNode? steps)
        {
            foreach (var step in Items(steps))
            {
                if ((Text(Get(step, "uses")) ?? Text(Get(step, "task"))) is { } action) uses.Add(Redact.Text(action)); // a pinned commit id is public
                if ((Text(Get(step, "name")) ?? Text(Get(step, "displayName"))) is { Length: > 0 } title) stepNames.Add(Redact.Text(title));
                // The .NET SDK the pipeline installs: setup-dotnet (GitHub) or UseDotNet (Azure), by version or by global.json.
                if ((Text(Get(step, "uses")) ?? Text(Get(step, "task")) ?? "") is var tool && (tool.Contains("setup-dotnet", StringComparison.OrdinalIgnoreCase) || tool.StartsWith("UseDotNet", StringComparison.OrdinalIgnoreCase)))
                {
                    var with = Get(step, "with") ?? Get(step, "inputs");
                    var version = Get(with, "dotnet-version") ?? Get(with, "version");
                    sdks.AddRange(Items(version).Select(Text).Append(Text(version)).Where(v => !string.IsNullOrWhiteSpace(v)).SelectMany(v => v!.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)));
                    if ((Text(Get(with, "global-json-file")) ?? (Text(Get(with, "useGlobalJson")) == "true" ? "global.json" : null)) is { } file) sdks.Add("from " + file);
                }
                // Only the dotnet commands of a script: they say what is built, tested and published.
                foreach (var script in new[] { "run", "script", "bash", "pwsh", "powershell" })
                    if (Text(Get(step, script)) is { } text)
                        commands.AddRange(DotnetCommand().Matches(text).Select(m => Redact.Value(m.Value.Trim())));
                if (Text(Get(step, "task"))?.StartsWith("DotNetCoreCLI", StringComparison.Ordinal) == true && Text(Get(Get(step, "inputs"), "command")) is { } command)
                    commands.Add("dotnet " + command + (Text(Get(Get(step, "inputs"), "projects")) is { } projects ? " " + Redact.Value(projects) : ""));
            }
        }
        void Jobs(YamlNode? node)
        {
            foreach (var (name, job) in Pairs(node)) { jobs.Add(name); Runner(job); Steps(Get(job, "steps")); }           // GitHub Actions
            foreach (var job in Items(node)) { if ((Text(Get(job, "job")) ?? Text(Get(job, "deployment"))) is { } name) jobs.Add(name); Runner(job); Steps(Get(job, "steps")); } // Azure Pipelines
        }
        Jobs(Get(root, "jobs"));
        Steps(Get(root, "steps"));
        foreach (var stage in Items(Get(root, "stages")))
        {
            if (Text(stage) is { } listed) jobs.Add(listed); // GitLab: stages is a list of names
            if (Text(Get(stage, "stage")) is { } named) jobs.Add(named);
            Jobs(Get(stage, "jobs"));
        }
        if (kind == "GitLab CI")
            foreach (var (name, job) in Pairs(root).Where(p => Get(p.Value, "script") != null))
            {
                jobs.Add(name);
                Runner(job);
                var script = Get(job, "script");
                foreach (var line in Items(script).Select(Text).Append(Text(script)).Where(l => l != null))
                    commands.AddRange(DotnetCommand().Matches(line!).Select(m => Redact.Value(m.Value.Trim())));
            }
        if (jobs.Count > 0) e.Attrs["jobs"] = jobs.Distinct().ToList();
        if (runners.Count > 0) e.Attrs["runs_on"] = runners.Distinct().ToList();
        if (uses.Count > 0) e.Attrs["uses"] = uses.Distinct().ToList();
        if (commands.Count > 0) e.Attrs["dotnet_commands"] = commands.Distinct().Take(40).ToList();
        if (sdks.Count > 0) e.Attrs["dotnet_sdk"] = sdks.Distinct().ToList();
        if (stepNames.Count > 0) e.Attrs["steps"] = stepNames.Distinct().Take(60).ToList();
    }

    // ---------------------------------------------------------------- Bicep and Terraform

    [GeneratedRegex(@"^\s*resource\s+(\w+)\s+'([^'@]+)@?[^']*'")]
    private static partial Regex BicepResource();
    [GeneratedRegex(@"^\s*module\s+(\w+)\s+'([^']+)'")]
    private static partial Regex BicepModule();
    [GeneratedRegex(@"^\s*param\s+(\w+)\s+(\w+)")]
    private static partial Regex BicepParam();
    [GeneratedRegex(@"^\s*(resource|data|module|variable|output)\s+""([^""]+)""(?:\s+""([^""]+)"")?")]
    private static partial Regex TerraformBlock();

    static void Bicep(string[] lines, string rel, Facts facts)
    {
        var parameters = new List<string>();
        for (var i = 0; i < lines.Length; i++)
        {
            if (BicepResource().Match(lines[i]) is { Success: true } r)
                facts.Entity($"infra:cloud:{rel}#{r.Groups[1].Value}", "cloud_resource", r.Groups[1].Value, rel, i + 1).Attrs["type"] = r.Groups[2].Value;
            else if (BicepModule().Match(lines[i]) is { Success: true } m)
            {
                var e = facts.Entity($"infra:cloud:{rel}#{m.Groups[1].Value}", "cloud_resource", m.Groups[1].Value, rel, i + 1);
                e.Attrs["type"] = "module";
                e.Attrs["source"] = Redact.Value(m.Groups[2].Value);
            }
            else if (BicepParam().Match(lines[i]) is { Success: true } p) parameters.Add($"{p.Groups[1].Value}: {p.Groups[2].Value}");
        }
        if (parameters.Count > 0) facts.Entity($"infra:cloud:{rel}", "cloud_template", rel, rel, 1).Attrs["parameters"] = parameters;
    }

    static void Terraform(string[] lines, string rel, Facts facts)
    {
        var variables = new List<string>();
        for (var i = 0; i < lines.Length; i++)
        {
            if (TerraformBlock().Match(lines[i]) is not { Success: true } m) continue;
            var (word, first, second) = (m.Groups[1].Value, m.Groups[2].Value, m.Groups[3].Value);
            if (word is "variable" or "output") { if (word == "variable") variables.Add(first); continue; }
            var name = word == "module" ? first : second.Length > 0 ? second : first;
            var e = facts.Entity($"infra:cloud:{rel}#{word}.{first}.{second}".TrimEnd('.'), "cloud_resource", name, rel, i + 1);
            e.Attrs["type"] = word == "module" ? "module" : word == "data" ? $"{first} (looked up, not created)" : first;
        }
        if (variables.Count > 0) facts.Entity($"infra:cloud:{rel}", "cloud_template", rel, rel, 1).Attrs["parameters"] = variables;
    }
}
