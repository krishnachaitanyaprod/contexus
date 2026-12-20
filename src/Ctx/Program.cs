using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using Ctx;

var version = Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "0.0.0";
if (Help.Run(args, Console.Out, Console.Error) is { } helped) return helped;
if (args[0] is "-v" or "--version") { Console.WriteLine($"contexus {version}"); return 0; }
if (args[0] is "find" or "show" or "callers" or "flow" or "brief" or "code" or "sql")
{
    // Every answer first checks the code against the last read; a failed check never stops an answer.
    var asked = args.Skip(1).ToList();
    var inAt = asked.IndexOf("--in");
    Fresh.Stale? stale = null;
    var folder = Path.GetFullPath(inAt >= 0 && inAt + 1 < asked.Count ? asked[inAt + 1] : ".");
    try { stale = Fresh.Check(folder, version); } catch (Exception) { }
    // The answer comes from the last read; a read for the next question goes on in the background.
    if (stale != null) stale = stale with { Reading = Fresh.ReadInBackground(folder, stale.NoBuild) };
    return Query.Run(args[0], asked, Console.Out, Console.Error, stale);
}
if (args[0] == "diff") return await Diff.RunAsync(args.Skip(1).ToList(), version, Console.Out, Console.Error, Console.Error.WriteLine);
if (args[0] == "fingerprint")
{
    // contexus fingerprint [--source <folder with Ctx.csproj>] [--json]: which build this is, and whether it is the build of that source.
    var a = args.Skip(1).ToList();
    var asJson = a.Remove("--json");
    var srcAt = a.IndexOf("--source");
    var differs = srcAt >= 0 && srcAt + 1 < a.Count && Directory.Exists(a[srcAt + 1]) ? Fingerprint.Differs(a[srcAt + 1]) : null;
    if (srcAt >= 0 && differs == null) { Console.Error.WriteLine("contexus fingerprint --source <the folder that holds Ctx.csproj>"); return 1; }
    if (asJson) Console.WriteLine(JsonSerializer.Serialize(new { engine = "dotnet", version, fingerprint = Fingerprint.Own, program = Environment.ProcessPath, differs_from_source = differs }, JsonOut.Options));
    else
    {
        Console.WriteLine($"contexus {version} (.NET reader), build {(Fingerprint.Own.Length > 0 ? Fingerprint.Own : "not recorded")}");
        if (differs is { Count: 0 }) Console.WriteLine("Built from this source: every source file is the one it was built from.");
        else if (differs != null) Console.WriteLine($"NOT built from this source: {differs.Count} source file{(differs.Count == 1 ? " differs" : "s differ")} (build it again): {string.Join(", ", differs.Take(8))}{(differs.Count > 8 ? ", …" : "")}");
    }
    return differs is { Count: > 0 } ? 1 : 0;
}
if (args[0] is "harvest" or "snapshot")
{
    // contexus harvest <folder> --out <store> [--commit <sha> | --worktree] [--build [--no-restore]] [--json]: the facts of a
    // folder as one store file, nothing written into the folder. All this reader hands on: the pages, the links and
    // the answers are made from the file by the code that is the same for every language.
    var a = args.Skip(1).ToList();
    var asJson = a.Remove("--json");
    var workTree = a.Remove("--worktree");
    var withBuild = a.Remove("--build");
    var noRestore = a.Remove("--no-restore");
    var outAt = a.IndexOf("--out");
    var commitAt = a.IndexOf("--commit");
    if (a.Count == 0 || a[0].StartsWith('-') || outAt < 0 || outAt + 1 >= a.Count) { Console.Error.WriteLine("contexus harvest <folder> --out <store file> [--commit <sha> | --worktree] [--build] [--json]"); return 1; }
    if (!Directory.Exists(a[0])) { Console.Error.WriteLine($"contexus: {Path.GetFullPath(a[0])} is not a folder"); return 1; }
    Env.Prepare();
    Indexer.Harvested? got;
    try
    {
        got = await Indexer.HarvestAsync(a[0], Path.GetFullPath(a[outAt + 1]), restore: withBuild && !noRestore, version, asJson ? Console.Error.WriteLine : _ => { }, sourceOnly: !withBuild,
                                         commitAt >= 0 && commitAt + 1 < a.Count ? a[commitAt + 1] : "", workTree);
    }
    catch (Exception e) when (e is UnauthorizedAccessException or IOException) { Console.Error.WriteLine($"contexus: could not write {a[outAt + 1]}: {e.Message}"); return 1; }
    catch (Exception e) when (Environment.GetEnvironmentVariable("CTX_TRACE") != "1")
    {
        Console.Error.WriteLine($"contexus: stopped by an error in the tool itself: {e.GetType().Name}: {Redact.Text(e.Message, Path.GetFullPath(a[0]))}");
        Console.Error.WriteLine("     Run it again with CTX_TRACE=1 to see where, and report it with that output.");
        return 2;
    }
    if (got == null) { Console.Error.WriteLine($"contexus: no .NET code to read in {Path.GetFullPath(a[0])}"); return 3; }
    if (asJson) Console.WriteLine(JsonSerializer.Serialize(new { engine = "dotnet", version, fingerprint = Fingerprint.Own, projects = new { read = got.ProjectsRead, fully = got.ProjectsFull, not_read = got.ProjectsSkipped },
        facts = new { entities = got.Facts.Entities.Count, edges = got.Facts.Edges.Count, gaps = got.Facts.Gaps.Count, files = got.Facts.Files.Count }, masked = got.Masked }, JsonOut.Options));
    return 0;
}
if (args[0] is not ("index" or "link")) { Console.Error.WriteLine($"contexus: unknown command {args[0]}\n\n{Help.Main}"); return 1; }

