using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.MSBuild;
using Microsoft.CodeAnalysis.VisualBasic;

namespace Ctx;

/// <summary>One project, compiled in memory and ready to be read.</summary>
/// <param name="Mode">
/// msbuild: loaded the way `dotnet build` would, with every reference.
/// source-only: MSBuild would not load the project here, so it was read from its project file and source files (see SourceProject).
/// </param>
public sealed record LoadedProject(string Path, string Name, string Language, Compilation Compilation,
                                   string Mode, IReadOnlyList<string> TargetFrameworks, IReadOnlyList<string> Problems)
{
    /// <summary>Assemblies of packages read in a version other than the one asked for (SourceProject.Result.Approximate).</summary>
    public IReadOnlyDictionary<string, string>? Approximate { get; init; }
}

public sealed class LoadResult : IDisposable
{
    public List<LoadedProject> Projects { get; } = [];
    /// <summary>Project files that are not read at all (F#), with the reason.</summary>
    public List<(string Path, string Reason)> Skipped { get; } = [];
    public List<string> Problems { get; } = [];
    internal MSBuildWorkspace? Workspace;
    /// <summary>The value $(SolutionDir) was read with, when projects use it.</summary>
    public string? SolutionDir { get; set; }
    /// <summary>What was taken from the package folder this machine shares between projects (SourceProject.Result.FromMachine).</summary>
    public SortedSet<string> FromMachine { get; } = new(StringComparer.Ordinal);
    public void Dispose() => Workspace?.Dispose();
}

public static class Loader
{
    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    static extern uint GetLongPathName(string shortPath, char[] longPath, uint size);

    /// <summary>A folder as the file system names it in full. On Windows a folder may be given by its short name
    /// (`C:\Users\RUNNER~1`, as %TEMP% often is) while MSBuild names the same files by the long one: the two must be
    /// one name, or files inside the repository would look outside it.</summary>
    public static string LongPath(string path)
    {
        var full = System.IO.Path.GetFullPath(path);
        if (!OperatingSystem.IsWindows() || !full.Contains('~')) return full;
        var buffer = new char[32768];
        var n = GetLongPathName(full, buffer, (uint)buffer.Length);
        return n > 0 && n < buffer.Length ? new string(buffer, 0, (int)n) : full;
    }

    static readonly HashSet<string> SkipDirs = new(StringComparer.OrdinalIgnoreCase)
        { "bin", "obj", ".git", ".ctx", ".vs", ".idea", "node_modules", "packages", "TestResults" };

    /// <summary>The folders never entered, in a fixed order: what the store says of this reader (Fresh.Covers).</summary>
    public static IReadOnlyList<string> SkippedFolders => SkipDirs.Order(StringComparer.Ordinal).ToList();

    /// <summary>True when the path has a build-output or tooling folder in it: never part of the source.</summary>
    public static bool IsIgnoredPath(string relative) =>
        relative.Split('/', '\\').Any(SkipDirs.Contains);

    /// <summary>
    /// The files under the root that are wanted. A folder that is a link is not entered (it can lead outside the
    /// repository, or back into it forever), and a file that is a link is taken only when it leads to a file inside.
    /// </summary>
    public static IEnumerable<string> FindFiles(string root, Func<string, bool> wanted)
    {
        var stack = new Stack<string>([root]);
        var real = RealPath(root);
        while (stack.Count > 0)
        {
            var dir = stack.Pop();
            List<FileSystemInfo> entries;
            try { entries = new DirectoryInfo(dir).EnumerateFileSystemInfos().ToList(); }
            catch (Exception e) when (e is UnauthorizedAccessException or IOException) { continue; }
            foreach (var f in entries.OfType<FileInfo>())
                if (wanted(f.FullName) && (f.LinkTarget == null || IsInside(real, RealPath(f.FullName)))) yield return f.FullName;
            foreach (var d in entries.OfType<DirectoryInfo>())
                if (d.LinkTarget == null && !SkipDirs.Contains(d.Name)) stack.Push(d.FullName);
        }
    }

