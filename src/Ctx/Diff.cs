using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Ctx;

/// <summary>
/// What changed in the code between two versions: `contexus diff from [to]`. Each side is read into a
/// store of its own and the facts are compared, so the answer is about what the code is and does (a field
/// that gained an attribute, a method that now writes a table, a route that is gone), not about lines of text.
///
/// A commit is checked out into a temporary folder beside the repository's own files, read there, and kept
/// in .ctx/cache/ under its commit id, so asking again about the same commit costs nothing. Both sides are
/// read the same way: when one loaded with the build and the other did not, both are read without it, or
/// the comparison would report differences that are only differences in how well each was read.
/// </summary>
public static class Diff
{
    sealed record Item(string Id, string Kind, string Name, string? File, long? Line, Dictionary<string, JsonElement> Attrs, long? LineEnd = null)
    {
        public long Lines => Line != null && LineEnd != null ? LineEnd.Value - Line.Value + 1 : 0;
    }
    sealed record Link(string Src, string Rel, string Dst, string? File, long? Line, Dictionary<string, JsonElement> Attrs);

    sealed class Side
    {
        public required string Label;
        public readonly Dictionary<string, Item> Items = new(StringComparer.Ordinal);
        public readonly Dictionary<(string Src, string Rel, string Dst), Link> Links = new();
        public readonly Dictionary<string, string> Parent = new(StringComparer.Ordinal);
        /// <summary>In how many places a link holds: a method that calls another on three lines.</summary>
        public readonly Dictionary<(string Src, string Rel, string Dst), int> Places = new();
        /// <summary>Every registration, not one per class: a class can be registered in several places, each under its own condition.</summary>
        public readonly List<Link> Registrations = [];
        public readonly Dictionary<string, int> Gaps = new(StringComparer.Ordinal);
        /// <summary>Files with code the compiler could not resolve, and how much of it.</summary>
        public readonly Dictionary<string, string> Unresolved = new(StringComparer.Ordinal);
        public string Reading = "build";

        public string Name(string id) => Items.TryGetValue(id, out var i) ? Search.Brief(i.Kind, i.Name) : id;
    }

    /// <param name="Unsure">The file was not fully resolved on one of the two sides: this may be a difference in reading.</param>
    /// <param name="Minor">A call into a package or the framework: counted, and listed only when asked for.</param>
    /// <param name="Does">Something the code does (a call, a read, a registration), not something it declares: this is what a poorer reading loses first.</param>
    public sealed record Change(string Group, string Sign, string Text, string? File, long? Line, bool Unsure = false, bool Minor = false, bool Does = false,
                                long Lines = 0, string? WasFile = null, long? WasLine = null, long WasLines = 0);

    static readonly HashSet<string> Types = new(StringComparer.Ordinal) { "class", "record", "struct", "interface", "enum", "delegate", "module" };
    static readonly HashSet<string> Members = new(StringComparer.Ordinal) { "method", "property", "field", "constructor", "event", "enum_member" };

    // The order the groups are printed in, and which facts belong to which.
    const string Projects = "Projects and packages", TypesGroup = "Types", MembersGroup = "Members", Doors = "Routes, messages and calls to other services",
                 Data = "Database", Settings = "Settings", Wiring = "Dependency injection", Ui = "Pages and views", Infra = "Build and deployment files",
                 Calls = "What the code calls and builds on", InsideGroup = "Code that changed inside a member", Fields = "Fields and properties read or written", Other = "Other", TestsGroup = "In the test projects";
    static readonly string[] Order = [Projects, TypesGroup, MembersGroup, Doors, Data, Settings, Wiring, Ui, Infra, Calls, InsideGroup, Fields, Other, TestsGroup];

    static readonly Dictionary<string, (string Group, string Verb)> Rels = new(StringComparer.Ordinal)
    {
        ["references_project"] = (Projects, "references the project"), ["references_package"] = (Projects, "uses the package"),
        ["serves_http"] = (Doors, "serves"), ["calls_http"] = (Doors, "calls over HTTP"), ["consumes"] = (Doors, "handles the message"), ["publishes"] = (Doors, "publishes"),
        ["serves_grpc"] = (Doors, "serves the gRPC service"), ["calls_grpc"] = (Doors, "calls the gRPC service"), ["serves_wcf"] = (Doors, "serves the WCF service"), ["calls_wcf"] = (Doors, "calls the WCF service"),
        ["handles_event"] = (Ui, "is run by the event"), ["uses_sequence"] = (Data, "takes the next number of the sequence"),
        ["maps_to"] = (Data, "is stored in the table"), ["relates_to"] = (Data, "is related to"), ["reads_table"] = (Data, "reads the table"), ["writes_table"] = (Data, "writes the table"),
        ["calls_procedure"] = (Data, "calls the stored procedure"), ["migrates"] = (Data, "changes the table"),
        ["reads_config"] = (Settings, "reads the setting"), ["binds_config"] = (Settings, "is filled from the settings under"), ["sets"] = (Settings, "sets"),
        ["registered_as"] = (Wiring, "is registered for"), ["resolves_to"] = (Wiring, "runs, when called,"),
        ["renders"] = (Ui, "shows the view"), ["includes"] = (Ui, "includes"), ["links_to"] = (Ui, "links to"), ["uses_model"] = (Ui, "has the model"), ["injects"] = (Ui, "asks for"), ["code_behind"] = (Ui, "has its code in"),
        ["packages"] = (Infra, "packages the project"), ["builds"] = (Infra, "is built from"), ["depends_on"] = (Infra, "depends on"), ["runs"] = (Infra, "runs the project"), ["uses_resource"] = (Infra, "uses"), ["waits_for"] = (Infra, "starts after"), ["hosted_by"] = (Infra, "is on the server"),
        ["calls"] = (Calls, "calls"), ["references"] = (Calls, "refers to the method"), ["creates"] = (Calls, "creates"), ["inherits"] = (Calls, "inherits"), ["implements"] = (Calls, "implements"), ["overrides"] = (Calls, "overrides"),
        ["uses"] = (Fields, "reads or writes"), ["throws"] = (Calls, "throws"), ["writes_cache"] = (Data, "writes the cache key"), ["reads_cache"] = (Data, "reads the cache key"), ["handles_exception"] = (Calls, "turns into a response the exception"), ["catches"] = (Calls, "catches"),
    };
    // Said by the things themselves (a type and its members, an attribute in the list of attributes).
    static readonly HashSet<string> Implied = new(StringComparer.Ordinal) { "has_member", "declares", "uses_type", "annotated_with", "contains_project" };
    static readonly HashSet<string> Quiet = new(StringComparer.Ordinal) { "summary", "compile_errors", "declared_in", "service_names", "load", "generated", "tests", "code_hash" };