var rest = args.Skip(1).ToList();
if (args[0] == "link")
{
    var at = rest.IndexOf("--in");
    var folder = ".";
    if (at >= 0)
    {
        if (at + 1 >= rest.Count) { Console.Error.WriteLine("contexus: --in needs a folder"); return 1; }
        folder = rest[at + 1];
        rest.RemoveRange(at, 2);
    }
    var listOpen = rest.Remove("--open");
    var asJson = rest.Remove("--json");
    var noAsk = rest.Remove("--no-ask");
    var external = rest.Remove("--external");
    if (rest.FirstOrDefault(a => a.StartsWith('-')) is { } bad) { Console.Error.WriteLine($"contexus: unknown option {bad}. {Help.Hint("link")}"); return 1; }
    folder = Path.GetFullPath(folder);
    if (!Directory.Exists(folder)) { Console.Error.WriteLine($"contexus: {folder} is not a folder"); return 1; }
    try
    {
        if (external)
        {
            if (rest.Count == 0) { Console.Error.WriteLine("contexus: --external takes the places that are outside the system: hosts, gRPC or WCF services, messages or queues"); return 1; }
            var marked = Linker.MarkExternal(folder, rest);
            if (!asJson) Console.WriteLine(marked.Count == 0 ? "Already marked as outside the system." : $"Marked as outside the system (kept in .ctx/services.txt): {string.Join(", ", marked)}");
            return OpenReport(folder, asJson, Console.Out);
        }
        if (!File.Exists(Path.Combine(folder, ".ctx", BoundaryFile.Name))) { Console.Error.WriteLine($"contexus: {Path.Combine(folder, ".ctx", BoundaryFile.Name)} is not there: run `contexus index` in this repository first"); return 1; }
        if (listOpen) return OpenReport(folder, asJson, Console.Out);
        Env.Prepare();
        // Nothing named, at a terminal: ask where each open place is.
        if (rest.Count == 0 && !noAsk && !asJson && !Console.IsInputRedirected && !Console.IsOutputRedirected && Outside.Open(folder) is { Count: > 0 } questions)
            rest.AddRange(await AskWhere(folder, questions));
        if (rest.Count == 0 && Linker.Listed(folder) == 0)
        {
            // Nothing to fetch: say what is open and how to answer it.
            if (!asJson) Console.WriteLine("No other services are listed in .ctx/services.txt yet.");
            OpenReport(folder, asJson, Console.Out);
            return Outside.Open(folder).Count == 0 ? 0 : 1;
        }
        var log = asJson ? Console.Error : Console.Out;
        log.WriteLine($"Linking {folder}");
        var linked = await Linker.RunAsync(folder, rest, log.WriteLine);
        var still = Outside.Open(folder);
        if (asJson)
        {
            Console.WriteLine(JsonSerializer.Serialize(new
            {
                services = new { listed = linked.Listed, read = linked.Read, not_read = linked.Problems },
                connections = new { out_of_this_repository = linked.Outgoing, into_it = linked.Incoming, calls_with_no_match = linked.Unmatched, of_them_outside_the_system = linked.External },
                wrote = Path.GetRelativePath(folder, linked.Page).Replace('\\', '/'),
                open = Outside.Json(still),
                how_to_answer = still.Count > 0 ? Outside.HowToAnswer : null,
            }, JsonOut.Options));
            return linked.Read == 0 ? 1 : 0;
        }
        Console.WriteLine($"Services: {linked.Listed} listed, {linked.Read} read");
        Console.WriteLine($"Found:    {linked.Outgoing} connections out of this repository, {linked.Incoming} into it, {Plural(linked.Unmatched, "call")} with no match{(linked.External > 0 ? $" ({linked.External} to places marked as outside the system)" : "")}");
        Console.WriteLine($"Wrote:    {linked.Page}");
        if (still.Count > 0)
        {
            Console.WriteLine($"\nOpen:     {Plural(still.Count, "place")} this repository calls that nothing here or in the listed services answers:");
            Outside.Print(Console.Out, still);
            Console.WriteLine("  " + Outside.HowToAnswer);
        }
        return linked.Read == 0 ? 1 : 0;
    }
    catch (LinkException e) { Console.Error.WriteLine($"contexus: {e.Message}"); return 1; }
    catch (Exception e) when (e is UnauthorizedAccessException or IOException) { Console.Error.WriteLine($"contexus: {e.Message}"); return 1; }
}
var restore = !rest.Remove("--no-restore");
// Started by a question (Fresh.ReadInBackground): reads quietly, without the build, and only if no other read is going on.
var background = rest.Remove("--background");
// Nothing the repository defines runs unless asked: project files and sources are read as text. --build loads the
// projects through MSBuild, as IDEs do, which runs the build steps and source generators they name, and a restore.
var build = rest.Remove("--build");
var askedNoBuild = rest.Remove("--no-build");   // the default; still taken, for scripts that say it
if (build && (askedNoBuild || background)) { Console.Error.WriteLine($"contexus: --build and --no-build are opposites: give one. {Help.Hint("index")}"); return 1; }
var noBuild = !build;
if (noBuild) restore = false;
if (background) { Console.SetOut(TextWriter.Null); Console.SetError(TextWriter.Null); }
var json = rest.Remove("--json");
var force = rest.Remove("--force");
// With --json the summary is the only thing on standard output; what happens on the way goes to standard error.
var say = json ? Console.Error : Console.Out;
var typePages = false;
if (rest.IndexOf("--pages") is >= 0 and var pagesAt)
{
    if (pagesAt + 1 >= rest.Count || rest[pagesAt + 1] is not ("full" or "summary")) { Console.Error.WriteLine("contexus: --pages takes full or summary"); return 1; }
    typePages = rest[pagesAt + 1] == "full";
    rest.RemoveRange(pagesAt, 2);
}
if (rest.FirstOrDefault(a => a.StartsWith('-')) is { } unknown) { Console.Error.WriteLine($"contexus: unknown option {unknown}. {Help.Hint("index")}"); return 1; }
var root = Path.GetFullPath(rest.FirstOrDefault() ?? ".");
if (!Directory.Exists(root)) { Console.Error.WriteLine($"contexus: {root} is not a folder"); return 1; }
using var reading = background ? Fresh.Lock(root) : null;
if (background && reading == null) return 0;