    /// <summary>True when a path under the root leads outside it through a link (a linked file or folder).</summary>
    public static bool LeavesThroughLink(string root, string path)
    {
        var full = System.IO.Path.GetFullPath(path);
        var top = System.IO.Path.GetFullPath(root);
        if (!IsInside(top, full)) return false; // named outside on purpose (`..\Shared\Version.cs`): not a link
        return !IsInside(RealPath(top), RealPath(full));
    }

    static bool IsInside(string root, string path)
    {
        var r = root.TrimEnd(System.IO.Path.DirectorySeparatorChar, System.IO.Path.AltDirectorySeparatorChar);
        var cmp = OperatingSystem.IsWindows() || OperatingSystem.IsMacOS() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        return path.Equals(r, cmp) || path.StartsWith(r + System.IO.Path.DirectorySeparatorChar, cmp);
    }

    /// <summary>The path with every link in it followed.</summary>
    public static string RealPath(string path)
    {
        var full = System.IO.Path.GetFullPath(path);
        var top = System.IO.Path.GetPathRoot(full) ?? "";
        var current = top;
        foreach (var part in full[top.Length..].Split(System.IO.Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
        {
            var next = System.IO.Path.Combine(current, part);
            try
            {
                FileSystemInfo info = Directory.Exists(next) ? new DirectoryInfo(next) : new FileInfo(next);
                if (info.LinkTarget != null && info.ResolveLinkTarget(returnFinalTarget: true) is { } target)
                    next = target.FullName.Equals(next, StringComparison.Ordinal) ? next : RealPath(target.FullName);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
            current = next;
        }
        return current;
    }

    /// <summary>
    /// Each project also gets the projects its references reference, as the SDK gives them from the restore. A restore
    /// made another way (each project alone, without $(SolutionDir)) leaves them out. Kept in memory: nothing is written.
    /// </summary>
    static Solution WithTransitiveReferences(Solution solution)
    {
        foreach (var id in solution.ProjectIds)
        {
            var project = solution.GetProject(id)!;
            var have = project.ProjectReferences.Select(r => r.ProjectId).ToHashSet();
            var all = new HashSet<ProjectId>();
            var todo = new Queue<ProjectId>(have);
            while (todo.TryDequeue(out var at))
                if (all.Add(at) && solution.GetProject(at) is { } below) foreach (var r in below.ProjectReferences) todo.Enqueue(r.ProjectId);
            // Not one it already has as an assembly: the same types twice would be ambiguous.
            var assemblies = project.MetadataReferences.OfType<PortableExecutableReference>().Select(r => System.IO.Path.GetFileNameWithoutExtension(r.FilePath ?? "")).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var missing = all.Where(x => x != id && !have.Contains(x) && solution.GetProject(x) is { } other && !assemblies.Contains(other.AssemblyName)).ToList();
            if (missing.Count == 0) continue;
            try { solution = solution.AddProjectReferences(id, missing.Select(x => new ProjectReference(x))); }
            catch (InvalidOperationException) { /* would make a cycle: left as the build has it */ }
        }
        return solution;
    }

    /// <summary>The folder of the solution that lists the projects which use $(SolutionDir), with a separator at the end; null when none do.</summary>
    static string? SolutionDir(string root, List<string> projects)
    {
        var using_ = projects.Where(p => { try { return File.ReadAllText(p).Contains("$(SolutionDir)", StringComparison.OrdinalIgnoreCase); } catch (IOException) { return false; } }).ToList();
        if (using_.Count == 0) return null;
        var solutions = FindFiles(root, f => System.IO.Path.GetExtension(f).ToLowerInvariant() is ".sln" or ".slnx").Order(StringComparer.Ordinal).ToList();
        var best = solutions.Select(sln =>
            {
                string text;
                try { text = File.ReadAllText(sln); } catch (IOException) { return (Dir: "", Count: 0); }
                return (Dir: System.IO.Path.GetDirectoryName(sln)!, Count: using_.Count(p => text.Contains(System.IO.Path.GetFileName(p), StringComparison.OrdinalIgnoreCase)));
            })
            .Where(x => x.Count > 0).OrderByDescending(x => x.Count).ThenBy(x => x.Dir.Length).FirstOrDefault();
        return best.Count > 0 ? best.Dir + System.IO.Path.DirectorySeparatorChar : null;
    }

    /// <param name="sourceOnly">Read every project from its project file and source files, without the build.
    /// Less is resolved, but two commits read this way are read the same way whatever the machine could load.</param>
    public static async Task<LoadResult> LoadAsync(string root, bool restore, Action<string> log, bool sourceOnly = false)
    {
        var result = new LoadResult();
        var all = FindFiles(root, f => System.IO.Path.GetExtension(f).ToLowerInvariant() is ".csproj" or ".vbproj" or ".fsproj")
            .Order(StringComparer.Ordinal).ToList();
        foreach (var f in all.Where(f => f.EndsWith(".fsproj", StringComparison.OrdinalIgnoreCase)))
            result.Skipped.Add((f, "F# projects are not read: the compiler this tool reads with (Roslyn) covers C# and Visual Basic"));
        var projects = all.Where(f => !f.EndsWith(".fsproj", StringComparison.OrdinalIgnoreCase)).ToList();

        var noSdk = sourceOnly ? new Dictionary<string, string>() : MissingSdk(root, projects, result.Problems);
        // Projects written to be built from their solution (nopCommerce's plugins reference $(SolutionDir)\Presentation\Nop.Web\Nop.Web.csproj):
        // the folder of the solution that lists them, as building the solution sets it, for the restore and the read.
        var solutionDir = sourceOnly ? null : SolutionDir(root, projects);
        result.SolutionDir = solutionDir;
        if (restore && !sourceOnly) Restore(projects.Where(p => !noSdk.ContainsKey(p)).ToList(), log, result.Problems, solutionDir);
        Timing.Mark("restore");

        // 1. The real thing: MSBuild evaluates each project, so references, packages, generated code and
        //    conditional compilation are exactly what the build sees.
        var loaded = new Dictionary<string, List<Project>>(StringComparer.OrdinalIgnoreCase);
        var why = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (projects.Count > 0 && !sourceOnly)
        {
            try
            {
                // Lets projects for Windows desktop (WPF, Windows Forms) load on macOS and Linux too.
                var properties = new Dictionary<string, string> { ["EnableWindowsTargeting"] = "true" };
                if (solutionDir != null) properties["SolutionDir"] = solutionDir;
                var ws = result.Workspace = MSBuildWorkspace.Create(properties);
                ws.RegisterWorkspaceFailedHandler(e => { lock (result.Problems) result.Problems.Add(e.Diagnostic.Message); });
                foreach (var p in projects)
                {
                    if (noSdk.TryGetValue(p, out var missing)) { why[p] = missing; continue; }
                    if (ws.CurrentSolution.Projects.Any(x => Same(x.FilePath, p))) continue;
                    int before;
                    lock (result.Problems) before = result.Problems.Count;
                    try
                    {
                        var open = ws.OpenProjectAsync(p);
                        if (await Task.WhenAny(open, Task.Delay(TimeSpan.FromMinutes(10))) != open)
                            throw new TimeoutException("MSBuild did not finish loading it in 10 minutes");
                        await open;
                    }
                    catch (Exception e) { lock (result.Problems) result.Problems.Add($"{Rel(root, p)}: {e.Message}"); }
                    lock (result.Problems)
                    {
                        // The notice about which MSBuild is used comes first; the reason is the message after it.
                        var mine = result.Problems.Skip(before).ToList();
                        var reason = mine.FirstOrDefault(m => !m.StartsWith('[')) ?? mine.FirstOrDefault();
                        if (reason != null) why[p] = FirstLine(reason.Replace(p, System.IO.Path.GetFileName(p)).Replace(root + System.IO.Path.DirectorySeparatorChar, ""));
                    }
                }
                foreach (var p in WithTransitiveReferences(ws.CurrentSolution).Projects.Where(p => p.FilePath != null))
                {
                    if (!loaded.TryGetValue(p.FilePath!, out var list)) loaded[p.FilePath!] = list = [];
                    list.Add(p);
                }
            }
            catch (Exception e)
            {
                result.Problems.Add($"MSBuild could not be started: {e.Message}");
            }
        }

        Timing.Mark("msbuild load");
        // 2. Whatever would not load is read from its source files, in dependency order so a project
        //    still sees the types of the projects it references.
        var compiled = new Dictionary<string, Compilation>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in DependencyOrder(projects))
        {
            var name = System.IO.Path.GetFileNameWithoutExtension(p);
            var lang = p.EndsWith(".vbproj", StringComparison.OrdinalIgnoreCase) ? LanguageNames.VisualBasic : LanguageNames.CSharp;
            if (loaded.TryGetValue(p, out var flavors))
            {
                // A multi-targeted project loads once per target framework: read the first, name them all.
                var first = flavors[0];
                var comp = await first.GetCompilationAsync();
                if (comp != null && first.DocumentIds.Count > 0 && comp.GetSpecialType(SpecialType.System_Object).TypeKind != TypeKind.Error)
                {
                    var tfms = flavors.Select(f => Tfm(f.Name)).Where(t => t != null).Select(t => t!).Distinct().ToList();
                    if (tfms.Count == 0 && TfmOf(comp) is { } built) tfms = [built];
                    if (tfms.Count == 0) tfms = TargetFrameworksFromFile(p);
                    compiled[p] = comp;
                    result.Projects.Add(new LoadedProject(p, name, lang, comp, "msbuild", tfms, []));
                    continue;
                }
            }
            if (!sourceOnly) log($"  {Rel(root, p)}: did not load through MSBuild, reading it from the project file and source files");
            var source = SourceProject.Build(p, name, lang, compiled, restore, log);
            compiled[p] = source.Compilation;
            foreach (var m in source.FromMachine ?? []) result.FromMachine.Add(m);
            var reason = sourceOnly ? "read without the build, as asked" : why.TryGetValue(p, out var w) ? $"did not load through MSBuild ({w})" : "did not load through MSBuild on this machine";
            var sdkStyle = SdkOf(Xml(p)) != null;
            result.Projects.Add(new LoadedProject(p, name, lang, source.Compilation, "source-only",
                                                  TargetFrameworksFromFile(p).Select(t => SourceProject.Tfm(t, sdkStyle)).Distinct().ToList(),
                                                  [$"{reason}; {source.Note}"]) { Approximate = source.Approximate });
        }

        // 3. Source files that belong to no project at all.
        var seen = new HashSet<string>(result.Projects.SelectMany(p => p.Compilation.SyntaxTrees).Select(t => t.FilePath), StringComparer.OrdinalIgnoreCase);
        var owned = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        bool Owned(string? dir)
        {
            if (dir == null || dir.Length < root.Length) return false;
            if (owned.TryGetValue(dir, out var known)) return known;
            bool has;
            try { has = Directory.EnumerateFiles(dir, "*.*proj").Any(); }
            catch (Exception e) when (e is UnauthorizedAccessException or IOException) { has = false; }
            return owned[dir] = has || Owned(System.IO.Path.GetDirectoryName(dir));
        }
        foreach (var (ext, lang, label) in new[] { (".cs", LanguageNames.CSharp, "C#"), (".vb", LanguageNames.VisualBasic, "Visual Basic") })
        {
            var loose = FindFiles(root, f => f.EndsWith(ext, StringComparison.OrdinalIgnoreCase))
                .Where(f => !seen.Contains(f) && !Owned(System.IO.Path.GetDirectoryName(f))).Order(StringComparer.Ordinal).ToList();
            if (loose.Count == 0) continue;
            log($"  {loose.Count} {label} files belong to no project, reading them together");
            var name = $"Files without a project ({label})";
            result.Projects.Add(new LoadedProject(System.IO.Path.Combine(root, name), name, lang, SourceProject.Loose(name, lang, loose), "loose", [],
                [$"{loose.Count} {label} source files are not part of any project file, so they were read together against the running .NET {Environment.Version.Major} with no packages; names from other libraries are unresolved"]));
        }
        return result;
    }

    static string FirstLine(string text)
    {
        var line = text.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).FirstOrDefault() ?? "";
        return line.Length > 240 ? line[..240] + "…" : line;
    }

    /// <summary>The SDK a project file names ("Microsoft.NET.Sdk.Web"), or null for an old-style project.</summary>
    public static string? SdkOf(XDocument? doc) =>
        doc?.Root?.Attribute("Sdk")?.Value
        ?? doc?.Root?.Elements().FirstOrDefault(x => x.Name.LocalName == "Sdk")?.Attribute("Name")?.Value
        ?? doc?.Root?.Elements().FirstOrDefault(x => x.Name.LocalName == "Import" && x.Attribute("Sdk") != null)?.Attribute("Sdk")?.Value;

    static bool Same(string? a, string b) => a != null && string.Equals(System.IO.Path.GetFullPath(a), System.IO.Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase);

    static string Rel(string root, string path) => System.IO.Path.GetRelativePath(root, path).Replace('\\', '/');

    // "Web(net8.0)" -> "net8.0"
    static string? Tfm(string projectName)
    {
        var i = projectName.LastIndexOf('(');
        return i > 0 && projectName.EndsWith(')') ? projectName[(i + 1)..^1] : null;
    }

    /// <summary>The framework the build targeted, from the attribute the build stamps on every assembly:
    /// ".NETCoreApp,Version=v8.0" -> "net8.0".</summary>
    static string? TfmOf(Compilation comp)
    {
        var raw = comp.Assembly.GetAttributes().FirstOrDefault(a => a.AttributeClass?.Name == "TargetFrameworkAttribute")
            ?.ConstructorArguments.FirstOrDefault().Value as string;
        if (raw == null) return null;
        var parts = raw.Split(",Version=v");
        if (parts.Length != 2) return raw;
        return parts[0] switch
        {
            ".NETCoreApp" => (parts[1].StartsWith("1.") || parts[1].StartsWith("2.") || parts[1].StartsWith("3.") ? "netcoreapp" : "net") + parts[1],
            ".NETStandard" => "netstandard" + parts[1],
            ".NETFramework" => "net" + parts[1].Replace(".", ""),
            _ => raw,
        };
    }

    internal static XDocument? Xml(string path)
    {
        try { return XDocument.Load(path, LoadOptions.SetLineInfo); }
        catch (Exception) { return null; }
    }

    public static List<string> TargetFrameworksFromFile(string project)
    {
        // The project file first, then the Directory.Build.props files above it, where shared settings live.
        var docs = new List<XDocument?> { Xml(project) };
        for (var d = System.IO.Path.GetDirectoryName(project); d != null; d = System.IO.Path.GetDirectoryName(d))
            if (File.Exists(System.IO.Path.Combine(d, "Directory.Build.props"))) docs.Add(Xml(System.IO.Path.Combine(d, "Directory.Build.props")));
        var doc = docs.FirstOrDefault(x => x != null && x.Descendants().Any(e => e.Name.LocalName is "TargetFramework" or "TargetFrameworks" or "TargetFrameworkVersion"));
        if (doc == null) return [];
        var values = doc.Descendants().Where(e => e.Name.LocalName is "TargetFramework" or "TargetFrameworks" or "TargetFrameworkVersion")
            .SelectMany(e => e.Value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));
        return values.Distinct().ToList();
    }

