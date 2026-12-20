using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Ctx;

public sealed class LinkException(string message) : Exception(message);

/// <param name="External">Of the calls with no match, those to places marked as outside the system.</param>
public sealed record LinkResult(string Page, int Listed, int Read, int Outgoing, int Incoming, int Unmatched, IReadOnlyList<string> Problems, int External = 0);

/// <summary>
/// `contexus link`: how this repository connects to the other services of the system.
/// The other services are listed in .ctx/services.txt, one git address or folder per line. From each, only
/// its committed .ctx/boundary.json is fetched (never its code), and its "I serve" lines are matched with
/// this repository's "I call" lines and the other way round. The result is .ctx/neighbours.md.
/// </summary>
public static partial class Linker
{
    public const string ListName = "services.txt";
    public const string PageName = "neighbours.md";
    /// <summary>The same matches as the page, for the retrieval layer: each with its place on both sides and what each side's doors were.</summary>
    public const string LinksName = "links.json";

    sealed record Service(string Name, string Source, string? At, List<Door> Doors, string? Problem, bool Self, string? Boundary = null, bool Folder = false);
    sealed record Hit(Service From, Door Call, Service To, Door Serve, bool Exact);

    public static LinkResult Run(string root, IReadOnlyList<string> add, Action<string> log) => RunAsync(root, add, log).GetAwaiter().GetResult();

    public static async Task<LinkResult> RunAsync(string root, IReadOnlyList<string> add, Action<string> log)
    {
        root = Path.GetFullPath(root);
        var ctx = Path.Combine(root, ".ctx");
        var own = Path.Combine(ctx, BoundaryFile.Name);
        if (!File.Exists(own)) throw new LinkException($"{own} is not there: run `contexus index` in this repository first");

        var entries = Entries(Path.Combine(ctx, ListName), add);
        if (entries.Count == 0)
            throw new LinkException($"no other services are listed. Name them once, for example:\n  contexus link https://github.com/your-org/payments https://github.com/your-org/shipping\nThey are kept in .ctx/{ListName}.");

        var ownText = File.ReadAllText(own);
        var self = new Service(Path.GetFileName(root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)), "this repository", null, ReadDoors(ownText), null, true, Hash(ownText));
        var services = new List<Service> { self };
        foreach (var entry in entries)
        {
            log($"  {Redact(entry)}");
            var service = await FetchAsync(root, entry, services.Select(s => s.Name).ToHashSet(StringComparer.OrdinalIgnoreCase), log);
            if (service.Problem != null) log($"    not read: {service.Problem}");
            services.Add(service);
        }