// Nothing changed since the last read: reading again would give the same context.
var same = false;
if (!force && !typePages) try { same = Fresh.UpToDate(root, version); } catch (Exception) { }
if (same)
{
    Console.WriteLine(json ? JsonSerializer.Serialize(new { up_to_date = true, wrote = (string?)null }) : "Nothing changed since the last read: the context is up to date. To read everything again anyway: contexus index --force");
    return 0;
}
var watch = Stopwatch.StartNew();
say.WriteLine($"Reading {root}");
Env.Prepare();
IndexResult? result;
try { result = await Indexer.RunAsync(root, restore, version, say.WriteLine, typePages, noBuild); }
catch (Exception e) when (e is UnauthorizedAccessException or IOException)
{
    Console.Error.WriteLine($"contexus: could not write the context folder under {root}: {e.Message}");
    return 1;
}
catch (Exception e) when (Environment.GetEnvironmentVariable("CTX_TRACE") != "1")
{
    // A fault in this tool, not in the repository. Nothing half-written is left as the store: it is swapped in whole.
    Console.Error.WriteLine($"contexus: stopped by an error in the tool itself: {e.GetType().Name}: {Redact.Text(e.Message, root)}");
    Console.Error.WriteLine("     Run it again with CTX_TRACE=1 to see where, and report it with that output.");
    return 2;
}
if (result == null)
{
    Console.Error.WriteLine("contexus: no C# or Visual Basic code found under this folder, so there is nothing to read");
    return 1;
}