    static readonly System.Collections.Concurrent.ConcurrentDictionary<string, List<string>> _projectRefs = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>The projects a project file references, and those its last restore recorded: a reference added by a
    /// rule in Directory.Build.targets (`..\Application\*.csproj` for every *Infrastructure project) is only there.</summary>
    public static List<string> ProjectReferencesFromFile(string project)
    {
        var assets = System.IO.Path.Combine(System.IO.Path.GetDirectoryName(project)!, "obj", "project.assets.json");
        var key = $"{project}|{File.GetLastWriteTimeUtc(project).Ticks}|{File.GetLastWriteTimeUtc(assets).Ticks}";
        return _projectRefs.GetOrAdd(key, _ => ReadProjectReferences(project));
    }

    static List<string> ReadProjectReferences(string p)
    {
        var doc = Xml(p);
        if (doc == null) return [];
        var dir = System.IO.Path.GetDirectoryName(p)!;
        var refs = doc.Descendants().Where(e => e.Name.LocalName == "ProjectReference")
            .Select(e => e.Attribute("Include")?.Value).Where(v => !string.IsNullOrWhiteSpace(v) && !v.Contains('*') && !v.Contains("$("))
            .Select(v => System.IO.Path.GetFullPath(System.IO.Path.Combine(dir, v!.Replace('\\', System.IO.Path.DirectorySeparatorChar))))
            .ToList();
        foreach (var r in RestoredReferences(p)) if (!refs.Contains(r, StringComparer.OrdinalIgnoreCase)) refs.Add(r);
        return refs;
    }