    // ---------------------------------------------------------------- the command

    public static async Task<int> RunAsync(List<string> args, string version, TextWriter output, TextWriter error, Action<string>? log = null)
    {
        string? Option(string name)
        {
            var at = args.IndexOf(name);
            if (at < 0 || at + 1 >= args.Count) return null;
            var value = args[at + 1];
            args.RemoveRange(at, 2);
            return value;
        }
        var root = Path.GetFullPath(Option("--in") ?? ".");
        var about = Search.Split(Option("--about") ?? "").Select(Search.Stem).Distinct().ToList();
        var json = args.Remove("--json");
        // Both sides are read without the build unless asked, as `index` reads: an old commit's build steps run too.
        var build = args.Remove("--build");
        var sourceOnly = args.Remove("--no-build") || !build;
        var everything = args.Remove("--all");
        var restore = !args.Remove("--no-restore") && build;
        if (args.FirstOrDefault(a => a.StartsWith("--", StringComparison.Ordinal)) is { } bad) { error.WriteLine($"contexus: unknown option {bad}. {Help.Hint("diff")}"); return 1; }
        if (args.Count is 0 or > 2) { error.WriteLine("contexus: diff needs the commit to compare from, and takes a second one to compare to (default: the files as they are now)"); return 1; }
        if (!Directory.Exists(root)) { error.WriteLine($"contexus: {root} is not a folder"); return 1; }
        log ??= _ => { };

        if (Indexer.Git(root, "rev-parse", "--show-toplevel") is not { } top) { error.WriteLine($"contexus: {root} is not inside a git repository, so there is no earlier version to compare with"); return 1; }
        var prefix = Indexer.Git(root, "rev-parse", "--show-prefix") ?? "";
        string? Commit(string rev) => Indexer.Git(root, "rev-parse", "--verify", "--quiet", rev + "^{commit}");
        if (Commit(args[0]) is not { } from) { error.WriteLine($"contexus: git does not know a commit called {args[0]}"); return 1; }
        string? to = null;
        if (args.Count == 2 && (to = Commit(args[1])) == null) { error.WriteLine($"contexus: git does not know a commit called {args[1]}"); return 1; }
        // With nothing changed since the last commit, "the files as they are now" is that commit, and can be kept.
        var clean = Indexer.Git(root, "status", "--porcelain", "--", ".", ":(exclude).ctx") == null;
        if (to == null && clean) to = Commit("HEAD");

        var cache = Path.Combine(root, ".ctx", "cache");
        Task<string?> Snapshot(string? commit, bool source) => Take(root, top, prefix, cache, commit, source, restore, version, log);

        Side? a, b;
        List<string> apartDirs = [];
        try
        {
            // The snapshots are for this machine only, whether or not the rest of .ctx/ is kept in git.
            Directory.CreateDirectory(cache);
            File.WriteAllText(Path.Combine(cache, ".gitignore"), "*\n");
            Env.Prepare();
            // The two sides are read at the same time: each is a folder of its own.
            var (first, second) = (Task.Run(() => Snapshot(from, sourceOnly)), Task.Run(() => Snapshot(to, sourceOnly)));
            await Task.WhenAll(first, second);
            a = Load(first.Result, $"commit {from[..10]}");
            b = Load(second.Result, to == null ? "the files as they are now" : $"commit {to[..10]}");
            // A reading with the build is the better one. It is given up only when most of the application
            // loaded with the build on one side alone; a project or two that did are marked instead.
            if (a != null && b != null && !sourceOnly && Mixed(a, b) is { Count: > 0 } mixed)
            {
                var whole = a.Items.Values.Count(p => p.Kind == "project" && !IsTests(p));
                var apart = mixed.Count(p => !IsTests(p));
                if (apart * 2 >= Math.Max(whole, 1))
                {
                    log($"{apart} of {whole} projects loaded with the build on one side only: reading both sides without it, so they are read alike");
                    var (third, fourth) = (Task.Run(() => Snapshot(from, true)), Task.Run(() => Snapshot(to, true)));
                    await Task.WhenAll(third, fourth);
                    (a, b) = (Load(third.Result, a.Label), Load(fourth.Result, b.Label));
                }
                else
                {
                    log($"loaded with the build on one side only, so changes in it are marked [?]: {string.Join(", ", mixed.Select(p => p.Name))}");
                    apartDirs = mixed.Where(p => p.File != null).Select(p => (Path.GetDirectoryName(p.File!)?.Replace('\\', '/') ?? "") + "/").ToList();
                }
            }
            Prune(cache);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or SqliteException) { error.WriteLine($"contexus: {e.Message}"); return 1; }
        if (a == null) { error.WriteLine($"contexus: commit {from[..10]} has no C# or Visual Basic code under this folder"); return 1; }
        if (b == null) { error.WriteLine("contexus: no C# or Visual Basic code found to compare with"); return 1; }

        var found = Compare(a, b, apartDirs);
        if (!everything && about.Count == 0) found = Fold(found);
        // The tests and the calls into packages are counted; they are listed when asked for (--all), or when
        // the words asked about are found in them.
        // So is what the code does in a file one side read less well: there a missing link is as likely the
        // reader's as the code's. What such a file declares is still listed, marked [?].
        bool Aside(Change c) => !everything && (c.Minor || c.Group == TestsGroup || (c.Unsure && c.Does));
        // The words asked about are looked for in what a change says, in its file's path and, for a member
        // whose code changed, in that code before and after.
        var texts = new Dictionary<string, string[]?>(StringComparer.Ordinal);
        string[]? FileAt(string? commit, string file)
        {
            if (texts.TryGetValue(commit + ":" + file, out var known)) return known;
            string? text = null;
            try { text = commit == null ? (File.Exists(Path.Combine(root, file)) ? File.ReadAllText(Path.Combine(root, file)) : null) : Indexer.GitText(root, "show", $"{commit}:{prefix}{file}"); }
            catch (IOException) { }
            return texts[commit + ":" + file] = text?.Replace("\r\n", "\n").Split('\n');
        }
        IEnumerable<string> Body(string? commit, string? file, long? line, long lines) =>
            file != null && line != null && lines > 0 && FileAt(commit, file) is { } all ? all.Skip((int)line.Value - 1).Take((int)Math.Min(lines, 400)) : [];
        // A change found through the code of its member, not what it says: where in that code the words are.
        var why = new Dictionary<Change, string>();
        int Mentions(Change c)
        {
            var words = Search.Split(c.Text + " " + c.File).Select(Search.Stem).ToHashSet(StringComparer.Ordinal);
            var n = about.Count(words.Contains);
            if (n == about.Count || c.Group != InsideGroup) return n;
            var said = about.Where(words.Contains).ToHashSet(StringComparer.Ordinal);
            var at = new List<string>();
            void Look(IEnumerable<string> lines, long? first, string side)
            {
                var number = first ?? 1;
                foreach (var l in lines)
                {
                    var here = Search.Split(l).Select(Search.Stem).ToHashSet(StringComparer.Ordinal);
                    if (about.Any(w => !said.Contains(w) && here.Contains(w)) && at.Count < 4) at.Add($"{side}{number}");
                    words.UnionWith(here);
                    number++;
                }
            }
            Look(Body(to, c.File, c.Line, c.Lines), c.Line, "");
            Look(Body(from, c.WasFile, c.WasLine, c.WasLines), c.WasLine, "was ");
            if (at.Count > 0) why[c] = $"  [the words are in its code, at line {string.Join(", ", at)}]";
            return about.Count(words.Contains);
        }
        // Asked about one thing: the same holds, unless what is held back is all there is about it.
        var asked = found;
        var partly = false;
        if (about.Count > 0)
        {
            var scored = found.Select(c => (Change: c, Words: Mentions(c))).Where(x => x.Words > 0).ToList();
            var most = scored.Count > 0 ? scored.Max(x => x.Words) : 0;
            // No change has every word: the ones with the most of them are the closest answer, and said to be so.
            partly = most > 0 && most < about.Count;
            asked = scored.Where(x => x.Words == most).Select(x => x.Change).ToList();
        }
        var changes = asked.Where(c => !Aside(c)).ToList();
        var heldBack = asked.Count - changes.Count;
        if (about.Count > 0 && changes.Count == 0) (changes, heldBack) = (asked, 0);
        var tests = found.Count(c => c.Group == TestsGroup);
        var outside = found.Count(c => c.Minor && c.Group != TestsGroup);
        var blurred = found.Count(c => c.Unsure && c.Does && !c.Minor && c.Group != TestsGroup);
        var reading = a.Reading == "source" ? "both read without the build" : "both read with the build";
        var gapNote = GapNote(a, b);

        if (json)
        {
            output.WriteLine(JsonSerializer.Serialize(new
            {
                from = a.Label, to = b.Label, reading = a.Reading, changes = changes.Count, of = found.Count, in_tests = tests, calls_into_packages = outside, read_less_well_on_one_side = blurred,
                groups = Order.Where(g => changes.Any(c => c.Group == g)).Select(g => new
                {
                    name = g, changes = changes.Where(c => c.Group == g).Select(c => new
                    {
                        change = c.Sign switch { "+" => "added", "-" => "removed", _ => "changed" }, what = c.Text, file = c.File, line = c.Line,
                        unsure = c.Unsure ? "the reader could not resolve all of this file on one of the two sides" : null,
                    }),
                }),
                gaps = gapNote,
            }, new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping, DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull }));
            return 0;
        }
        var app = found.Count - tests - outside - blurred;
        if (found.Count == 0) output.WriteLine($"From {a.Label} to {b.Label}: no change in what the code is or does ({reading}). Changes inside method bodies that call, read and write the same things do not show here.");
        else if (about.Count > 0)
            output.WriteLine($"From {a.Label} to {b.Label}, about \"{string.Join(' ', about)}\": {(partly ? $"no change has all the words; {asked.Count} of the {found.Count} have the most of them" : $"{asked.Count} of the {found.Count} changes")}.{(heldBack > 0 ? $" {heldBack} of them in tests, calls into packages or files read less well on one side: --all lists those." : "")}");
        else output.WriteLine($"From {a.Label} to {b.Label}: {(app == 1 ? "1 change" : $"{app} changes")} in what the code is and does ({reading}).");
        foreach (var g in Order.Where(g => changes.Any(c => c.Group == g)))
        {
            var list = changes.Where(c => c.Group == g).ToList();
            output.WriteLine();
            output.WriteLine($"{g} ({list.Count})");
            foreach (var c in list) output.WriteLine($"  {c.Sign} {c.Text}{(c.File != null ? $"  ({c.File}{(c.Line != null ? ":" + c.Line : "")})" : "")}{(c.Unsure ? "  [?]" : "")}{why.GetValueOrDefault(c)}");
        }
        if (found.Count > 0 && about.Count > 0)
        {
            // Asked about one thing, likely not for the first time: the short form of what follows a full list.
            output.WriteLine();
            output.WriteLine($"(+ added, - removed, ~ changed{(changes.Any(c => c.Group == InsideGroup) ? $"; what a member was: contexus code <name> --at {from[..10]} [--vs <other commit, or now>]" : "")}{(changes.Any(c => c.Unsure) ? "; [?]: that file was read less well on one side" : "")})");
            if (gapNote != null && changes.Any(c => c.Unsure)) output.WriteLine(gapNote);
            return 0;
        }
        if (found.Count > 0)
        {
            output.WriteLine();
            output.WriteLine("+ added, - removed, ~ changed. A thing that was renamed or moved to another class shows as one removed and one added.");
            if (changes.Any(c => c.Group == InsideGroup))
                output.WriteLine($"What a member was before: contexus code <its name> --at {from[..10]}; the lines that changed in it: add --vs <the other commit, or now>");
            if (changes.Any(c => c.Unsure))
                output.WriteLine($"[?] on {changes.Count(c => c.Unsure)} of them: the reader could not resolve all of that file on one of the two sides, so the line may be a difference in reading, not in the code.");
            if (about.Count == 0 && !everything && tests + outside + blurred > 0)
            {
                var not = new List<string>();
                if (tests > 0) not.Add($"{tests} in the test projects");
                if (outside > 0) not.Add($"{outside} in calls into packages and the framework");
                if (blurred > 0) not.Add($"{blurred} in what the code does in files the reader resolved less well on one side");
                output.WriteLine($"Not listed: {string.Join("; ", not)}. Add --all to list them, or --about <words> to look for one.");
            }
        }
        if (gapNote != null) output.WriteLine(gapNote);
        return 0;
    }

    static readonly SemaphoreSlim GitLock = new(1, 1);

    /// <summary>The facts of one commit (or, with no commit, of the files as they are now) as a store file in
    /// the cache. A commit is checked out into a temporary folder, read there, and kept under its id.</summary>
    internal static async Task<string?> Take(string root, string top, string prefix, string cache, string? commit, bool source, bool restore, string version, Action<string> log)
    {
        var mode = source ? "source" : "build";
        if (commit == null)
        {
            var working = Path.Combine(cache, $"working-{mode}.db");
            log($"Reading the files as they are now{(source ? " (without the build)" : "")}");
            return await Indexer.SnapshotAsync(root, working, restore, version, log, source, "") == null ? null : working;
        }
        var kept = Path.Combine(cache, $"{commit}-{mode}-{version}.db");
        if (File.Exists(kept)) { File.SetLastWriteTimeUtc(kept, DateTime.UtcNow); return kept; }
        var tree = Path.Combine(Path.GetTempPath(), $"ctx-{commit[..12]}-{Guid.NewGuid():N}"[..40]);
        log($"Reading commit {commit[..10]}{(source ? " (without the build)" : "")}");
        try
        {
            // git keeps one list of work folders: two are not added to it at once.
            await GitLock.WaitAsync();
            try
            {
                if (Indexer.Git(top, "worktree", "add", "--detach", "--force", tree, commit) == null && !Directory.Exists(tree))
                    throw new IOException($"git could not check out {commit[..10]} into a temporary folder");
            }
            finally { GitLock.Release(); }
            var folder = prefix.Length == 0 ? tree : Path.Combine(tree, prefix);
            // Written under another name first: a half-written file is never taken for a finished one.
            var writing = kept + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp";
            if (!Directory.Exists(folder) || await Indexer.SnapshotAsync(folder, writing, restore, version, log, source, commit) == null) return null;
            File.Move(writing, kept, overwrite: true);
        }
        finally
        {
            await GitLock.WaitAsync();
            try
            {
                Indexer.Git(top, "worktree", "remove", "--force", tree);
                try { if (Directory.Exists(tree)) Directory.Delete(tree, recursive: true); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
                Indexer.Git(top, "worktree", "prune");
            }
            finally { GitLock.Release(); }
        }
        return kept;
    }

    /// <summary>The store of one commit, for reading a member as it was then: one that is already kept, in
    /// whichever way it was read, or else a new reading.</summary>
    internal static async Task<(string? Store, string? Commit, string Prefix, string? Problem)> At(string root, string rev, string version, Action<string> log)
    {
        if (Indexer.Git(root, "rev-parse", "--show-toplevel") is not { } top) return (null, null, "", $"{root} is not inside a git repository, so there is no earlier version to read");
        if (Indexer.Git(root, "rev-parse", "--verify", "--quiet", rev + "^{commit}") is not { } commit) return (null, null, "", $"git does not know a commit called {rev}");
        var prefix = Indexer.Git(root, "rev-parse", "--show-prefix") ?? "";
        var cache = Path.Combine(root, ".ctx", "cache");
        Directory.CreateDirectory(cache);
        File.WriteAllText(Path.Combine(cache, ".gitignore"), "*\n");
        var kept = Directory.EnumerateFiles(cache, $"{commit}-*.db").OrderByDescending(f => f.Contains("-build-", StringComparison.Ordinal)).ThenByDescending(File.GetLastWriteTimeUtc).FirstOrDefault();
        if (kept == null)
        {
            Env.Prepare();
            kept = await Take(root, top, prefix, cache, commit, false, true, version, log);
            Prune(cache);
        }
        return kept == null ? (null, commit, prefix, $"commit {commit[..10]} has no C# or Visual Basic code under this folder") : (kept, commit, prefix, null);
    }

    /// <summary>Old snapshots are dropped, the six used last are kept: each is the size of the store.</summary>
    static void Prune(string cache)
    {
        if (!Directory.Exists(cache)) return;
        foreach (var old in Directory.EnumerateFiles(cache, "*.db").Where(f => !Path.GetFileName(f).StartsWith("working-", StringComparison.Ordinal))
                     .OrderByDescending(File.GetLastWriteTimeUtc).Skip(6))
            File.Delete(old);
    }

    static List<Item> Mixed(Side a, Side b) =>
        a.Items.Values.Where(p => p.Kind == "project" && b.Items.TryGetValue(p.Id, out var other) && Text(p, "load") != Text(other, "load") &&
                                  (Text(p, "load") == "msbuild" || Text(other, "load") == "msbuild")).ToList();

    static bool IsTests(Item p) => p.Attrs.TryGetValue("tests", out var t) && t.ValueKind == JsonValueKind.True;

    static string? GapNote(Side a, Side b)
    {
        var reasons = a.Gaps.Keys.Union(b.Gaps.Keys).Where(r => a.Gaps.GetValueOrDefault(r) != b.Gaps.GetValueOrDefault(r)).Order(StringComparer.Ordinal).ToList();
        if (reasons.Count == 0) return null;
        return "Places the reader could not resolve, before → after: " + string.Join("; ", reasons.Select(r => $"{r} {a.Gaps.GetValueOrDefault(r)} → {b.Gaps.GetValueOrDefault(r)}")) +
               ". Where that number moved, a change above may be the reader seeing more or less, not the code doing more or less.";
    }

    // ---------------------------------------------------------------- reading a side

    static Dictionary<string, JsonElement> Parse(string? attrs)
    {
        if (string.IsNullOrEmpty(attrs)) return [];
        using var doc = JsonDocument.Parse(attrs);
        return doc.RootElement.ValueKind == JsonValueKind.Object ? doc.RootElement.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.Clone(), StringComparer.Ordinal) : [];
    }

    static string? Text(Item i, string key) => i.Attrs.TryGetValue(key, out var v) ? v.ValueKind == JsonValueKind.String ? v.GetString() : v.ToString() : null;

    static Side? Load(string? path, string label)
    {
        if (path == null) return null;
        var side = new Side { Label = label };
        using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
        db.Open();
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT id, kind, name, file, line_start, attrs, line_end FROM entities";
            using var r = cmd.ExecuteReader();
            while (r.Read())
                side.Items[r.GetString(0)] = new Item(r.GetString(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(4) ? null : r.GetInt64(4), Parse(r.IsDBNull(5) ? null : r.GetString(5)), r.IsDBNull(6) ? null : r.GetInt64(6));
        }
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT src, rel, dst, evidence_file, evidence_line, attrs FROM edges ORDER BY evidence_file, evidence_line";
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                var link = new Link(r.GetString(0), r.GetString(1), r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(4) ? null : r.GetInt64(4), Parse(r.IsDBNull(5) ? null : r.GetString(5)));
                if (link.Rel is "has_member" or "declares") side.Parent.TryAdd(link.Dst, link.Src);
                side.Links.TryAdd((link.Src, link.Rel, link.Dst), link);
                if (link.Rel == "registered_as") side.Registrations.Add(link);
                side.Places[(link.Src, link.Rel, link.Dst)] = side.Places.GetValueOrDefault((link.Src, link.Rel, link.Dst)) + 1;
            }
        }
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT reason, count(*) FROM gaps GROUP BY reason";
            using var r = cmd.ExecuteReader();
            while (r.Read()) side.Gaps[r.GetString(0)] = r.GetInt32(1);
        }
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT file, attrs FROM gaps WHERE file IS NOT NULL AND (reason LIKE 'code the compiler could not resolve%' OR reason LIKE 'reader error%' OR reason LIKE 'C# inside Razor%')";
            using var r = cmd.ExecuteReader();
            while (r.Read()) side.Unresolved[r.GetString(0)] = (side.Unresolved.GetValueOrDefault(r.GetString(0)) ?? "") + (r.IsDBNull(1) ? "" : Parse(r.GetString(1)).TryGetValue("detail", out var d) ? Show(d).Split(':')[0] : "");
        }
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT value FROM meta WHERE key = 'reading'";
            if (cmd.ExecuteScalar() is string reading) side.Reading = reading;
        }
        return side;
    }

    // ---------------------------------------------------------------- comparing

    static string Show(JsonElement v) => v.ValueKind switch
    {
        JsonValueKind.String => v.GetString() ?? "",
        JsonValueKind.Array => string.Join(", ", v.EnumerateArray().Select(Show)),
        _ => v.ToString(),
    };

    static List<string> ListOf(JsonElement v) => v.ValueKind == JsonValueKind.Array ? v.EnumerateArray().Select(Show).ToList() : [Show(v)];

    /// <summary>A thing by its kind and its name without the namespace: the file beside it says which one is meant.</summary>
    static string Described(Item i) => $"{i.Kind.Replace('_', ' ')} {Search.Brief(i.Kind, i.Name)}";

    static string GroupOf(Item i) =>
        Types.Contains(i.Kind) ? TypesGroup : Members.Contains(i.Kind) ? MembersGroup : i.Kind is "project" or "solution" or "package" ? Projects
        : i.Kind is "db_table" or "db_procedure" or "db_sequence" ? Data : i.Kind is "config_key" or "config_file" ? Settings : i.Kind == "view" ? Ui
        : i.Kind == "ui_event" ? Ui : i.Kind is "http_route" or "queue" or "grpc_service" or "grpc_method" or "wcf_service" or "wcf_operation" ? Doors : i.Id.StartsWith("infra:", StringComparison.Ordinal) ? Infra : Other;

    /// <summary>Whether the code of a member is other code now, by its fingerprint; null when it is the same
    /// or one side has none.</summary>
    static string? Rewritten(Item was, Item now) =>
        Text(was, "code_hash") is { } x && Text(now, "code_hash") is { } y && x != y
            ? $"its code changed ({(was.Lines == now.Lines ? Lines(now.Lines) : $"{Lines(was.Lines)} before, {now.Lines} now")})" : null;

    static readonly string[] WaysIn = ["serves_http", "consumes", "serves_grpc", "serves_wcf", "handles_event"];

    /// <summary>A project that switches nullable annotations on changes hundreds of signatures by one `?`:
    /// said once, with the names, unless every line was asked for.</summary>
    static List<Change> Fold(List<Change> found)
    {
        var shape = new System.Text.RegularExpressions.Regex("^(.*?): signature `(.*)` → `(.*)`$", System.Text.RegularExpressions.RegexOptions.Singleline);
        var alike = found.Where(c => c.Group == MembersGroup && shape.Match(c.Text) is { Success: true } m && m.Groups[2].Value != m.Groups[3].Value &&
                                     m.Groups[2].Value.Replace("?", "") == m.Groups[3].Value.Replace("?", "")).ToList();
        if (alike.Count < 4) return found;
        var names = alike.Select(c => shape.Match(c.Text).Groups[1].Value).ToList();
        // By class, with how many in each: short enough to read, and --all or --about <class> gives the members.
        static string Holder(string described) => described[(described.IndexOf(' ') + 1)..] is var name && name.LastIndexOf('.') is > 0 and var dot ? name[..dot] : name;
        var byClass = names.GroupBy(Holder).OrderByDescending(g => g.Count()).ThenBy(g => g.Key, StringComparer.Ordinal).Select(g => $"{g.Key} ({g.Count()})").ToList();
        var one = new Change(MembersGroup, "~", $"{alike.Count} members changed only in whether they can be null (a `?` added or taken away), in {byClass.Count} {(byClass.Count == 1 ? "class" : "classes")}: {string.Join(", ", byClass.Take(10))}{(byClass.Count > 10 ? $", and {byClass.Count - 10} more" : "")}. Each one: --all, or --about <class>", null, null);
        var at = found.IndexOf(alike[0]);
        var rest = found.Where(c => !alike.Contains(c)).ToList();
        rest.Insert(Math.Min(at, rest.Count), one);
        return rest;
    }

    static string Lines(long n) => n == 1 ? "1 line" : $"{n} lines";

    static List<Change> Compare(Side a, Side b, List<string>? apart = null)
    {
        var changes = new List<Change>();
        // Things with a place in the code of their own. A route or a setting exists through the code that
        // serves or reads it, and is spoken of there.
        static bool Listed(Item i) => i.Kind == "project" || Types.Contains(i.Kind) || Members.Contains(i.Kind) || i.Kind is "view" or "db_table" || i.Id.StartsWith("infra:", StringComparison.Ordinal);
        var added = b.Items.Values.Where(i => !a.Items.ContainsKey(i.Id) && i.Kind != "external").ToDictionary(i => i.Id, StringComparer.Ordinal);
        var removed = a.Items.Values.Where(i => !b.Items.ContainsKey(i.Id) && i.Kind != "external").ToDictionary(i => i.Id, StringComparer.Ordinal);
        bool Inside(Side side, Dictionary<string, Item> set, string id) => side.Parent.TryGetValue(id, out var parent) && (set.ContainsKey(parent) || Inside(side, set, parent));
        int Within(Side side, Dictionary<string, Item> set, string id) => set.Keys.Count(x => x != id && Under(side, x, id));
        static bool Under(Side side, string id, string top)
        {
            for (var cur = id; side.Parent.TryGetValue(cur, out var parent); cur = parent) if (parent == top) return true;
            return false;
        }

        // A method whose parameters changed has a new identity: said as one change, not as one gone and one new.
        var pairs = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var g in removed.Values.Where(i => Members.Contains(i.Kind) && !Inside(a, removed, i.Id)).GroupBy(i => (i.Kind, i.Name)))
        {
            var news = added.Values.Where(i => i.Kind == g.Key.Kind && i.Name == g.Key.Name && !Inside(b, added, i.Id)).ToList();
            if (g.Count() == 1 && news.Count == 1) pairs[g.First().Id] = news[0].Id;
        }
        foreach (var (was, now) in pairs)
        {
            var (x, y) = (removed[was], added[now]);
            // The same words on both sides: a type in it resolved on one side only. Not a change in the code.
            if (Text(x, "signature") != Text(y, "signature"))
                changes.Add(new Change(MembersGroup, "~", $"{Described(y)}: signature `{Text(x, "signature")}` → `{Text(y, "signature")}`", y.File, y.Line));
            if (Rewritten(x, y) is { } rewritten && !(Text(x, "signature") != Text(y, "signature") && x.Lines <= 1 && y.Lines <= 1))
                changes.Add(new Change(InsideGroup, "~", $"{Described(y)}: {rewritten}", y.File, y.Line, Lines: y.Lines, WasFile: x.File, WasLine: x.Line, WasLines: x.Lines));
            removed.Remove(was);
            added.Remove(now);
        }

        foreach (var (set, side, sign) in new[] { (added, b, "+"), (removed, a, "-") })
        foreach (var i in set.Values.Where(i => Listed(i) && !Inside(side, set, i.Id)).OrderBy(i => i.Name, StringComparer.Ordinal))
        {
            var inside = Within(side, set, i.Id);
            var more = new List<string>();
            if (inside > 0) more.Add(i.Kind == "project" ? $"{inside} types and members" : inside == 1 ? "1 member" : $"{inside} members");
            if (Members.Contains(i.Kind) && Text(i, "signature") is { } signature) more.Add($"`{signature}`");
            if (i.Attrs.TryGetValue("attributes", out var attrs)) more.Add("attributes " + string.Join(", ", ListOf(attrs).Select(x => $"[{x}]")));
            if (i.Attrs.TryGetValue("columns", out var columns)) more.Add("columns " + Show(columns));
            changes.Add(new Change(GroupOf(i), sign, Described(i) + (more.Count > 0 ? ": " + string.Join("; ", more) : ""), i.File, i.Line));
        }

        // Packages whose version changed in a file for all projects: not said again for each project.
        var central = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        // The same thing on both sides, said differently: an attribute more, another type, a column gone.
        foreach (var now in b.Items.Values.OrderBy(i => i.Name, StringComparer.Ordinal))
        {
            if (now.Kind == "external" || !a.Items.TryGetValue(now.Id, out var was)) continue;
            var parts = new List<string>();
            // A new signature already says that the type, the parameters or what is returned changed.
            var resigned = Text(was, "signature") != Text(now, "signature");
            foreach (var key in was.Attrs.Keys.Union(now.Attrs.Keys).Where(k => !Quiet.Contains(k) && !(resigned && k is "type" or "parameters" or "returns")).Order(StringComparer.Ordinal))
            {
                var (had, has) = (was.Attrs.TryGetValue(key, out var x), now.Attrs.TryGetValue(key, out var y));
                var label = key.Replace('_', ' ');
                if (had && has && x.GetRawText() == y.GetRawText()) continue;
                if ((had && x.ValueKind == JsonValueKind.Array) || (has && y.ValueKind == JsonValueKind.Array))
                {
                    var (before, after) = (had ? ListOf(x) : [], has ? ListOf(y) : []);
                    var plus = after.Except(before).ToList();
                    var minus = before.Except(after).ToList();
                    if (plus.Count + minus.Count == 0) continue;
                    // A file that sets packages or settings for every project: each one is a change of its own,
                    // and the same name on both sides is one change of its value.
                    if (now.Kind == "build_file" && key is "packages" or "settings" or "msbuild_sdks")
                    {
                        static (string Name, string Value) Cut(string entry) => entry.IndexOf(" = ", StringComparison.Ordinal) is > 0 and var eq ? (entry[..eq], entry[(eq + 3)..])
                            : entry.IndexOf(' ') is > 0 and var space ? (entry[..space], entry[(space + 1)..]) : (entry, "");
                        var what = key == "packages" ? "package" : key == "settings" ? "setting" : "build SDK";
                        var group = key == "settings" ? Infra : Projects;
                        var gone = minus.Select(Cut).GroupBy(x => x.Name).ToDictionary(g => g.Key, g => g.First().Value, StringComparer.OrdinalIgnoreCase);
                        foreach (var (name, value) in plus.Select(Cut))
                            if (gone.Remove(name, out var old)) { changes.Add(new Change(group, "~", $"{what} {name}: `{old}` → `{value}` in {now.Name}", now.File, null)); central.Add(name); }
                            else changes.Add(new Change(group, "+", $"{what} {name} {value} in {now.Name}", now.File, null));
                        foreach (var (name, value) in gone) changes.Add(new Change(group, "-", $"{what} {name} {value} in {now.Name}", now.File, null));
                        continue;
                    }
                    if (plus.Count + minus.Count > 14) { parts.Add($"{label}: {plus.Count} added, {minus.Count} removed ({string.Join(", ", plus.Select(p => "+ " + p).Concat(minus.Select(m => "- " + m)).Take(10))}, …)"); continue; }
                    parts.Add($"{label} {string.Join(", ", plus.Select(p => "+ " + p).Concat(minus.Select(m => "- " + m)))}");
                }
                else if (!had) parts.Add($"{label} is now {Show(y)}");
                else if (!has) parts.Add($"{label} is no longer {Show(x)}");
                else parts.Add($"{label} `{Show(x)}` → `{Show(y)}`");
            }
            if (Types.Contains(now.Kind) && was.File != now.File && was.File != null && now.File != null) parts.Add($"moved from {was.File}");
            // A value or the arguments of an attribute are resolved, a signature is written down: only the first can be lost in reading.
            // The words of the member itself are not the same: said even when it calls, reads and writes what it did before.
            // A declaration of one line whose signature changed has said so already.
            if (Rewritten(was, now) is { } rewritten && !(Text(was, "signature") != Text(now, "signature") && was.Lines <= 1 && now.Lines <= 1))
                changes.Add(new Change(InsideGroup, "~", $"{Described(now)}: {rewritten}", now.File, now.Line, Lines: now.Lines, WasFile: was.File, WasLine: was.Line, WasLines: was.Lines));
            if (parts.Count > 0) changes.Add(new Change(GroupOf(now), "~", $"{Described(now)}: {string.Join("; ", parts)}", now.File, now.Line, Does: !parts.Any(p => p.StartsWith("signature ", StringComparison.Ordinal)) && now.Kind != "project" && !now.Id.StartsWith("infra:", StringComparison.Ordinal)));
        }

        // What the code does: links that are new or gone between things that are on both sides.
        string Linked(Side side, Link l)
        {
            var verb = Rels.TryGetValue(l.Rel, out var r) ? r.Verb : l.Rel.Replace('_', ' ');
            var extra = l.Rel switch
            {
                "registered_as" when l.Attrs.TryGetValue("lifetime", out var life) => $" ({Show(life)}{(l.Attrs.TryGetValue("when", out var when) ? ", " + Show(when) : "")})",
                "references_package" when l.Attrs.TryGetValue("version", out var v) => $" {Show(v)}",
                "sets" when l.Attrs.TryGetValue("value", out var value) => $" to {Show(value)}",
                _ => "",
            };
            return $"{side.Name(l.Src)} {verb} {side.Name(l.Dst)}{extra}";
        }
        // An attribute put on something is in that thing's list of attributes: not also "creates the attribute".
        bool Attribute(Side side, Link l) => l.Rel == "creates" && side.Items.TryGetValue(l.Dst, out var made) && made.Name.EndsWith("Attribute", StringComparison.Ordinal);
        // A call into a package or the framework (Results.Ok, logger.LogInformation): rarely what was asked about.
        bool Outside(Side side, Link l) => l.Rel is "calls" or "references" or "creates" && (!side.Items.TryGetValue(l.Dst, out var to) || to.Kind == "external");
        // A method that only changed its parameters is the same method on both sides.
        string Now(string id) => pairs.GetValueOrDefault(id, id);
        var earlier = a.Links.Values.GroupBy(l => (Now(l.Src), l.Rel, Now(l.Dst))).ToDictionary(g => g.Key, g => g.First());
        foreach (var l in b.Links.Values.Where(l => !earlier.ContainsKey((l.Src, l.Rel, l.Dst)) && !Implied.Contains(l.Rel) && l.Rel != "registered_as"))
        {
            // New code does new things: said once, where the new thing itself is listed.
            // A new way in (a route, a message it handles) is said by itself all the same: it is what callers see.
            if (((added.ContainsKey(l.Src) || Inside(b, added, l.Src)) && !WaysIn.Contains(l.Rel)) || Attribute(b, l)) continue;
            changes.Add(new Change(Rels.TryGetValue(l.Rel, out var r) ? r.Group : Other, "+", Linked(b, l), l.File, l.Line, Minor: Outside(b, l), Does: true));
        }
        foreach (var (_, l) in earlier.Where(x => !b.Links.ContainsKey(x.Key) && !Implied.Contains(x.Key.Rel) && x.Key.Rel != "registered_as"))
        {
            if (((removed.ContainsKey(l.Src) || Inside(a, removed, l.Src)) && !WaysIn.Contains(l.Rel)) || Attribute(a, l)) continue;
            changes.Add(new Change(Rels.TryGetValue(l.Rel, out var r) ? r.Group : Other, "-", Linked(a, l), l.File, l.Line, Minor: Outside(a, l), Does: true));
        }
        // The same link in more or fewer places: a method that masked two fields and now masks four.
        foreach (var l in b.Links.Values.Where(l => l.Rel is "calls" or "creates" or "reads_table" or "writes_table" or "publishes" or "calls_http" or "reads_config"))
        {
            var key = (l.Src, l.Rel, l.Dst);
            if (!earlier.ContainsKey(key) || Attribute(b, l)) continue;
            var was = a.Places.Where(p => (Now(p.Key.Src), p.Key.Rel, Now(p.Key.Dst)) == key).Sum(p => p.Value);
            var now = b.Places.GetValueOrDefault(key);
            if (was != now) changes.Add(new Change(Rels[l.Rel].Group, "~", $"{Linked(b, l)}: on {was} {(was == 1 ? "line" : "lines")} before, on {now} now", l.File, l.Line, Minor: Outside(b, l), Does: true));
        }
        // The same link with another detail: a package version, the value a file sets.
        // An interface implemented with other type arguments: IRequest<OrderViewModel> → IRequest<OrderDetailViewModel>
        // (a base class with other ones is said by the class's own base type).
        foreach (var now in b.Links.Values.Where(l => l.Rel is "references_package" or "sets" or "implements"))
        {
            if (!a.Links.TryGetValue((now.Src, now.Rel, now.Dst), out var was)) continue;
            var key = now.Rel switch { "implements" => "type_arguments", "references_package" => "version", _ => "value" };
            var (x, y) = (was.Attrs.TryGetValue(key, out var p) ? Show(p) : null, now.Attrs.TryGetValue(key, out var q) ? Show(q) : null);
            if (x != y && !(now.Rel == "references_package" && central.Contains(b.Name(now.Dst)))) changes.Add(new Change(Rels[now.Rel].Group, "~", $"{b.Name(now.Src)} {Rels[now.Rel].Verb} {b.Name(now.Dst)}: {key.Replace('_', ' ')} `{x ?? "not stated"}` → `{y ?? "not stated"}`", now.File, now.Line));
        }
        // Registrations, place by place: the method that registers, the lifetime, the condition it sits under.
        static string? Attr(Link l, string key) => l.Attrs.TryGetValue(key, out var v) ? Show(v) : null;
        var regsBefore = a.Registrations.GroupBy(l => (Src: Now(l.Src), Dst: Now(l.Dst), In: Attr(l, "in"))).ToDictionary(g => g.Key, g => g.ToList());
        var regsNow = b.Registrations.GroupBy(l => (l.Src, l.Dst, In: Attr(l, "in"))).ToDictionary(g => g.Key, g => g.ToList());
        foreach (var key in regsBefore.Keys.Union(regsNow.Keys).OrderBy(k => k.Src, StringComparer.Ordinal).ThenBy(k => k.Dst, StringComparer.Ordinal).ThenBy(k => k.In, StringComparer.Ordinal))
        {
            var was = regsBefore.GetValueOrDefault(key) ?? [];
            var now = regsNow.GetValueOrDefault(key) ?? [];
            string Said(Side side, Link l) => $"{side.Name(l.Src)} {Rels["registered_as"].Verb} {side.Name(l.Dst)}";
            if (was.Count == 1 && now.Count == 1)
            {
                var (w, n) = (was[0], now[0]);
                if (Attr(w, "lifetime") != Attr(n, "lifetime"))
                    changes.Add(new Change(Wiring, "~", $"{Said(b, n)}: lifetime `{Attr(w, "lifetime") ?? "not stated"}` → `{Attr(n, "lifetime") ?? "not stated"}`", n.File, n.Line, Does: true));
                // The condition a registration sits under: "always" before, "if (useOnlyInMemoryDatabase)" now.
                if (Attr(w, "when") != Attr(n, "when"))
                    changes.Add(new Change(Wiring, "~", $"{Said(b, n)}: `{Attr(w, "when") ?? "always"}` → `{Attr(n, "when") ?? "always"}`", n.File, n.Line, Does: true));
                continue;
            }
            var left = was.ToList();
            foreach (var n in now)
            {
                var same = left.FindIndex(w => Attr(w, "lifetime") == Attr(n, "lifetime") && Attr(w, "when") == Attr(n, "when"));
                if (same >= 0) { left.RemoveAt(same); continue; }
                // New code does new things: a registration of a new class is said where the class is listed.
                if (!added.ContainsKey(n.Src) && !Inside(b, added, n.Src)) changes.Add(new Change(Wiring, "+", Linked(b, n), n.File, n.Line, Does: true));
            }
            foreach (var w in left)
                if (!removed.ContainsKey(w.Src) && !Inside(a, removed, w.Src)) changes.Add(new Change(Wiring, "-", Linked(a, w), w.File, w.Line, Does: true));
        }

        // The same package change in several projects is one change: "xunit 2.4.2 → 2.7.0 in A, B, C".
        var packages = changes.Where(c => c.Group == Projects && c.Text.Contains(" uses the package ", StringComparison.Ordinal)).ToList();
        foreach (var g in packages.GroupBy(c => (c.Sign, What: c.Text[(c.Text.IndexOf(" uses the package ", StringComparison.Ordinal) + 18)..])))
        {
            foreach (var c in g) changes.Remove(c);
            var users = g.Select(c => c.Text[..c.Text.IndexOf(" uses the package ", StringComparison.Ordinal)]).Distinct().Order(StringComparer.Ordinal).ToList();
            changes.Add(new Change(Projects, g.Key.Sign, $"package {g.Key.What.Replace(": version ", ": ")} in {string.Join(", ", users)}", users.Count == 1 ? g.First().File : null, users.Count == 1 ? g.First().Line : null));
        }

        // What changed in the tests is kept apart from what changed in the application.
        var testDirs = b.Items.Values.Concat(a.Items.Values).Where(i => i.Kind == "project" && i.File != null && i.Attrs.TryGetValue("tests", out var t) && t.ValueKind == JsonValueKind.True)
            .Select(i => (Path.GetDirectoryName(i.File!)?.Replace('\\', '/') ?? "") + "/").Distinct().ToList();
        var testNames = b.Items.Values.Concat(a.Items.Values).Where(i => i.Kind == "project" && i.Attrs.TryGetValue("tests", out var t) && t.ValueKind == JsonValueKind.True).Select(i => i.Name).ToHashSet(StringComparer.Ordinal);
        bool InTests(Change c) => c.File != null ? testDirs.Any(d => c.File.StartsWith(d, StringComparison.OrdinalIgnoreCase))
            : c.Group == Projects && c.Text.LastIndexOf(" in ", StringComparison.Ordinal) is > 0 and var at && c.Text[(at + 4)..].Split(", ").All(testNames.Contains);
        changes = changes.Select(c => InTests(c) ? c with { Group = TestsGroup } : c)
            .Select(c => c.File != null && (a.Unresolved.GetValueOrDefault(c.File) != b.Unresolved.GetValueOrDefault(c.File) ||
                                           (apart?.Any(d => c.File.StartsWith(d, StringComparison.OrdinalIgnoreCase)) ?? false)) ? c with { Unsure = true } : c).ToList();

        return changes.OrderBy(c => Array.IndexOf(Order, c.Group)).ThenBy(c => c.Sign == "~" ? 1 : c.Sign == "+" ? 0 : 2).ThenBy(c => c.Text, StringComparer.Ordinal).DistinctBy(c => (c.Group, c.Sign, c.Text, c.File)).ToList();
    }
}