var facts = result.Facts;
var open = Outside.Open(root);
if (json)
{
    Console.WriteLine(JsonSerializer.Serialize(new
    {
        projects = new { read = result.ProjectsRead, fully = result.ProjectsFull, not_read = result.ProjectsSkipped },
        facts = new { entities = facts.Entities.Count, edges = facts.Edges.Count, gaps = facts.Gaps.Count, files = facts.Files.Count },
        wrote = ".ctx",
        seconds = Math.Round(watch.Elapsed.TotalSeconds, 1),
        masked = result.Masked,
        connections_inside = result.Connections.Inside,
        calls_nothing_here_answers = result.Connections.Outside,
        open = Outside.Json(open),
        how_to_answer = open.Count > 0 ? Outside.HowToAnswer : null,
        listed_services_not_matched = open.Count > 0 && Outside.Unmatched(root) ? Outside.RunLinkFirst : null,
        problems = result.ProjectsRead > result.ProjectsFull ? result.Problems.Take(10).ToList() : null,
    }, JsonOut.Options));
    return 0;
}
Console.WriteLine($"Projects: {result.ProjectsRead} read ({result.ProjectsFull} fully, {result.ProjectsRead - result.ProjectsFull} without the build), {result.ProjectsSkipped} not read");
Console.WriteLine($"Facts:    {facts.Entities.Count} entities, {facts.Edges.Count} edges, {facts.Gaps.Count} gaps, from {facts.Files.Count} files");
Console.WriteLine($"Wrote:    {result.OutDir} ({result.Pages} Markdown pages and store.db) in {watch.Elapsed.TotalSeconds:F1}s");
if (result.Masked > 0)
    Console.WriteLine($"Masked:   {result.Masked} values that looked like secrets or personal data were left out (listed in .ctx/gaps.md)");
if (result.Connections.Inside > 0)
    Console.WriteLine($"Inside:   {result.Connections.Inside} connections between the projects of this repository (see .ctx/connections.md)");
if (result.Connections.Outside > 0)
{
    Console.WriteLine($"\nOutside:  {result.Connections.Outside} calls that nothing in this repository answers (see .ctx/connections.md)");
    if (open.Count == 0) Console.WriteLine("  Each is answered by a service listed in .ctx/services.txt or marked as outside the system (contexus link refreshes the match).");
    else
    {
        Console.WriteLine($"  Still open, {Plural(open.Count, "place")}:");
        Outside.Print(Console.Out, open);
        Console.WriteLine("  " + (Outside.Unmatched(root) ? Outside.RunLinkFirst : Outside.HowToAnswer));
        if (!Outside.Unmatched(root)) Console.WriteLine("  At a terminal, contexus link with nothing after it asks about each one.");
    }
}
if (noBuild)
    Console.WriteLine("\nRead without the build: project files and sources were read as text, and nothing the repository defines was run.\n" +
                      "For a repository you trust, `contexus index --build` loads the projects through MSBuild, as IDEs do: more exact, and it runs the build steps they define.");
else if (result.ProjectsRead > result.ProjectsFull)
    Console.WriteLine("\nSome projects could not be loaded by the build on this machine and were read from their project file and source files instead (see .ctx/gaps.md).");
// A project that loaded fully can still produce build warnings (an outdated package, say): not our news to report.
if (result.Problems.Count > 0 && result.ProjectsRead > result.ProjectsFull)
{
    Console.WriteLine("\nProblems reported while loading:");
    foreach (var p in result.Problems.Take(10)) Console.WriteLine($"  - {(p.Length > 300 ? p[..300] + "…" : p)}");
}
return 0;

static string Plural(int n, string word) => n == 1 ? $"1 {word}" : $"{n} {word}s";