    /// <summary>The packages a project's last restore says it asked for itself (obj/project.assets.json): with
    /// Directory.Build.targets adding them by rule, the project file may name none.</summary>
    public static List<string> RestoredPackages(string project)
    {
        var assets = System.IO.Path.Combine(System.IO.Path.GetDirectoryName(project)!, "obj", "project.assets.json");
        if (!File.Exists(assets)) return [];
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(assets));
            var proj = doc.RootElement.GetProperty("project");
            var recorded = proj.GetProperty("restore").GetProperty("projectPath").GetString();
            if (recorded == null || !string.Equals(System.IO.Path.GetFileName(recorded), System.IO.Path.GetFileName(project), StringComparison.OrdinalIgnoreCase)) return [];
            return proj.GetProperty("frameworks").EnumerateObject()
                .SelectMany(fw => fw.Value.TryGetProperty("dependencies", out var d) ? d.EnumerateObject().Select(x => x.Name) : [])
                .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }
        catch (Exception e) when (e is System.Text.Json.JsonException or IOException or KeyNotFoundException or InvalidOperationException) { return []; }
    }

    /// <summary>Project references in obj/project.assets.json, written by an earlier restore, moved with the folder if the
    /// repository was restored somewhere else. Read as data; nothing is run.</summary>
    static List<string> RestoredReferences(string project)
    {
        var assets = System.IO.Path.Combine(System.IO.Path.GetDirectoryName(project)!, "obj", "project.assets.json");
        if (!File.Exists(assets)) return [];
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(assets));
            var restore = doc.RootElement.GetProperty("project").GetProperty("restore");
            var recorded = restore.GetProperty("projectPath").GetString();
            if (recorded == null || !string.Equals(System.IO.Path.GetFileName(recorded), System.IO.Path.GetFileName(project), StringComparison.OrdinalIgnoreCase)) return [];
            var from = System.IO.Path.GetDirectoryName(recorded)!;
            var to = System.IO.Path.GetDirectoryName(project)!;
            var found = new List<string>();
            foreach (var fw in restore.GetProperty("frameworks").EnumerateObject())
                if (fw.Value.TryGetProperty("projectReferences", out var pr))
                    foreach (var r in pr.EnumerateObject())
                    {
                        var path = System.IO.Path.GetFullPath(System.IO.Path.Combine(to, System.IO.Path.GetRelativePath(from, r.Name)));
                        if (File.Exists(path) && !found.Contains(path, StringComparer.OrdinalIgnoreCase)) found.Add(path);
                    }
            return found;
        }
        catch (Exception e) when (e is System.Text.Json.JsonException or IOException or KeyNotFoundException or InvalidOperationException or ArgumentException) { return []; }
    }

    static List<string> DependencyOrder(List<string> projects)
    {
        var known = new HashSet<string>(projects, StringComparer.OrdinalIgnoreCase);
        var done = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var order = new List<string>();
        void Visit(string p)
        {
            if (!done.Add(p)) return;
            foreach (var r in ProjectReferencesFromFile(p).Where(known.Contains).Order(StringComparer.Ordinal)) Visit(r);
            order.Add(p);
        }
        foreach (var p in projects) Visit(p);
        return order;
    }

    internal static bool OwningProjectDir(string file, string projectDir)
    {
        for (var d = System.IO.Path.GetDirectoryName(file); d != null && d.Length >= projectDir.Length; d = System.IO.Path.GetDirectoryName(d))
        {
            if (string.Equals(d, projectDir, StringComparison.OrdinalIgnoreCase)) return true;
            if (Directory.EnumerateFiles(d, "*.*proj").Any()) return false;
        }
        return false;
    }

    /// <summary>
    /// Packages have to be on disk for MSBuild to resolve them. `dotnet restore` downloads packages and
    /// writes only to obj/; it does not build or run the project's code.
    /// </summary>
    static void Restore(List<string> projects, Action<string> log, List<string> problems, string? solutionDir)
    {
        var failed = new List<(string Project, string Reason)>();
        foreach (var p in projects)
        {
            var assets = System.IO.Path.Combine(System.IO.Path.GetDirectoryName(p)!, "obj", "project.assets.json");
            if (File.Exists(assets)) continue;
            // Old-style projects (packages.config) are not restored by `dotnet restore`; their packages are
            // resolved separately when the project is read (see SourceProject).
            if (SdkOf(Xml(p)) == null) continue;
            log($"  restoring packages for {System.IO.Path.GetFileName(p)}");
            var run = solutionDir != null
                ? Env.Run(System.IO.Path.GetDirectoryName(p)!, TimeSpan.FromMinutes(5), "restore", p, "-v", "q", "-p:EnableWindowsTargeting=true", $"-p:SolutionDir={solutionDir}")
                : Env.Run(System.IO.Path.GetDirectoryName(p)!, TimeSpan.FromMinutes(5), "restore", p, "-v", "q", "-p:EnableWindowsTargeting=true");
            if (run == null) { problems.Add("could not run `dotnet restore`: no .NET SDK was found on this machine"); return; }
            if (run.Value.Code == 0) continue;
            // "/usr/.../Some.targets(184,5): error NETSDK1045: ..." -> "error NETSDK1045: ..."
            var error = run.Value.Output.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .FirstOrDefault(l => l.Contains("error", StringComparison.OrdinalIgnoreCase));
            var at = error?.IndexOf(": error ", StringComparison.OrdinalIgnoreCase) ?? -1;
            failed.Add((System.IO.Path.GetFileName(p), FirstLine(at >= 0 ? error![(at + 2)..] : error ?? run.Value.Output)));
        }
        // Projects that fail for the same reason are named together.
        foreach (var g in failed.GroupBy(f => f.Reason, StringComparer.Ordinal))
        {
            var names = g.Select(f => f.Project).ToList();
            problems.Add($"restore failed for {(names.Count == 1 ? names[0] : $"{names.Count} projects ({string.Join(", ", names.Take(3))}{(names.Count > 3 ? ", …" : "")})")}: {g.Key}");
        }
    }

    /// <summary>
    /// Projects whose global.json asks for a .NET SDK this machine does not have. MSBuild cannot load
    /// them, so they are named once here instead of failing one by one.
    /// </summary>
    static Dictionary<string, string> MissingSdk(string root, List<string> projects, List<string> problems)
    {
        var missing = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var group in projects.GroupBy(p => GlobalJsonOf(System.IO.Path.GetDirectoryName(p)!), StringComparer.OrdinalIgnoreCase))
        {
            if (group.Key == "") continue;
            var run = Env.Run(System.IO.Path.GetDirectoryName(group.First())!, TimeSpan.FromMinutes(1), "--version");
            if (run is not { Code: not 0 } r || SdkNotFound(r.Output, Rel(root, group.Key)) is not { } reason) continue;
            var n = group.Count();
            problems.Add($"{reason}: install it, or let global.json roll forward (\"rollForward\": \"latestMajor\"); until then {(n == 1 ? "1 project is read from its" : $"{n} projects are read from their")} source files only");
            foreach (var p in group) missing[p] = reason;
        }
        return missing;
    }

    static string GlobalJsonOf(string dir)
    {
        for (var d = dir; d != null; d = System.IO.Path.GetDirectoryName(d))
            if (File.Exists(System.IO.Path.Combine(d, "global.json"))) return System.IO.Path.Combine(d, "global.json");
        return "";
    }

    /// <summary>"global.json asks for .NET SDK 10.0.403, and this machine has 10.0.401", from dotnet's own message.</summary>
    internal static string? SdkNotFound(string output, string globalJson)
    {
        var asked = System.Text.RegularExpressions.Regex.Match(output, @"Requested SDK version:\s*(\S+)");
        if (!asked.Success) return null;
        var have = System.Text.RegularExpressions.Regex.Matches(output, @"^\s*(\d+\.\d+\.\d+\S*) \[", System.Text.RegularExpressions.RegexOptions.Multiline)
            .Select(m => m.Groups[1].Value).Distinct().ToList();
        return $"{globalJson} asks for .NET SDK {asked.Groups[1].Value}, and this machine has "
             + (have.Count > 0 ? string.Join(", ", have) : "no .NET SDK");
    }
}
