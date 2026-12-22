using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using Ctx;

var version = Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "0.0.0";
// This tool reads .NET code. Everything else (the store, the pages, the links, the answers, the history, the help) is the
// shared core, the same for every language, which runs this program again as the .NET reader.
if (args.Length == 0 || args[0] is not ("-v" or "--version" or "fingerprint" or "harvest")) return Core.Run(args, Console.Error);
if (args[0] is "-v" or "--version") { Console.WriteLine($"contexus-dotnet {version} (.NET reader, with the core)"); return 0; }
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
if (args[0] == "harvest")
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
return 1;

static class JsonOut
{
    public static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = true,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };
}