/// <summary>What is open, and how to answer it: for `link --open` and after `link --external`.</summary>
static int OpenReport(string folder, bool asJson, TextWriter output)
{
    var open = Outside.Open(folder);
    if (asJson)
    {
        output.WriteLine(JsonSerializer.Serialize(new { open = Outside.Json(open), how_to_answer = open.Count > 0 ? Outside.HowToAnswer : null,
                                                        listed_services_not_matched = open.Count > 0 && Outside.Unmatched(folder) ? Outside.RunLinkFirst : null }, JsonOut.Options));
        return 0;
    }
    if (open.Count == 0) { output.WriteLine("Nothing open: every call this repository makes is answered here, by a listed service, or is marked as outside the system."); return 0; }
    output.WriteLine($"Open: {Plural(open.Count, "place")} this repository calls that nothing here or in the listed services answers:");
    Outside.Print(output, open);
    output.WriteLine("  " + (Outside.Unmatched(folder) ? Outside.RunLinkFirst : Outside.HowToAnswer));
    return 0;
}

/// <summary>Asks, at a terminal, where the service behind each open place is. Returns the addresses and folders
/// given; places said to be outside the system are marked at once. A service named for one place is read at
/// once, so the places it also answers are not asked about.</summary>
static async Task<List<string>> AskWhere(string root, List<OpenTarget> questions)
{
    Console.WriteLine($"{Plural(questions.Count, "place")} this repository calls {(questions.Count == 1 ? "is" : "are")} answered by nothing in it. Where is the service behind each one?");
    Console.WriteLine("Type its git address (https or ssh) or its folder on this machine (from this repository's folder), a number to take a");
    Console.WriteLine("suggestion, e if it is outside the system (a payment provider, say), Enter to skip it for now, or q to stop asking.");
    var given = new List<string>();
    var outside = new List<string>();
    var answered = new List<Door>();
    foreach (var q in questions)
    {
        var left = q.Calls.Where(c => !answered.Any(s => s.Kind == c.Kind && Linker.Score(c, s) >= 0)).ToList();
        if (left.Count == 0) { Console.WriteLine($"\n{q.Label.Replace("`", "")}: answered by a service named above."); continue; }
        Console.WriteLine();
        Console.WriteLine($"{q.Label.Replace("`", "")}: {Plural(left.Count, "call")}, such as {Outside.What(left[0])} from {left[0].Member} ({left[0].File}:{left[0].Line})");
        for (var i = 0; i < q.Suggestions.Count; i++) Console.WriteLine($"  {i + 1}) {q.Suggestions[i].Where}: {q.Suggestions[i].Why}");
        while (true)
        {
            Console.Write("> ");
            var answer = Console.ReadLine()?.Trim();
            if (answer == null || answer.Equals("q", StringComparison.OrdinalIgnoreCase)) goto done;
            if (answer.Length == 0) break;
            if (answer.Equals("e", StringComparison.OrdinalIgnoreCase) || answer.Equals("external", StringComparison.OrdinalIgnoreCase)) { outside.Add(q.Target); break; }
            if (int.TryParse(answer, out var n) && n >= 1 && n <= q.Suggestions.Count) answer = q.Suggestions[n - 1].Where;
            else if (!Directory.Exists(Path.GetFullPath(answer, root)) && Linker.GitAddress(answer) == null)
            {
                Console.WriteLine("  That is neither a folder here nor an https or ssh git address. Try again, or press Enter to skip.");
                continue;
            }
            var (serves, problem) = await Linker.ServesAsync(root, answer, s => Console.WriteLine(s));
            if (serves == null) { Console.WriteLine($"  Not read: {problem}. Try another, or press Enter to skip."); continue; }
            given.Add(answer);
            answered.AddRange(serves);
            var hit = left.Count(c => serves.Any(s => s.Kind == c.Kind && Linker.Score(c, s) >= 0));
            Console.WriteLine($"  It serves {(hit == left.Count ? (left.Count == 1 ? "this call" : $"all {left.Count} of these calls") : $"{hit} of these {left.Count} calls")}.");
            break;
        }
    }
done:
    if (outside.Count > 0) Linker.MarkExternal(root, outside);
    return given.Distinct().ToList();
}

static class JsonOut
{
    public static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = true,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };
}