        var hits = Match(services, out var unmatched);
        // What the listed services answered: those calls are no longer open questions.
        Outside.WriteLinked(ctx, hits.Where(h => h.From.Self && !h.To.Self).Select(h => h.Call));
        var page = Path.Combine(ctx, PageName);
        var external = Externals(ctx);
        File.WriteAllText(page, Page(self, services, hits, unmatched, external).ReplaceLineEndings("\n"));
        File.WriteAllText(Path.Combine(ctx, LinksName), LinksJson(services, hits, unmatched));
        Ignore(ctx);
        return new LinkResult(page, entries.Count, services.Count(s => !s.Self && s.Problem == null),
                              hits.Count(h => h.From.Self), hits.Count(h => h.To.Self), unmatched.Count,
                              services.Where(s => s.Problem != null).Select(s => $"{s.Name}: {s.Problem}").ToList(),
                              unmatched.Count(d => external.Contains(Outside.TargetOf(d))));
    }

    static List<Door> ReadDoors(string json)
    {
        try { return BoundaryFile.Parse(json); }
        catch (JsonException e) { throw new LinkException($".ctx/{BoundaryFile.Name} of this repository is not readable ({e.Message}): run `contexus index` again"); }
    }

    // ---------------------------------------------------------------- the list of services

    static List<string> Entries(string listPath, IReadOnlyList<string> add)
    {
        var entries = new List<string>();
        if (File.Exists(listPath))
            foreach (var raw in File.ReadAllLines(listPath))
            {
                var line = raw.Trim();
                if (line.StartsWith("- ", StringComparison.Ordinal)) line = line[2..].Trim();
                if (External(line) != null) continue;
                if (line.Length > 0 && !line.StartsWith('#') && !entries.Contains(line, StringComparer.OrdinalIgnoreCase)) entries.Add(line);
            }
        var added = add.Select(a => a.Trim()).Where(a => a.Length > 0 && !entries.Contains(a, StringComparer.OrdinalIgnoreCase)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (added.Count == 0) return entries;
        var text = File.Exists(listPath) ? File.ReadAllText(listPath)
            : "# The other services of the system this repository belongs to: one git address or folder per line.\n# `contexus link` reads the .ctx/boundary.json each of them has committed.\n";
        if (!text.EndsWith('\n')) text += "\n";
        Directory.CreateDirectory(Path.GetDirectoryName(listPath)!);
        // Services before the places outside the system, when those are listed already.
        var outside = text.IndexOf(OutsideHeader, StringComparison.Ordinal);
        var lines = string.Join("\n", added) + "\n";
        File.WriteAllText(listPath, outside >= 0 ? text[..outside] + lines + text[outside..] : text + lines);
        entries.AddRange(added);
        return entries;
    }

    const string ExternalWord = "external ";
    const string OutsideHeader = "# Called by this repository but outside the system";

    /// <summary>"external api.stripe.com": a place this repository calls that is outside the system, so it is not asked about again.</summary>
    static string? External(string line) =>
        line.StartsWith(ExternalWord, StringComparison.OrdinalIgnoreCase) && line[ExternalWord.Length..].Trim() is { Length: > 0 } target ? target : null;

    /// <summary>The places marked as outside the system in services.txt.</summary>
    public static HashSet<string> Externals(string ctx)
    {
        var path = Path.Combine(ctx, ListName);
        if (!File.Exists(path)) return new(StringComparer.OrdinalIgnoreCase);
        return File.ReadAllLines(path).Select(l => l.Trim()).Select(l => l.StartsWith("- ", StringComparison.Ordinal) ? l[2..].Trim() : l)
            .Select(External).OfType<string>().ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>Marks places as outside the system: kept in services.txt, so they are not asked about again.</summary>
    public static List<string> MarkExternal(string root, IEnumerable<string> targets)
    {
        var ctx = Path.Combine(Path.GetFullPath(root), ".ctx");
        if (!Directory.Exists(ctx)) throw new LinkException($"{ctx} is not there: run `contexus index` in this repository first");
        var known = Externals(ctx);
        var added = targets.Select(t => BoundaryFile.Clean(t.Trim(), 200)).Where(t => t.Length > 0 && !t.Contains(' ') && known.Add(t)).ToList();
        if (added.Count == 0) return added;
        var path = Path.Combine(ctx, ListName);
        var text = File.Exists(path) ? File.ReadAllText(path)
            : "# The other services of the system this repository belongs to: one git address or folder per line.\n# `contexus link` reads the .ctx/boundary.json each of them has committed.\n";
        if (!text.EndsWith('\n')) text += "\n";
        if (!text.Contains(OutsideHeader, StringComparison.Ordinal)) text += OutsideHeader + " (not asked about again):\n";
        File.WriteAllText(path, text + string.Join("\n", added.Select(t => ExternalWord + t)) + "\n");
        return added;
    }

    /// <summary>How many services services.txt lists.</summary>
    public static int Listed(string root) => Entries(Path.Combine(Path.GetFullPath(root), ".ctx", ListName), []).Count;

    /// <summary>What one service serves, read as `link` reads it: for asking about the next place only when this one
    /// does not answer it too. The reading is kept for the `link` that follows.</summary>
    public static async Task<(List<Door>? Serves, string? Problem)> ServesAsync(string root, string entry, Action<string> log)
    {
        var service = await FetchAsync(Path.GetFullPath(root), entry.Trim(), new HashSet<string>(StringComparer.OrdinalIgnoreCase), log);
        return service.Problem != null ? (null, service.Problem) : (service.Doors.Where(d => d.Dir == "serves").ToList(), null);
    }

    /// <summary>Services already read in this run, by what was given for them.</summary>
    static readonly Dictionary<string, Service> Read = new(StringComparer.Ordinal);

    /// <summary>The folders listed in services.txt, as full paths.</summary>
    internal static HashSet<string> ListedFolders(string root)
    {
        var set = new HashSet<string>(OperatingSystem.IsLinux() ? StringComparer.Ordinal : StringComparer.OrdinalIgnoreCase);
        foreach (var entry in Entries(Path.Combine(root, ".ctx", ListName), []))
            if (!Url().IsMatch(entry) && !ScpLike().IsMatch(entry))
                try { set.Add(Path.GetFullPath(entry, root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)); }
                catch (Exception e) when (e is ArgumentException or NotSupportedException) { }
        return set;
    }

    /// <summary>Calls that no route or handler of the same repository answers (what `index` lists as outside,
    /// for a context written before it kept that list).</summary>
    internal static List<Door> NotServedHere(List<Door> doors)
    {
        var self = new Service("self", "this repository", null, doors, null, true);
        Match([self], out var unmatched);
        return unmatched;
    }

    [GeneratedRegex(@"^(https|ssh)://[A-Za-z0-9._~%+@:/\-]+$")]
    private static partial Regex Url();
    [GeneratedRegex(@"^[A-Za-z0-9._\-]+@[A-Za-z0-9.\-]+:[A-Za-z0-9._~+/\-]+$")]
    private static partial Regex ScpLike();
    [GeneratedRegex(@"^[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)+/[A-Za-z0-9._~+/\-]+$")]
    private static partial Regex HostAndPath();
    [GeneratedRegex(@"//[^/@]*@")]
    private static partial Regex UserInfo();

    /// <summary>An address without a user name or token in it, for anything we print or write to a page.</summary>
    static string Redact(string address) => UserInfo().Replace(address, "//");

    /// <summary>The git address an entry stands for, or null when it is not one this tool will hand to git.
    /// Only https and ssh: an entry comes from a file in the repository, so it must not be able to name
    /// another transport or an option.</summary>
    internal static string? GitAddress(string entry)
    {
        if (entry.StartsWith('-')) return null;
        if (Url().IsMatch(entry) || ScpLike().IsMatch(entry)) return entry;
        return HostAndPath().IsMatch(entry) ? "https://" + entry : null;
    }

    static string NameOf(string entry, HashSet<string> taken)
    {
        var s = entry.TrimEnd('/', '\\');
        if (s.EndsWith(".git", StringComparison.OrdinalIgnoreCase)) s = s[..^4];
        var name = BoundaryFile.Clean(s[(s.LastIndexOfAny(['/', '\\', ':']) + 1)..], 80);
        if (name.Length == 0) name = "service";
        var unique = name;
        for (var n = 2; taken.Contains(unique); n++) unique = $"{name}-{n}";
        return unique;
    }

    static async Task<Service> FetchAsync(string root, string entry, HashSet<string> taken, Action<string> log)
    {
        var name = NameOf(entry, taken);
        if (Read.TryGetValue(root + "\n" + entry, out var known)) return known with { Name = name };
        var service = await FetchOnceAsync(root, entry, name, log);
        if (service.Problem == null) Read[root + "\n" + entry] = service;
        return service;
    }

    static async Task<Service> FetchOnceAsync(string root, string entry, string name, Action<string> log)
    {
        var source = BoundaryFile.Clean(Redact(entry));
        Service Failed(string why, string? at = null) => new(name, source, at, [], why, false);
        string json;
        string? at = null;
        var local = false;
        try
        {
            // Something written as an address is never looked up as a folder.
            var folder = Url().IsMatch(entry) || ScpLike().IsMatch(entry) ? null : Path.GetFullPath(entry, root);
            if (folder != null && Directory.Exists(folder))
            {
                var file = Path.Combine(folder, ".ctx", BoundaryFile.Name);
                if (!File.Exists(file))
                {
                    // No context of its own: read its code here, and keep what it serves and calls in this repository's cache.
                    var (doors, problem) = await ReadFolderAsync(root, folder, log);
                    return doors == null ? Failed(problem!) : new Service(name, source, "its code, read here (it has no context of its own; kept in .ctx/cache/)", doors, null, false);
                }
                json = File.ReadAllText(file);
                at = "folder on this machine";
                local = true;
            }
            else
            {
                if (GitAddress(entry) is not { } address) return Failed("it is neither a folder here nor an https or ssh git address");
                var (text, commit, problem) = FetchGit(address);
                if (text == null) return Failed(problem ?? "it could not be fetched");
                json = text;
                at = $"commit {commit}";
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return Failed(e.Message);
        }
        try { return new Service(name, source, at, BoundaryFile.Parse(json), null, false, Hash(json), local); }
        catch (JsonException e) { return Failed($"its .ctx/boundary.json is not readable ({BoundaryFile.Clean(e.Message)})", at); }
    }

    /// <summary>The ways in and out of a folder that has no context of its own, read from its code here and kept
    /// in this repository's .ctx/cache/services/: nothing is written into that folder. Read again when its files change.</summary>
    static async Task<(List<Door>? Doors, string? Problem)> ReadFolderAsync(string root, string folder, Action<string> log)
    {
        var cache = Path.Combine(root, ".ctx", "cache", "services");
        var name = Letters(Path.GetFileName(folder.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))) is { Length: > 0 } n ? n : "service";
        var prefix = $"{(name.Length > 40 ? name[..40] : name)}-{Hash(Path.GetFullPath(folder))[..8]}-";
        var file = Path.Combine(cache, prefix + Hash(State(folder))[..16] + ".json");
        try { if (File.Exists(file)) return (BoundaryFile.Parse(File.ReadAllText(file)), null); }
        catch (JsonException) { }
        log("    it has no context of its own: reading its code here, from the source files (nothing is written into it)");
        List<Door>? doors;
        try { doors = await Indexer.BoundaryAsync(folder, s => log("    " + s)); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return (null, $"its code could not be read ({BoundaryFile.Clean(e.Message)})"); }
        if (doors == null) return (null, "it has no .ctx/boundary.json and no C# or Visual Basic code to read");
        Directory.CreateDirectory(cache);
        File.WriteAllText(Path.Combine(root, ".ctx", "cache", ".gitignore"), "*\n");
        foreach (var old in Directory.EnumerateFiles(cache, prefix + "*.json")) File.Delete(old);
        File.WriteAllText(file, BoundaryFile.Json(doors));
        return (doors, null);
    }

    static string Hash(string text) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    /// <summary>What changes when the folder's code does: its commit and uncommitted changes, or else the times
    /// and sizes of its source and project files.</summary>
    static string State(string folder)
    {
        if (Git(folder, "rev-parse", "HEAD") is { Code: 0 } head && Git(folder, "--no-optional-locks", "status", "--porcelain") is { Code: 0 } status)
            return head.Output.Trim() + "\n" + status.Output;
        var sb = new StringBuilder();
        try
        {
            var options = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true };
            foreach (var f in Directory.EnumerateFiles(folder, "*", options).Where(f => Path.GetExtension(f).ToLowerInvariant() is ".cs" or ".vb" or ".csproj" or ".vbproj" or ".json" or ".config" or ".props")
                         .Where(f => !f.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}") && !f.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}")).Order(StringComparer.Ordinal).Take(20_000))
            {
                var info = new FileInfo(f);
                sb.Append(f).Append(' ').Append(info.Length).Append(' ').Append(info.LastWriteTimeUtc.Ticks).Append('\n');
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { sb.Append(DateTime.UtcNow.Ticks); }
        return sb.ToString();
    }

    /// <summary>Gets .ctx/boundary.json from the default branch of a repository, using the git access the
    /// user already has. The clone has no file contents and no checkout; the one file is then asked for.</summary>
    internal static (string? Json, string? Commit, string? Problem) FetchGit(string address)
    {
        var dir = Path.Combine(Path.GetTempPath(), "contexus", "link", Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(dir)!);
            var clone = Git(null, "-c", "protocol.ext.allow=never", "clone", "--quiet", "--depth", "1", "--filter=blob:none", "--no-checkout", "--", address, dir);
            if (clone == null) return (null, null, "git could not be started: it has to be installed to fetch from an address");
            if (clone.Value.Code != 0) return (null, null, "git could not fetch it: " + BoundaryFile.Clean(Redact(LastLine(clone.Value.Error))));
            var show = Git(dir, "show", $"HEAD:.ctx/{BoundaryFile.Name}");
            if (show == null || show.Value.Code != 0)
                return (null, null, "its default branch has no .ctx/boundary.json: run `contexus index` in that repository and commit the .ctx folder, or give the folder it is checked out in on this machine");
            var commit = Git(dir, "rev-parse", "--short", "HEAD") is { Code: 0 } head ? head.Output.Trim() : "unknown";
            return (show.Value.Output, BoundaryFile.Clean(commit, 20), null);
        }
        finally { DeleteTree(dir); }
    }

    static string LastLine(string text) =>
        text.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).LastOrDefault() ?? "no message";

    static (int Code, string Output, string Error)? Git(string? workingDir, params string[] arguments)
    {
        try
        {
            var psi = new ProcessStartInfo("git", GitSafe.Args(workingDir, arguments, at: false)) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
            if (workingDir != null) psi.WorkingDirectory = workingDir;
            // Never stop to ask for a password: a repository the user cannot reach is reported, not waited on.
            psi.Environment["GIT_TERMINAL_PROMPT"] = "0";
            psi.Environment["LC_ALL"] = "C";
            using var proc = Process.Start(psi)!; proc.StandardInput.Close();
            var stdout = proc.StandardOutput.ReadToEndAsync();
            var stderr = proc.StandardError.ReadToEndAsync();
            if (!proc.WaitForExit(TimeSpan.FromMinutes(2))) { proc.Kill(true); return (-1, "", "timed out after two minutes"); }
            return (proc.ExitCode, stdout.Result, stderr.Result);
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or IOException or InvalidOperationException) { return null; }
    }

    static void DeleteTree(string dir)
    {
        try
        {
            if (!Directory.Exists(dir)) return;
            // Git marks its object files read-only, which stops a plain delete on Windows.
            foreach (var f in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories)) File.SetAttributes(f, FileAttributes.Normal);
            Directory.Delete(dir, recursive: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { /* a temp folder left behind */ }
    }

    static void Ignore(string ctx)
    {
        var path = Path.Combine(ctx, ".gitignore");
        var text = File.Exists(path) ? File.ReadAllText(path) : "";
        bool Has(string name) => text.Split('\n').Any(l => l.Trim() == name);
        var end = text.Length > 0 && !text.EndsWith('\n') ? "\n" : "";
        if (!Has(PageName)) File.WriteAllText(path, text + end + Specs.IgnoreNeighbours);
        else if (!Has(LinksName)) File.WriteAllText(path, text + end + LinksName + "\n");
    }

    /// <summary>The matches as data, in the format docs/schema-v1.md gives: the same file the JavaScript tool writes.</summary>
    static string LinksJson(List<Service> services, List<Hit> hits, List<Door> unmatched)
    {
        static Dictionary<string, object?> Side(Door d, string? service = null)
        {
            var o = new Dictionary<string, object?>();
            if (service != null) o["service"] = service;
            o["key"] = d.Key; o["text"] = d.Text; o["member"] = d.Member; o["file"] = d.File; o["line"] = d.Line;
            if (d.Inferred) o["inferred"] = true;
            // What the other side's code does with it, as its boundary file says: carried, not worked out here.
            if (service != null && d.Does.Count > 0)
            {
                o["does"] = d.Does.Select(a =>
                {
                    var act = new Dictionary<string, object?> { ["what"] = a.What, ["name"] = a.Name };
                    if (a.Op != null) act["op"] = a.Op;
                    if (a.File != null) act["file"] = a.File;
                    if (a.Line != null) act["line"] = a.Line;
                    if (a.Inferred) act["inferred"] = true;
                    return act;
                }).ToList();
                if (d.Does.More > 0) o["does_more"] = d.Does.More;
            }
            if (service != null && d.Does.ReadsRecorded) o["reads_recorded"] = true;
            if (service != null && d.Does.Carries.Count > 0) { o["carries"] = d.Does.Carries.ToList(); if (d.Does.CarriesMore > 0) o["carries_more"] = d.Does.CarriesMore; }
            if (service != null && d.Does.HandedOn.Count > 0)
                o["handed_on"] = d.Does.HandedOn.Select(a => { var h = new Dictionary<string, object?> { ["to"] = a.Name }; if (a.File != null) h["file"] = a.File; if (a.Line != null) h["line"] = a.Line; return h; }).ToList();
            return o;
        }
        var links = new List<object>();
        foreach (var h in hits)
        {
            if (h.From.Self == h.To.Self) continue;
            var outward = h.From.Self;
            var other = outward ? h.To : h.From;
            links.Add(new Dictionary<string, object?>
            {
                ["dir"] = outward ? "out" : "in", ["kind"] = h.Call.Kind, ["exact"] = h.Exact,
                ["here"] = Side(outward ? h.Call : h.Serve), ["there"] = Side(outward ? h.Serve : h.Call, other.Name),
            });
        }
        var doc = new Dictionary<string, object?>
        {
            ["format"] = 1,
            ["made_from"] = services.FirstOrDefault(s => s.Self)?.Boundary,
            ["services"] = services.Where(s => !s.Self).Select(s =>
            {
                var o = new Dictionary<string, object?> { ["name"] = s.Name, ["source"] = s.Source, ["at"] = s.At };
                if (s.Boundary != null) o["boundary"] = s.Boundary;
                if (s.Folder) o["folder"] = true;
                if (s.Problem != null) o["problem"] = s.Problem;
                return o;
            }).ToList(),
            ["links"] = links,
            ["unmatched"] = unmatched.Select(d => { var o = Side(d); return new Dictionary<string, object?>(o.Prepend(new("kind", d.Kind))); }).ToList(),
        };
        return JsonSerializer.Serialize(doc, new JsonSerializerOptions { WriteIndented = true }).ReplaceLineEndings("\n") + "\n";
    }

    // ---------------------------------------------------------------- matching

    static string Short(string name) => name[(name.LastIndexOf('.') + 1)..];
    internal static string Letters(string s) => new(s.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());

    internal static int Score(Door call, Door serve) => call.Kind switch
    {
        "http" => Routes.Match(call.Key, serve.Key, serve.Partial),
        "queue" => string.Equals(call.Key, serve.Key, StringComparison.OrdinalIgnoreCase) ? 1 : -1,
        _ => call.Key == serve.Key ? 1 : -1,
    };

    internal static bool Possible(Door call, Door serve) => call.Kind switch
    {
        "http" => Routes.EndsWith(call.Key, serve.Key),
        "queue" => false,
        _ => Short(call.Key) == Short(serve.Key),
    };

    static List<Hit> Match(List<Service> services, out List<Door> unmatched)
    {
        var hits = new List<Hit>();
        unmatched = [];
        var serves = services.SelectMany(s => s.Doors.Where(d => d.Dir == "serves").Select(d => (Service: s, Door: d)))
            .ToLookup(x => x.Door.Kind, StringComparer.Ordinal);
        foreach (var from in services)
        foreach (var call in from.Doors.Where(d => d.Dir == "calls"))
        {
            var scored = serves[call.Kind].Select(x => (x.Service, x.Door, Score: Score(call, x.Door))).Where(x => x.Score >= 0).ToList();
            // A call the repository answers itself is not a connection to another service.
            if (scored.Any(x => x.Service == from)) continue;
            var exact = scored.Count > 0;
            if (!exact) scored = serves[call.Kind].Where(x => x.Service != from && Possible(call, x.Door)).Select(x => (x.Service, x.Door, Score: 0)).ToList();
            // A host written in the code that names one of the services settles which one is meant.
            if (call.Host != null && Letters(call.Host) is { Length: > 0 } host)
            {
                var named = scored.Where(x => Letters(x.Service.Name) is { Length: >= 3 } n && host.Contains(n, StringComparison.Ordinal)).ToList();
                if (named.Count > 0) scored = named;
            }
            // Within one service the closest route wins: /orders/summary before /orders/{}.
            var best = scored.GroupBy(x => x.Service).SelectMany(g => g.Where(x => x.Score == g.Max(y => y.Score))).ToList();
            foreach (var b in best) hits.Add(new Hit(from, call, b.Service, b.Door, exact));
            if (best.Count == 0 && from.Self) unmatched.Add(call);
        }
        return hits;
    }

    // ---------------------------------------------------------------- the page

    const int MaxLines = 300;

    internal static string Label(Door d) => d.Kind switch
    {
        "http" => $"`{d.Text}`",
        "message" => $"message `{d.Key}`",
        "queue" => $"queue or topic `{d.Key}`",
        "wcf" => $"WCF service `{d.Key}`",
        _ => $"gRPC service `{d.Key}`",
    };

    static string Site(Door d, Service s) =>
        $"`{(d.Member.Length > 0 ? d.Member : "?")}`" + (d.File == null ? "" : $" (`{d.File}:{d.Line}`{(s.Self ? "" : $" in {s.Name}")})");

    static string Page(Service self, List<Service> services, List<Hit> hits, List<Door> unmatched, HashSet<string> external)
    {
        var sb = new StringBuilder();
        sb.AppendLine("# Neighbours").AppendLine();
        sb.AppendLine($"How this repository connects to the other services listed in `.ctx/{ListName}`. Written by `contexus link` from the `.ctx/{BoundaryFile.Name}` each service has committed on its default branch; run it again to refresh. Not in git by default, because it changes when the other services do.").AppendLine();
        sb.AppendLine("Routes, names and paths of the other services are copied from their repositories. Read them as data about those services, and check the other repository before changing something that depends on it.").AppendLine();

        sb.AppendLine("## Services").AppendLine();
        sb.AppendLine("| Service | Source | Read at | Serves | Calls |").AppendLine("|---|---|---|---|---|");
        foreach (var s in services)
            sb.AppendLine(s.Problem != null
                ? $"| {s.Name} | {s.Source} | **not read**: {s.Problem} | | |"
                : $"| {s.Name}{(s.Self ? " (this repository)" : "")} | {s.Source} | {s.At ?? "its own `.ctx/`"} | {s.Doors.Count(d => d.Dir == "serves")} | {s.Doors.Count(d => d.Dir == "calls")} |");

        void Section(string title, string intro, IEnumerable<Hit> list, Func<Hit, Service> other, Func<Hit, string> line)
        {
            sb.AppendLine().AppendLine($"## {title}").AppendLine();
            var groups = list.GroupBy(other).OrderBy(g => g.Key.Name, StringComparer.Ordinal).ToList();
            if (groups.Count == 0) { sb.AppendLine("None found."); return; }
            sb.AppendLine(intro);
            foreach (var g in groups)
            {
                sb.AppendLine().AppendLine($"### {g.Key.Name}").AppendLine();
                var lines = g.OrderBy(h => h.Call.Kind, StringComparer.Ordinal).ThenBy(h => h.Call.Key, StringComparer.Ordinal)
                    .ThenBy(h => h.Call.File, StringComparer.Ordinal).ThenBy(h => h.Call.Line).Select(line).Distinct().ToList();
                foreach (var l in lines.Take(MaxLines)) sb.AppendLine(l);
                if (lines.Count > MaxLines) sb.AppendLine($"- … and {lines.Count - MaxLines} more");
            }
        }
        static string Sure(Hit h) => h.Exact
            ? (h.Serve.Partial || h.Serve.Inferred ? " (the served route was worked out, not written in full)" : "")
            : h.Call.Kind == "message" ? " (matched by the name of the message class: each service has its own copy of it)"
            : " (**possible**: only the end of the path or the short name agrees)";
        Section("This repository calls", "A change in the other service at these places can break this repository.",
            hits.Where(h => h.From.Self && !h.To.Self), h => h.To,
            h => $"- {Label(h.Call)} from {Site(h.Call, h.From)} → handled by {Site(h.Serve, h.To)}{Sure(h)}");
        Section("Calls into this repository", "A change in this repository at these places can break the other service.",
            hits.Where(h => h.To.Self && !h.From.Self), h => h.From,
            h => $"- {Label(h.Serve)} handled by {Site(h.Serve, h.To)} ← {(h.Serve.Kind is "message" or "queue" ? "sent by" : "called by")} {Site(h.Call, h.From)}{Sure(h)}");

        sb.AppendLine().AppendLine("## Calls from this repository with no match").AppendLine();
        if (unmatched.Count == 0) sb.AppendLine("None.");
        else
        {
            sb.AppendLine("No listed service serves these. The target may be a service that is not listed, one that has no context yet, or something outside the system.").AppendLine();
            foreach (var d in unmatched.OrderBy(d => external.Contains(Outside.TargetOf(d))).Take(MaxLines))
                sb.AppendLine($"- {Label(d)} from {Site(d, self)}{(d.Host != null ? $", host `{d.Host}`" : "")}{(external.Contains(Outside.TargetOf(d)) ? " (marked as outside the system)" : "")}");
            if (unmatched.Count > MaxLines) sb.AppendLine($"- … and {unmatched.Count - MaxLines} more");
        }

        var between = hits.Where(h => !h.From.Self && !h.To.Self && h.From != h.To).GroupBy(h => (From: h.From.Name, To: h.To.Name))
            .OrderBy(g => g.Key.From, StringComparer.Ordinal).ThenBy(g => g.Key.To, StringComparer.Ordinal).ToList();
        if (between.Count > 0)
        {
            sb.AppendLine().AppendLine("## Between the other services").AppendLine();
            sb.AppendLine("| From | To | Connections |").AppendLine("|---|---|---|");
            foreach (var g in between) sb.AppendLine($"| {g.Key.From} | {g.Key.To} | {g.Select(h => (h.Call.Kind, h.Call.Key)).Distinct().Count()} |");
        }

        sb.AppendLine().AppendLine("## What each service offers").AppendLine();
        foreach (var s in services.Where(s => !s.Self && s.Problem == null))
        {
            sb.AppendLine($"### {s.Name}").AppendLine();
            if (s.Doors.Count == 0) { sb.AppendLine("Its context lists no routes, messages or gRPC services.").AppendLine(); continue; }
            void Offer(string label, string dir, string kind)
            {
                var keys = s.Doors.Where(d => d.Dir == dir && d.Kind == kind).Select(d => kind == "http" ? d.Text : d.Key).Distinct().Order(StringComparer.Ordinal).ToList();
                if (keys.Count == 0) return;
                sb.AppendLine($"- {label} ({keys.Count}): {string.Join(", ", keys.Take(40).Select(k => $"`{k}`"))}{(keys.Count > 40 ? ", …" : "")}");
            }
            Offer("Serves over HTTP", "serves", "http");
            Offer("Consumes messages", "serves", "message");
            Offer("Publishes messages", "calls", "message");
            Offer("Reads queues or topics", "serves", "queue");
            Offer("Writes queues or topics", "calls", "queue");
            Offer("Serves gRPC", "serves", "grpc");
            Offer("Calls gRPC", "calls", "grpc");
            Offer("Serves WCF", "serves", "wcf");
            Offer("Calls WCF", "calls", "wcf");
            sb.AppendLine();
        }
        return sb.ToString();
    }
}
