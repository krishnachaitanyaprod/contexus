using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using Ctx;

const string Usage = """
    usage: contexus index [folder] [--no-restore] [--pages full] [--json]
           contexus link [address or folder ...] [--open] [--external place ...] [--no-ask] [--in folder] [--json]
           contexus find <words> [--kind kind] [--limit n]
           contexus flow <route, name or id> [--steps]
           contexus callers <name or id> [--up]
           contexus show <name or id> [--only "part, part"] [--kind kind]
           contexus code <name or id> [--lines from-to] [--about words] [--limit lines] [--at commit [--vs commit|now]]
           contexus diff <commit> [<commit>] [--about words] [--all] [--no-build]
           contexus sql "<select ...>"
           (every question also takes --in folder and --json; find, flow, callers, show and code
            also take --project <name, folder or project file>, for a name that is in several projects)

      index   read every .NET project under the folder (default: the current one) and write the context
              to <folder>/.ctx/: Markdown pages you can commit, and store.db (ignored by git) for queries.
              The code is compiled in memory and never run. Unless --no-restore is given, projects whose
              packages are not on disk yet are restored first (`dotnet restore`, which writes to obj/ only).
              A page per type is written only with --pages full: `show` prints the same on request.
              Ends with the calls nothing in the repository answers; --json prints the summary as JSON.
      link    for a system of several repositories: find how this repository connects to the others.
              Give the git address (https or ssh) or folder of each other service once; they are kept in
              .ctx/services.txt. From an address, only the .ctx/boundary.json it has committed is fetched,
              never its code. A folder with no context of its own is read here from its source files and
              kept in .ctx/cache/; nothing is written into it. Writes .ctx/neighbours.md: what this
              repository calls, who calls it, what each offers.
              Given nothing at a terminal, it asks where the service behind each call that nothing here
              answers is, with suggestions from this machine. --open lists those calls without asking (for
              an agent to ask its user); --external <host, service, messages or queues> marks one as outside
              the system (a payment provider, say), so it is not asked about again.
      find    find things from what they do or what they are called: "place order", "invoice email",
              OrderService. Looks at names, comments, routes, tables, messages and folders. Ways into the
              code (routes, message handlers, pages) come first, and each line says what the thing is.
      flow    what happens when a route, a method or a message runs: the tables written and read, the
              messages published, the calls to other services, and what in the repository picks those
              up next. --steps lists every method on the path.
      callers who calls a method, grouped by project and folder, counting calls made through the
              interface it implements. --up follows the callers up to the routes, messages and pages
              they are reached from.
      show    everything known about one thing: where it is, what it calls, who calls it, its table, its
              registration, the gaps around it. --only prints just the parts named by a word of their
              heading: --only "called by, tables" for a method, --only "members, registered" for a class.
      code    the lines of one method or class, as the file is now: for the conditions and the order inside
              it, which are not facts in the store. Values that look like secrets are masked.
              One of several overloads is named with what it takes: Edit(CatalogItem). --at <commit> prints
              it as it was then; with --vs <commit> (or --vs now) only the lines that went and came.
              Part of a long one (a whole top-level program): --lines 30-60, or --about "db context" for
              the lines that have those words.
      diff    what changed in the code between a commit and the files as they are now (or a second
              commit): types, members and their attributes, routes, messages, tables, settings,
              registrations, and what calls what. --about phi keeps the changes that mention a word;
              --all also lists changes in the tests and in calls into packages.
              A commit is read once, in a temporary folder, and kept in .ctx/cache/. Both sides are
              read the same way; --no-build reads both from source only, which is quicker and less exact.
      sql     run a query on .ctx/store.db (tables entities, edges, gaps, files, meta). Read-only.
      --version

    Nothing leaves the machine: the tool sends no data anywhere. It downloads only the packages a normal
    `dotnet restore` would, and `link` fetches from the git addresses you give it. Values that look like
    secrets or personal data are masked before anything is written.
    """;

var version = Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "0.0.0";
if (args.Length == 0 || args[0] is "-h" or "--help" or "help") { Console.WriteLine(Usage); return args.Length == 0 ? 1 : 0; }
if (args[0] is "-v" or "--version") { Console.WriteLine($"contexus {version}"); return 0; }
if (args[0] is "find" or "show" or "callers" or "flow" or "code" or "sql") return Query.Run(args[0], args.Skip(1).ToList(), Console.Out, Console.Error);
if (args[0] == "diff") return await Diff.RunAsync(args.Skip(1).ToList(), version, Console.Out, Console.Error, Console.Error.WriteLine);
if (args[0] is not ("index" or "link")) { Console.Error.WriteLine($"contexus: unknown command {args[0]}\n\n{Usage}"); return 1; }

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
    if (rest.FirstOrDefault(a => a.StartsWith('-')) is { } bad) { Console.Error.WriteLine($"contexus: unknown option {bad}\n\n{Usage}"); return 1; }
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
var json = rest.Remove("--json");
// With --json the summary is the only thing on standard output; what happens on the way goes to standard error.
var say = json ? Console.Error : Console.Out;
var typePages = false;
if (rest.IndexOf("--pages") is >= 0 and var pagesAt)
{
    if (pagesAt + 1 >= rest.Count || rest[pagesAt + 1] is not ("full" or "summary")) { Console.Error.WriteLine("contexus: --pages takes full or summary"); return 1; }
    typePages = rest[pagesAt + 1] == "full";
    rest.RemoveRange(pagesAt, 2);
}
if (rest.FirstOrDefault(a => a.StartsWith('-')) is { } unknown) { Console.Error.WriteLine($"contexus: unknown option {unknown}\n\n{Usage}"); return 1; }
var root = Path.GetFullPath(rest.FirstOrDefault() ?? ".");
if (!Directory.Exists(root)) { Console.Error.WriteLine($"contexus: {root} is not a folder"); return 1; }

var watch = Stopwatch.StartNew();
say.WriteLine($"Reading {root}");
Env.Prepare();
IndexResult? result;
try { result = await Indexer.RunAsync(root, restore, version, say.WriteLine, typePages); }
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
if (result.ProjectsRead > result.ProjectsFull)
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
