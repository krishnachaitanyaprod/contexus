using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Diagnostics;
using Microsoft.CodeAnalysis.Operations;

namespace Ctx;

/// <summary>
/// The core layer: facts every .NET project has, whatever framework it uses.
///   solutions, projects, target frameworks, project and package references
///   types and members, with inheritance, interface implementations and attributes
///   who calls, creates, reads and writes what, as the compiler resolved it
/// It reads symbols and operations, which are the same for C# and Visual Basic, so there is one code path.
/// </summary>
public sealed partial class CoreReader(string root, Facts facts)
{
    readonly string _root = Loader.LongPath(root);
    // Rooted project path -> its entity id.
    readonly Dictionary<string, string> _projectIds = new(StringComparer.OrdinalIgnoreCase);
    string? _solutionDir;
    // Assembly name -> project entity id, to say which project declares a type.
    readonly Dictionary<string, string> _assemblyProject = new(StringComparer.Ordinal);
    /// <summary>Assemblies of packages read in a version other than the one asked for, and what was read in place of what.</summary>
    readonly Dictionary<string, string> _approximate = new(StringComparer.OrdinalIgnoreCase);

    static readonly SymbolDisplayFormat NameFormat = new(
        globalNamespaceStyle: SymbolDisplayGlobalNamespaceStyle.Omitted,
        typeQualificationStyle: SymbolDisplayTypeQualificationStyle.NameAndContainingTypesAndNamespaces,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        memberOptions: SymbolDisplayMemberOptions.IncludeContainingType,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.UseSpecialTypes);

    static readonly SymbolDisplayFormat Short = SymbolDisplayFormat.MinimallyQualifiedFormat;

    public async Task ReadAsync(LoadResult load)
    {
        _config = ConfigFiles.Read(_root, facts);
        Inside(load);
        Apart(load);
        foreach (var p in load.Projects)
        {
            var id = $"dotnet:project:{Rel(p.Path)}";
            _projectIds[p.Path] = id;
            _assemblyProject[p.Compilation.AssemblyName ?? p.Name] = id;
            foreach (var (assembly, text) in p.Approximate ?? new Dictionary<string, string>()) _approximate.TryAdd(assembly, text);
        }
        ReadSolutions();
        foreach (var (path, reason) in load.Skipped)
        {
            facts.Entity($"dotnet:project:{Rel(path)}", "project", Path.GetFileNameWithoutExtension(path), Rel(path), 1)
                .Attrs["load"] = "not read";
            facts.Gap("project not read", $"dotnet:project:{Rel(path)}", Rel(path), 1, reason);
            AddFile(path);
        }
        _solutionDir = load.SolutionDir;
        foreach (var p in load.Projects) ReadProjectFile(p);
        foreach (var p in load.Projects) foreach (var t in p.Compilation.SyntaxTrees) _treeOwners.TryAdd(t, p.Compilation);
        foreach (var p in load.Projects) { _routeTables[p.Path] = RouteTables.Read(p.Compilation); _routePrefixes[p.Path] = RouteTables.ConventionPrefix(p.Compilation); }
        foreach (var p in load.Projects) Declare(p);
        foreach (var p in load.Projects)
        {
            // Said out loud, so nobody takes a page that "calls nothing" for a page that calls nothing.
            var id = _projectIds[p.Path];
            if (p.Language != LanguageNames.CSharp || (facts.Entities[id].Attrs.GetValueOrDefault("sdk") as string ?? "none").StartsWith("none", StringComparison.Ordinal)) continue;
            if (RazorFiles.Compiled(p.Compilation) || RazorFiles.Files(Path.GetDirectoryName(p.Path)!) is not { Count: > 0 } razor) continue;
            facts.Gap("C# inside Razor files not read", id, Rel(p.Path), 1,
                      $"{razor.Count} .razor/.cshtml files: the Razor compiler of the installed .NET SDK could not be used by this build of the tool (it is newer than the tool's own compiler). Their routes, models and injections are still read.");
        }
        Timing.Mark("compile and declare");
        foreach (var p in load.Projects) await ReadBodiesAsync(p);
        Timing.Mark("read bodies");
        Finish();
        // A fact resolved through a package read in another version than the one asked for is degraded, and says which.
        foreach (var edge in facts.Edges.Values)
            foreach (var end in new[] { edge.Dst, edge.Src })
                if (facts.Entities.TryGetValue(end, out var ext) && ext.Kind == "external" && ext.Attrs.GetValueOrDefault("degraded") is string how) { edge.Attrs["degraded"] = how; break; }
        Timing.Mark("finish");
        Views.Read(_root, facts, ViewCalls, PageRoutes);
        Infra.Read(_root, facts);
        SqlFiles.Read(_root, facts);
        SqlFiles.Prune(facts);
        SqlFiles.Unify(facts);
        Timing.Mark("views and infra");
    }

    /// <summary>
    /// Two projects of one repository can build an assembly of the same name (two copies of a solution, a v1 and
    /// a v2 folder). Their types would then be taken for one another, so every copy after the first is read under
    /// a name of its own.
    /// </summary>
    /// <summary>
    /// A source file reached through a link that leads outside the repository (a linked file or folder) is not the
    /// repository's: it is taken out before anything is read, and named as a gap.
    /// </summary>
    /// <summary>Deepest nesting followed: far past hand-written code. Counted without recursion, and no further than the limit.</summary>
    const int MaxDepth = 1500;

    static bool TooDeep(SyntaxTree tree)
    {
        try
        {
            var stack = new Stack<(SyntaxNode Node, int Depth)>();
            stack.Push((tree.GetRoot(), 0));
            while (stack.Count > 0)
            {
                var (n, d) = stack.Pop();
                if (d >= MaxDepth) return true;
                foreach (var c in n.ChildNodes()) stack.Push((c, d + 1));
            }
            return false;
        }
        catch (InsufficientExecutionStackException) { return true; }
    }

    void Inside(LoadResult load)
    {
        var pruned = new Dictionary<Compilation, Compilation>();
        for (var i = 0; i < load.Projects.Count; i++)
        {
            var p = load.Projects[i];
            var outside = p.Compilation.SyntaxTrees.Where(t => t.FilePath.Length > 0 && Loader.LeavesThroughLink(_root, t.FilePath)).ToList();
            // Code nested deeper than any person writes (generated data, tens of thousands of chained calls) runs a
            // reader out of stack or takes minutes: the file is left out and said, and the rest is read.
            var deep = p.Compilation.SyntaxTrees.Where(t => t.FilePath.Length > 0 && !outside.Contains(t) && TooDeep(t)).ToList();
            foreach (var t in deep)
                facts.Gap("file left out: its code is nested too deeply to read (generated code or data?)", $"dotnet:project:{Rel(p.Path)}", Rel(t.FilePath), null);
            if (outside.Count == 0 && deep.Count == 0) continue;
            if (outside.Count > 0)
                facts.Gap("files reached through a link that leads outside the repository: not read", $"dotnet:project:{Rel(p.Path)}", Rel(outside[0].FilePath), null,
                          $"{outside.Count} files, for example {Rel(outside[0].FilePath)}");
            outside.AddRange(deep);
            var kept = p.Compilation.RemoveSyntaxTrees(outside);
            pruned[p.Compilation] = kept;
            load.Projects[i] = p with { Compilation = kept };
        }
        Rewire(load, pruned);
    }

    static void Apart(LoadResult load)
    {
        var taken = new HashSet<string>(StringComparer.Ordinal);
        var renamed = new Dictionary<Compilation, Compilation>();
        for (var i = 0; i < load.Projects.Count; i++)
        {
            var p = load.Projects[i];
            var name = p.Compilation.AssemblyName ?? p.Name;
            if (taken.Add(name)) continue;
            var n = 2;
            while (!taken.Add($"{name}~{n}")) n++;
            var apart = p.Compilation.WithAssemblyName($"{name}~{n}");
            renamed[p.Compilation] = apart;
            load.Projects[i] = p with { Compilation = apart };
        }
        Rewire(load, renamed);
    }

    /// <summary>Points the references of every project at the compilations that replaced the old ones.</summary>
    static void Rewire(LoadResult load, Dictionary<Compilation, Compilation> renamed)
    {
        if (renamed.Count == 0) return;
        for (var i = 0; i < load.Projects.Count; i++)
        {
            var p = load.Projects[i];
            var comp = p.Compilation;
            foreach (var r in comp.References.OfType<CompilationReference>().ToList())
                if (renamed.TryGetValue(r.Compilation, out var apart)) comp = comp.ReplaceReference(r, apart.ToMetadataReference(r.Properties.Aliases, r.Properties.EmbedInteropTypes));
            if (!ReferenceEquals(comp, p.Compilation)) load.Projects[i] = p with { Compilation = comp };
        }
    }

    // ---------------------------------------------------------------- paths

    /// <summary>Repo-relative path with forward slashes, or null for a file outside the repo or in bin/obj.</summary>
    string? RepoPath(string? path)
    {
        if (string.IsNullOrEmpty(path) || !Path.IsPathRooted(path)) return null;
        var rel = Path.GetRelativePath(_root, path).Replace('\\', '/');
        if (rel.StartsWith("../", StringComparison.Ordinal) || rel == ".." || Path.IsPathRooted(rel)) return null;
        return Loader.IsIgnoredPath(rel) ? null : AsOnDisk(rel);
    }

    string Rel(string path) => Path.GetRelativePath(_root, path).Replace('\\', '/');

    readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> _asOnDisk = new(StringComparer.Ordinal);
    readonly System.Collections.Concurrent.ConcurrentDictionary<string, (HashSet<string> Exact, Dictionary<string, string> Any)> _listed = new(StringComparer.Ordinal);

    /// <summary>
    /// A repo-relative path spelled the way the disk spells it. Where case does not matter (Windows, macOS) the build
    /// names a file the way the project file wrote it (services\orderservice.cs for Services/OrderService.cs): that
    /// is a path git does not know, so commits and documents would not be tied to the file. A part that is not on
    /// the disk (a generated file) stays as it was given.
    /// </summary>
    string AsOnDisk(string rel)
    {
        if (OperatingSystem.IsLinux()) return rel;
        return _asOnDisk.GetOrAdd(rel, r =>
        {
            var parts = r.Split('/');
            var dir = _root;
            for (var i = 0; i < parts.Length; i++)
            {
                if (parts[i] is "." or "..") return r;
                var (exact, any) = _listed.GetOrAdd(dir, d =>
                {
                    var names = new List<string>();
                    try { names.AddRange(Directory.EnumerateFileSystemEntries(d).Select(e => Path.GetFileName(e)!).Order(StringComparer.Ordinal)); }
                    catch (Exception e) when (e is UnauthorizedAccessException or IOException) { }
                    var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var n in names) map.TryAdd(n, n);
                    return (names.ToHashSet(StringComparer.Ordinal), map);
                });
                // The exact spelling first, for a disk that holds both Order.cs and order.cs.
                if (!exact.Contains(parts[i]))
                {
                    if (!any.TryGetValue(parts[i], out var real)) return string.Join('/', parts);
                    parts[i] = real;
                }
                dir = Path.Combine(dir, parts[i]);
            }
            return string.Join('/', parts);
        });
    }

    void AddFile(string path, string? inRepo = null)
    {
        var rel = inRepo ?? Rel(path);
        if (facts.Files.ContainsKey(rel) || !File.Exists(path)) return;
        var bytes = File.ReadAllBytes(path);
        facts.Files[rel] = Facts.HashOf(bytes);
        // After a merge that stopped half way: the compiler reads the first side, so the other side's code is missing.
        var text = System.Text.Encoding.UTF8.GetString(bytes);
        if (ConflictStart().IsMatch(text) && ConflictEnd().IsMatch(text))
            facts.Gap("file with merge conflict markers: only the first side of each conflict is read", null, rel, null);
    }

    Location? RepoLocation(ISymbol s) =>
        s.Locations.Where(l => l.IsInSource && RepoPath(l.SourceTree?.FilePath) != null)
            .OrderBy(l => l.SourceTree!.FilePath, StringComparer.Ordinal).ThenBy(l => l.SourceSpan.Start).FirstOrDefault();

    bool InRepo(ISymbol s) => RepoLocation(s) != null;

    /// <summary>
    /// C# written inside a .razor or .cshtml file is compiled as part of a generated class, with each piece
    /// marked with the line of the file it came from. This is that file's path, as the compiler has it.
    /// </summary>
    internal static string? RazorPath(Location l)
    {
        if (!l.IsInSource) return null;
        var mapped = l.GetMappedLineSpan();
        if (!mapped.HasMappedPath || !Path.IsPathRooted(mapped.Path)) return null;
        return mapped.Path.EndsWith(".razor", StringComparison.OrdinalIgnoreCase) || mapped.Path.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase) ? mapped.Path : null;
    }

    /// <summary>The page or component a piece of generated code came from: what it does is recorded as done by that file.</summary>
    (string File, int Line, string Src)? RazorSite(Location l)
    {
        if (RazorPath(l) is not { } path || RepoPath(path) is not { } file) return null;
        return (file, l.GetMappedLineSpan().StartLinePosition.Line + 1, facts.Entity($"view:{file}", "view", file, file, 1).Id);
    }

    // ---------------------------------------------------------------- solutions and project files

    [GeneratedRegex("""^Project\("\{[^}]+\}"\)\s*=\s*"[^"]*",\s*"([^"]+proj)"\s*,""", RegexOptions.Multiline)]
    private static partial Regex SlnProject();

    void ReadSolutions()
    {
        foreach (var sln in Loader.FindFiles(_root, f => Path.GetExtension(f).ToLowerInvariant() is ".sln" or ".slnx").Order(StringComparer.Ordinal))
        {
            var id = $"dotnet:solution:{Rel(sln)}";
            facts.Entity(id, "solution", Path.GetFileName(sln), Rel(sln), 1);
            AddFile(sln);
            var dir = Path.GetDirectoryName(sln)!;
            var text = File.ReadAllText(sln);
            IEnumerable<(string Path, int Line)> members;
            if (sln.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    members = XDocument.Parse(text, LoadOptions.SetLineInfo).Descendants()
                        .Where(e => e.Name.LocalName == "Project" && e.Attribute("Path") != null)
                        .Select(e => (e.Attribute("Path")!.Value, ((IXmlLineInfo)e).LineNumber)).ToList();
                }
                catch (XmlException e) { facts.Gap("solution file not readable", id, Rel(sln), 1, e.Message); continue; }
            }
            else
            {
                members = SlnProject().Matches(text).Select(m => (m.Groups[1].Value, text.AsSpan(0, m.Index).Count('\n') + 1)).ToList();
            }
            foreach (var (path, line) in members)
            {
                var full = Path.GetFullPath(Path.Combine(dir, path.Replace('\\', Path.DirectorySeparatorChar)));
                if (_projectIds.TryGetValue(full, out var pid)) facts.Edge(id, "contains_project", pid, Rel(sln), line);
            }
        }
    }

    void ReadProjectFile(LoadedProject p)
    {
        var rel = Rel(p.Path);
        var id = _projectIds[p.Path];
        if (p.Mode == "loose")
        {
            // Not a project file: the source files in the repository that no project claims.
            var loose = facts.Entity(id, "project", p.Name);
            loose.Attrs["language"] = p.Language == LanguageNames.VisualBasic ? "Visual Basic" : "C#";
            loose.Attrs["assembly"] = p.Compilation.AssemblyName;
            loose.Attrs["load"] = p.Mode;
            loose.Provenance = "inferred";
            facts.Gap("source files without a project", id, null, null, string.Join("; ", p.Problems));
            return;
        }
        var e = facts.Entity(id, "project", p.Name, rel, 1);
        AddFile(p.Path);
        e.Attrs["language"] = p.Language == LanguageNames.VisualBasic ? "Visual Basic" : "C#";
        e.Attrs["assembly"] = p.Compilation.AssemblyName;
        e.Attrs["load"] = p.Mode;
        if (p.TargetFrameworks.Count > 0) e.Attrs["target_frameworks"] = p.TargetFrameworks.ToList();
        if (p.Mode != "msbuild")
        {
            e.Provenance = "inferred";
            facts.Gap("project not loaded by the build", id, rel, 1, string.Join("; ", p.Problems));
            if (p.Approximate is { Count: > 0 } approx)
            {
                e.Attrs["degraded"] = approx.Values.Distinct().Order(StringComparer.Ordinal).ToList();
                facts.Gap("package read in a version other than the one asked for (degraded)", id, rel, 1, string.Join("; ", approx.Values.Distinct().Order(StringComparer.Ordinal)));
            }
        }

        XDocument doc;
        try { doc = XDocument.Load(p.Path, LoadOptions.SetLineInfo); }
        catch (Exception ex) { facts.Gap("project file not readable", id, rel, 1, ex.Message); return; }
        int Line(XObject o) => ((IXmlLineInfo)o).LineNumber;

        var sdk = doc.Root?.Attribute("Sdk")?.Value ?? doc.Root?.Elements().FirstOrDefault(x => x.Name.LocalName == "Sdk")?.Attribute("Name")?.Value;
        e.Attrs["sdk"] = sdk ?? "none (old-style project)";
        var output = doc.Descendants().FirstOrDefault(x => x.Name.LocalName == "OutputType")?.Value;
        if (output != null) e.Attrs["output_type"] = output;

        foreach (var r in doc.Descendants().Where(x => x.Name.LocalName == "ProjectReference"))
        {
            var include = r.Attribute("Include")?.Value;
            if (string.IsNullOrWhiteSpace(include)) continue;
            // $(SolutionDir)\Presentation\Nop.Web\Nop.Web.csproj: the solution's folder, as the load set it.
            if (_solutionDir != null) include = include.Replace("$(SolutionDir)", _solutionDir, StringComparison.OrdinalIgnoreCase);
            var full = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(p.Path)!, include.Replace('\\', Path.DirectorySeparatorChar)));
            if (_projectIds.TryGetValue(full, out var other)) facts.Edge(id, "references_project", other, rel, Line(r));
            else facts.Gap("referenced project not found", id, rel, Line(r), include);
        }

        var central = CentralVersions(Path.GetDirectoryName(p.Path)!);
        var resolved = ResolvedVersions(Path.GetDirectoryName(p.Path)!);
        foreach (var r in doc.Descendants().Where(x => x.Name.LocalName == "PackageReference"))
        {
            var name = r.Attribute("Include")?.Value ?? r.Attribute("Update")?.Value;
            if (string.IsNullOrWhiteSpace(name)) continue;
            var version = r.Attribute("Version")?.Value ?? r.Elements().FirstOrDefault(x => x.Name.LocalName == "Version")?.Value
                          ?? central.GetValueOrDefault(name);
            // The version the restore actually picked wins: the file may say "$(AspNetVersion)" or a range.
            var declared = version;
            var inProject = r.Attribute("Version")?.Value ?? r.Elements().FirstOrDefault(x => x.Name.LocalName == "Version")?.Value;
            if (resolved.TryGetValue(name, out var picked)) version = picked.Version;
            var edge = Package(id, name, version, rel, Line(r));
            if (declared != null && declared != version) edge.Attrs["declared_as"] = declared;
            // Said apart: what the project asks for, as written and where, and what a restore or a lock file says was picked.
            if (declared != null) { edge.Attrs["declared"] = declared; if (inProject == null) edge.Attrs["declared_in"] = "Directory.Packages.props"; }
            if (picked.Version != null) { edge.Attrs["resolved"] = picked.Version; edge.Attrs["resolved_from"] = picked.From; }
        }
        // Old-style projects keep their packages in a file next to the project.
        var config = Path.Combine(Path.GetDirectoryName(p.Path)!, "packages.config");
        if (File.Exists(config))
        {
            AddFile(config);
            try
            {
                foreach (var r in XDocument.Load(config, LoadOptions.SetLineInfo).Descendants().Where(x => x.Name.LocalName == "package"))
                    if (r.Attribute("id")?.Value is { Length: > 0 } name)
                        Package(id, name, r.Attribute("version")?.Value, Rel(config), Line(r));
            }
            catch (XmlException ex) { facts.Gap("packages.config not readable", id, Rel(config), 1, ex.Message); }
        }
        var assemblies = doc.Descendants().Where(x => x.Name.LocalName == "Reference").Select(x => x.Attribute("Include")?.Value)
            .Where(v => !string.IsNullOrWhiteSpace(v)).Select(v => v!.Split(',')[0].Trim()).Distinct().Order(StringComparer.Ordinal).ToList();
        if (assemblies.Count > 0) e.Attrs["assembly_references"] = assemblies;
    }

    Edge Package(string projectId, string name, string? version, string file, int line)
    {
        var pid = $"nuget:package:{name}";
        facts.Entity(pid, "package", name);
        var edge = facts.Edge(projectId, "references_package", pid, file, line);
        if (version != null) edge.Attrs["version"] = version;
        return edge;
    }

    /// <summary>Package name -> the version that was picked and the file that says so: the project's lock file (packages.lock.json) first, else what a restore left in obj/project.assets.json.</summary>
    Dictionary<string, (string Version, string From)> ResolvedVersions(string projectDir)
    {
        var versions = new Dictionary<string, (string, string)>(StringComparer.OrdinalIgnoreCase);
        var relDir = Path.GetRelativePath(_root, projectDir).Replace('\\', '/');
        string At(string file) => relDir == "." ? file : $"{relDir}/{file}";
        var locked = Path.Combine(projectDir, "packages.lock.json");
        if (File.Exists(locked))
        {
            try
            {
                using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(locked));
                if (doc.RootElement.TryGetProperty("dependencies", out var byFramework))
                    foreach (var framework in byFramework.EnumerateObject())
                        foreach (var lib in framework.Value.EnumerateObject())
                            if (lib.Value.TryGetProperty("resolved", out var v) && v.GetString() is { } picked) versions.TryAdd(lib.Name, (picked, At("packages.lock.json")));
            }
            catch (Exception e) when (e is System.Text.Json.JsonException or IOException or InvalidOperationException) { /* the other file, or what the project file says */ }
        }
        var assets = Path.Combine(projectDir, "obj", "project.assets.json");
        if (!File.Exists(assets)) return versions;
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(assets));
            if (!doc.RootElement.TryGetProperty("libraries", out var libraries)) return versions;
            foreach (var lib in libraries.EnumerateObject())
            {
                if (!lib.Value.TryGetProperty("type", out var type) || type.GetString() != "package") continue;
                var parts = lib.Name.Split('/');
                if (parts.Length == 2) versions.TryAdd(parts[0], (parts[1], At("obj/project.assets.json")));
            }
        }
        catch (Exception e) when (e is System.Text.Json.JsonException or IOException) { /* fall back to what the project file says */ }
        return versions;
    }

    /// <summary>Versions from Directory.Packages.props files above the project (central package management).</summary>
    Dictionary<string, string> CentralVersions(string dir)
    {
        var versions = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var d = dir; d != null && d.Length >= _root.Length; d = Path.GetDirectoryName(d))
        {
            var props = Path.Combine(d, "Directory.Packages.props");
            if (!File.Exists(props)) continue;
            AddFile(props);
            try
            {
                foreach (var v in XDocument.Load(props).Descendants().Where(x => x.Name.LocalName == "PackageVersion"))
                    if (v.Attribute("Include")?.Value is { } n && v.Attribute("Version")?.Value is { } ver)
                        versions.TryAdd(n, ver);
            }
            catch (XmlException) { /* reported by the build, not our fact to state */ }
        }
        return versions;
    }

    // ---------------------------------------------------------------- declarations

    readonly Dictionary<string, List<RouteTables.Template>> _routeTables = new(StringComparer.OrdinalIgnoreCase);
    List<RouteTables.Template> _routeTable = [];
    readonly Dictionary<string, string?> _routePrefixes = new(StringComparer.OrdinalIgnoreCase);
    string? _routePrefix;

    void Declare(LoadedProject p)
    {
        EnterProject(p);
        // The route table of the project itself; a class library of controllers answers to the one application's.
        _routeTable = _routeTables[p.Path] is { Count: > 0 } own ? own
            : _routeTables.Values.Where(t => t.Count > 0).ToList() is [var only] ? only : [];
        _routePrefix = _routePrefixes[p.Path] ?? (_routePrefixes.Values.OfType<string>().Distinct().ToList() is [var one] ? one : null);
        foreach (var tree in p.Compilation.SyntaxTrees)
            if (RepoPath(tree.FilePath) is { } inRepo)
            {
                AddFile(tree.FilePath, inRepo);
                var head = tree.GetText().ToString(new Microsoft.CodeAnalysis.Text.TextSpan(0, Math.Min(tree.Length, 600)));
                if (head.Contains("<auto-generated", StringComparison.OrdinalIgnoreCase) || head.Contains("Generated by the protocol buffer compiler", StringComparison.OrdinalIgnoreCase) ||
                    inRepo.EndsWith(".designer.cs", StringComparison.OrdinalIgnoreCase) || inRepo.EndsWith(".g.cs", StringComparison.OrdinalIgnoreCase) || inRepo.EndsWith(".designer.vb", StringComparison.OrdinalIgnoreCase))
                    lock (facts.Generated) facts.Generated.Add(inRepo);
            }

        var stack = new Stack<INamespaceOrTypeSymbol>([p.Compilation.Assembly.GlobalNamespace]);
        while (stack.Count > 0)
        {
            var s = stack.Pop();
            if (s is INamespaceSymbol ns) { foreach (var m in ns.GetMembers()) stack.Push(m); continue; }
            var type = (INamedTypeSymbol)s;
            if (type.IsImplicitlyDeclared && type.Name != "Program") continue;
            if (!InRepo(type)) continue;
            DeclareSymbol(type);
            foreach (var m in type.GetMembers())
            {
                if (m is INamedTypeSymbol nested) { stack.Push(nested); continue; }
                if (m.IsImplicitlyDeclared || !InRepo(m)) continue;
                if (m is IMethodSymbol { AssociatedSymbol: not null }) continue; // get_X, set_X, add_X: part of the property or event
                DeclareSymbol(m);
            }
            ImplementedInterfaceMembers(type);
            ReadDoors(type);
            ReadShape(type);
        }
    }

    public static string KindOf(ISymbol s) => s switch
    {
        INamedTypeSymbol { IsRecord: true } => "record",
        INamedTypeSymbol t => t.TypeKind switch
        {
            TypeKind.Interface => "interface",
            TypeKind.Struct => "struct",
            TypeKind.Enum => "enum",
            TypeKind.Delegate => "delegate",
            TypeKind.Module => "module",
            _ => "class",
        },
        IMethodSymbol { MethodKind: MethodKind.Constructor or MethodKind.StaticConstructor } => "constructor",
        IMethodSymbol => "method",
        IPropertySymbol => "property",
        IFieldSymbol { ContainingType.TypeKind: TypeKind.Enum } => "enum_member",
        IFieldSymbol => "field",
        IEventSymbol => "event",
        _ => "symbol",
    };

    /// <summary>The declared symbol behind a use: List&lt;int&gt;.Add -> List&lt;T&gt;.Add, an extension call -> its static method.</summary>
    static ISymbol Canon(ISymbol s)
    {
        if (s is IMethodSymbol { ReducedFrom: { } reduced }) s = reduced;
        return s.OriginalDefinition;
    }

    /// <summary>A file of top-level statements compiles to a hidden Main method; it is where most apps wire themselves up.</summary>
    static bool IsTopLevel(ISymbol s) => s is IMethodSymbol { Name: "<Main>$" };

    static string NameOf(ISymbol s) =>
        IsTopLevel(s) ? $"{s.ContainingType.ToDisplayString(NameFormat)}.<Main>$" : s.ToDisplayString(NameFormat);

    public static string IdOf(ISymbol s)
    {
        s = Canon(s);
        var doc = s.GetDocumentationCommentId();
        var body = doc is { Length: > 2 } ? doc[2..] : s.ToDisplayString(NameFormat);
        return $"dotnet:{KindOf(s)}:{s.ContainingAssembly?.Name ?? "?"}/{body}";
    }

    /// <summary>Creates the entity for a symbol declared in the repo (once) and returns its id.</summary>
    string DeclareSymbol(ISymbol symbol)
    {
        var s = Canon(symbol);
        var id = IdOf(s);
        if (facts.Entities.ContainsKey(id)) return id;

        var loc = RepoLocation(s)!;
        var file = RepoPath(loc.SourceTree!.FilePath)!;
        var node = s.DeclaringSyntaxReferences.FirstOrDefault(r => r.SyntaxTree == loc.SourceTree)?.GetSyntax();
        // Visual Basic declares a member by its first line; the block around it is the whole member.
        if (node?.Parent is { } parent && s.Language == LanguageNames.VisualBasic && parent.GetType().Name.EndsWith("BlockSyntax", StringComparison.Ordinal))
            node = parent;
        var span = (node?.GetLocation() ?? loc).GetLineSpan();
        var e = facts.Entity(id, KindOf(s), NameOf(s), file, span.StartLinePosition.Line + 1, span.EndLinePosition.Line + 1);
        var a = e.Attrs;
        a["accessibility"] = s.DeclaredAccessibility.ToString().ToLowerInvariant();
        var mods = Modifiers(s);
        if (mods.Count > 0) a["modifiers"] = mods;
        if (s.IsImplicitlyDeclared) a["implicit"] = true;
        if (Summary(s) is { } summary) a["summary"] = summary;
        var attributes = s.GetAttributes().Where(x => x.AttributeClass != null).ToList();
        if (attributes.Count > 0) a["attributes"] = attributes.Select(AttributeText).ToList();
        foreach (var attr in attributes)
        {
            // An attribute from a package that did not resolve has no target: it stays in the text list above.
            if (Target(attr.AttributeClass!, allowSystem: true) is not { } attrId) continue;
            // Cited where it is written. In generated code (a Razor component's @page or @attribute) that is the
            // line the generated code says it came from; when there is none, the declaration, never a line number
            // of a file that is not the one cited.
            var where = attr.ApplicationSyntaxReference?.GetSyntax().GetLocation();
            var at = where?.GetLineSpan();
            var atFile = RepoPath(at?.Path);
            if (atFile == null && where?.GetMappedLineSpan() is { IsValid: true } mapped && RepoPath(mapped.Path) is { } from) (atFile, at) = (from, mapped);
            var edge = atFile != null ? facts.Edge(id, "annotated_with", attrId, atFile, at!.Value.StartLinePosition.Line + 1)
                                      : facts.Edge(id, "annotated_with", attrId, file, e.LineStart);
            edge.Attrs["text"] = AttributeText(attr);
        }

        if (s is INamedTypeSymbol type)
        {
            a["namespace"] = type.ContainingNamespace is { IsGlobalNamespace: false } n ? n.ToDisplayString() : "";
            var files = type.Locations.Select(l => RepoPath(l.SourceTree?.FilePath)).Where(f => f != null).Distinct().Order(StringComparer.Ordinal).ToList();
            if (files.Count > 1) a["declared_in"] = files;
            if (type.ContainingType != null) facts.Edge(DeclareSymbol(type.ContainingType), "has_member", id, file, e.LineStart);
            else if (_assemblyProject.TryGetValue(type.ContainingAssembly.Name, out var pid))
            {
                a["project"] = facts.Entities[pid].Name;
                facts.Edge(pid, "declares", id, file, e.LineStart);
            }
            if (type.BaseType is { SpecialType: not (SpecialType.System_Object or SpecialType.System_ValueType or SpecialType.System_Enum or SpecialType.System_MulticastDelegate) } b
                && b.TypeKind != TypeKind.Error && Target(b, allowSystem: true) is { } baseId)
            {
                var inherits = facts.Edge(id, "inherits", baseId, file, e.LineStart);
                // Repository<Order>: which Repository it is.
                if (b.TypeArguments.Length > 0)
                {
                    inherits.Attrs["type_arguments"] = b.TypeArguments.Select(t => t.ToDisplayString(Short)).ToList();
                    // The types it closes a generic base with: ProviderFactory<IDownloadClient, DownloadClientDefinition>.
                    inherits.Attrs["type_argument_ids"] = b.TypeArguments.Select(t => t is INamedTypeSymbol named ? IdOf(named.OriginalDefinition) : "").ToList();
                    a["base_type"] = b.ToDisplayString(Short);
                }
            }
            foreach (var i in type.Interfaces.Where(i => i.TypeKind != TypeKind.Error))
                if (Target(i, allowSystem: true) is { } iid)
                {
                    var implements = facts.Edge(id, "implements", iid, file, e.LineStart);
                    if (i.TypeArguments.Length > 0) implements.Attrs["type_arguments"] = i.TypeArguments.Select(t => t.ToDisplayString(Short)).ToList();
                }
            if (type.TypeKind == TypeKind.Delegate && type.DelegateInvokeMethod is { } invoke) a["signature"] = invoke.ToDisplayString(Short);
            return id;
        }

        a["signature"] = IsTopLevel(s) ? "top-level statements" : s.ToDisplayString(Short);
        // What the member's code is, as a fingerprint: two versions can be told apart without keeping the code.
        if (s is not IFieldSymbol { ContainingType.TypeKind: TypeKind.Enum } && CodeHash(s) is { } fingerprint) a["code_hash"] = fingerprint;
        facts.Edge(DeclareSymbol(s.ContainingType), "has_member", id, file, e.LineStart);
        switch (s)
        {
            case IMethodSymbol m:
                if (m.MethodKind == MethodKind.Ordinary || m.MethodKind == MethodKind.ExplicitInterfaceImplementation) a["returns"] = m.ReturnType.ToDisplayString(Short);
                if (m.Parameters.Length > 0)
                    a["parameters"] = m.Parameters.Select(p => $"{p.Type.ToDisplayString(Short)} {p.Name}").ToList();
                if (IsTopLevel(m)) a["top_level_statements"] = true;
                if (m.OverriddenMethod is { } om && Target(om, allowSystem: true) is { } omId) facts.Edge(id, "overrides", omId, file, e.LineStart);
                UsesTypes(id, [m.ReturnType, .. m.Parameters.Select(p => p.Type)], file, e.LineStart);
                if (IsAction(m)) foreach (var p in m.Parameters) AnnotatedRules(p.Type);
                break;
            case IPropertySymbol p:
                a["type"] = p.Type.ToDisplayString(Short);
                if (ContractFields.WireName(p) is { } wire) a["wire_name"] = wire;
                if (p.OverriddenProperty is { } op && Target(op, allowSystem: true) is { } opId) facts.Edge(id, "overrides", opId, file, e.LineStart);
                UsesTypes(id, [p.Type, .. p.Parameters.Select(x => x.Type)], file, e.LineStart);
                break;
            case IFieldSymbol f:
                a["type"] = f.Type.ToDisplayString(Short);
                if (ContractFields.WireName(f) is { } written) a["wire_name"] = written;
                // A constant's value is kept (it is part of what the code says) unless it looks like a secret.
                if (f.HasConstantValue && (f.ConstantValue is string text ? Redact.Constant(f.Name, text) : f.ConstantValue?.ToString()) is { } kept) a["value"] = kept;
                if (f.ContainingType.TypeKind != TypeKind.Enum) UsesTypes(id, [f.Type], file, e.LineStart);
                break;
            case IEventSymbol ev:
                a["type"] = ev.Type.ToDisplayString(Short);
                UsesTypes(id, [ev.Type], file, e.LineStart);
                break;
        }
        return id;
    }

    /// <summary>A fingerprint of a member's code: its words in order, without spacing and comments.</summary>
    static string? CodeHash(ISymbol s)
    {
        var words = new System.Text.StringBuilder();
        foreach (var r in s.DeclaringSyntaxReferences.OrderBy(r => r.SyntaxTree.FilePath, StringComparer.Ordinal).ThenBy(r => r.Span.Start))
        {
            var node = r.GetSyntax();
            if (node.Parent is { } parent && s.Language == LanguageNames.VisualBasic && parent.GetType().Name.EndsWith("BlockSyntax", StringComparison.Ordinal)) node = parent;
            foreach (var t in node.DescendantTokens()) words.Append(t.Text).Append(' ');
        }
        return words.Length == 0 ? null : Facts.Sha(words.ToString())[..12];
    }

    static List<string> Modifiers(ISymbol s)
    {
        var m = new List<string>();
        if (s.IsStatic) m.Add("static");
        if (s.IsAbstract && s is not INamedTypeSymbol { TypeKind: TypeKind.Interface }) m.Add("abstract");
        if (s.IsSealed && s is not INamedTypeSymbol { TypeKind: TypeKind.Struct or TypeKind.Enum or TypeKind.Delegate }) m.Add("sealed");
        if (s.IsVirtual) m.Add("virtual");
        if (s.IsOverride) m.Add("override");
        if (s is IMethodSymbol { IsAsync: true }) m.Add("async");
        if (s is IMethodSymbol { IsExtensionMethod: true }) m.Add("extension");
        if (s is IFieldSymbol { IsConst: true }) m.Add("const");
        if (s is IFieldSymbol { IsReadOnly: true }) m.Add("readonly");
        if (s is INamedTypeSymbol t && t.DeclaringSyntaxReferences.Length > 1) m.Add("partial");
        return m;
    }

    [GeneratedRegex("^<{7}( |$)", RegexOptions.Multiline)]
    private static partial Regex ConflictStart();
    [GeneratedRegex("^>{7}( |$)", RegexOptions.Multiline)]
    private static partial Regex ConflictEnd();

    [GeneratedRegex("<summary>(.*?)</summary>", RegexOptions.Singleline)]
    private static partial Regex SummaryTag();
    [GeneratedRegex("<[^>]+>")]
    private static partial Regex AnyTag();
    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();

    static string? Summary(ISymbol s)
    {
        var xml = s.GetDocumentationCommentXml();
        if (string.IsNullOrEmpty(xml)) return null;
        var m = SummaryTag().Match(xml);
        if (!m.Success) return null;
        var text = Whitespace().Replace(AnyTag().Replace(m.Groups[1].Value, " "), " ").Trim();
        if (text.Length == 0) return null;
        return text.Length > 300 ? text[..300] + "…" : text;
    }

    /// <summary>A public method of an MVC or Web API controller: what it takes in is bound and validated.</summary>
    static bool IsAction(IMethodSymbol m)
    {
        if (m.MethodKind != MethodKind.Ordinary || m.DeclaredAccessibility != Accessibility.Public || m.IsStatic) return false;
        for (var b = m.ContainingType?.BaseType; b != null; b = b.BaseType)
            if (b.Name is "ControllerBase" or "Controller" or "ApiController" && b.ContainingNamespace?.ToDisplayString() is "Microsoft.AspNetCore.Mvc" or "System.Web.Mvc" or "System.Web.Http") return true;
        return false;
    }

    static readonly HashSet<string> NotRules = new(StringComparer.Ordinal)
        { "Display", "DisplayName", "DisplayFormat", "DataType", "Key", "ScaffoldColumn", "Editable", "Timestamp", "ConcurrencyCheck", "UIHint", "MetadataType", "Association", "FilterUIHint", "DisplayColumn" };

    /// <summary>The DataAnnotations rules of a request class ([Required], [MaxLength(200)]), kept on a validates edge to itself.</summary>
    void AnnotatedRules(ITypeSymbol t)
    {
        if (t is not INamedTypeSymbol type || type.TypeKind != TypeKind.Class || !InRepo(type) || type.SpecialType != SpecialType.None) return;
        // The class's own rules are read off its attributes. Rules of a property's class count only where the framework
        // validates nested objects: a rule's conclusion, kept apart and cited at the property that leads to them.
        var rules = new List<string>();
        var nested = new List<string>();
        Location? first = null, firstNested = null;
        string? nestedIn = null;
        void Of(INamedTypeSymbol c, string path, int depth, Location? through = null)
        {
            var members = new List<(string Name, ImmutableArray<AttributeData> Attrs, ITypeSymbol Type, Location? At)>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            for (var b = c; b != null && InRepo(b) && seen.Count < 200; b = b.BaseType)
            {
                // A record's positional parameter: [Required] on it counts for the property.
                foreach (var ctor in b.InstanceConstructors.Where(x => x.Parameters.Length > 0 && b.IsRecord))
                    foreach (var p in ctor.Parameters) if (seen.Add(p.Name)) members.Add((p.Name, p.GetAttributes(), p.Type, p.Locations.FirstOrDefault()));
                foreach (var p in b.GetMembers().OfType<IPropertySymbol>().Where(p => p.DeclaredAccessibility == Accessibility.Public && !p.IsStatic))
                    if (seen.Add(p.Name)) members.Add((p.Name, p.GetAttributes(), p.Type, p.Locations.FirstOrDefault()));
            }
            foreach (var (name, attrs, type, at) in members)
            {
                var words = attrs.Where(a => a.AttributeClass?.ContainingNamespace?.ToDisplayString() == "System.ComponentModel.DataAnnotations")
                    .Select(a => (Name: a.AttributeClass!.Name.EndsWith("Attribute", StringComparison.Ordinal) ? a.AttributeClass.Name[..^9] : a.AttributeClass.Name, a))
                    .Where(x => !NotRules.Contains(x.Name))
                    .Select(x => x.a.ConstructorArguments.Where(c => c.Kind == TypedConstantKind.Primitive && c.Value is not string and not bool).Select(c => c.Value?.ToString()).ToList() is { Count: > 0 } nums
                        ? $"{x.Name}({string.Join(", ", nums)})" : x.Name).Distinct().ToList();
                if (words.Count > 0)
                {
                    var rule = $"{path}{name}: {string.Join(", ", words)}";
                    if (depth == 0) { if (!rules.Contains(rule)) rules.Add(rule); first ??= at; }
                    else { if (!nested.Contains(rule)) nested.Add(rule); firstNested ??= through ?? at; nestedIn ??= c.Name; }
                }
                if (depth < 1 && (type is INamedTypeSymbol { IsGenericType: true, TypeArguments: [var item] } && item is INamedTypeSymbol ? item : type) is INamedTypeSymbol { TypeKind: TypeKind.Class, SpecialType: SpecialType.None } inner && InRepo(inner) && !SymbolEqualityComparer.Default.Equals(inner, c))
                    Of(inner, $"{path}{name}.", depth + 1, at);
            }
        }
        Of(type, "", 0);
        if (rules.Count == 0 && nested.Count == 0) return;
        var id = DeclareSymbol(type);
        var e = facts.Entities[id];
        if (rules.Count > 0)
        {
            var span = first?.GetLineSpan();
            facts.Edge(id, "validates", id, RepoPath(span?.Path) ?? e.File, span?.StartLinePosition.Line + 1 ?? e.LineStart).Attrs["rules"] = string.Join("; ", rules);
        }
        if (nested.Count > 0)
        {
            var span = firstNested?.GetLineSpan();
            var below = facts.Edge(id, "validates", id, RepoPath(span?.Path) ?? e.File, span?.StartLinePosition.Line + 1 ?? e.LineStart, "inferred").Rule("validation.nested-type");
            below.Attrs["rules"] = string.Join("; ", nested);
            below.Attrs["via"] = $"rules of {nestedIn}, the class of a property here: they apply where the framework validates nested objects";
        }
    }

    internal static string AttributeText(AttributeData a)
    {
        var name = a.AttributeClass!.Name;
        if (name.EndsWith("Attribute", StringComparison.Ordinal) && name.Length > 9) name = name[..^9];
        // A generic attribute names what it asks for in its type: [Authorize<ManageUsersRequirement>].
        if (a.AttributeClass.TypeArguments is { Length: > 0 } types) name += $"<{string.Join(", ", types.Select(t => t.Name))}>";
        // Rows of test data are data, not structure: the attribute is named, its values are left in the code.
        if (TestData.Contains(name)) return a.ConstructorArguments.Length + a.NamedArguments.Length == 0 ? name : $"{name}(…)";
        // What the compiler fills in by itself (the file and line of the caller: xunit's [Fact]) is not written in
        // the code, and it names the folder the code was read in: the same commit read elsewhere would differ.
        var ps = a.AttributeConstructor?.Parameters ?? [];
        var args = a.ConstructorArguments.Where((_, i) => i >= ps.Length || !FilledByCompiler(ps[i])).Select(c => Constant(c, null))
            .Concat(a.NamedArguments.Select(n => $"{n.Key} = {Constant(n.Value, n.Key)}")).ToList();
        return args.Count == 0 ? name : $"{name}({string.Join(", ", args)})";
    }

    static bool FilledByCompiler(IParameterSymbol p) => p.IsOptional && p.GetAttributes().Any(x =>
        x.AttributeClass is { Name: "CallerFilePathAttribute" or "CallerLineNumberAttribute" or "CallerMemberNameAttribute" or "CallerArgumentExpressionAttribute" });

    static readonly HashSet<string> TestData = new(StringComparer.Ordinal)
        { "InlineData", "DataRow", "TestCase", "Arguments", "Values", "Row", "AutoData", "InlineAutoData" };

    static string Constant(TypedConstant c, string? name)
    {
        try
        {
            if (c.Kind == TypedConstantKind.Array) return "[" + string.Join(", ", c.Values.Select(v => Constant(v, name))) + "]";
            if (c.Value is string s) return "\"" + Redact.Named(name, s).Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
            return c.ToCSharpString();
        }
        catch (Exception) { return c.Value is string ? "\"…\"" : c.Value?.ToString() ?? "null"; }
    }

    /// <summary>Which member of this type stands behind each interface member it implements.</summary>
    void ImplementedInterfaceMembers(INamedTypeSymbol type)
    {
        if (type.TypeKind == TypeKind.Interface) return;
        foreach (var iface in type.AllInterfaces)
        foreach (var member in iface.GetMembers().Where(m => m is IMethodSymbol { AssociatedSymbol: null } or IPropertySymbol or IEventSymbol))
        {
            var impl = type.FindImplementationForInterfaceMember(member);
            if (impl == null || !SymbolEqualityComparer.Default.Equals(impl.ContainingType, type) || impl.IsImplicitlyDeclared || !InRepo(impl)) continue;
            if (Target(member, allowSystem: true) is not { } memberId) continue;
            var e = facts.Entities[DeclareSymbol(impl)];
            facts.Edge(e.Id, "implements", memberId, e.File, e.LineStart);
        }
    }

    void UsesTypes(string id, IEnumerable<ITypeSymbol> types, string? file, int? line)
    {
        foreach (var t in types.SelectMany(Unwrap).Distinct<ITypeSymbol>(SymbolEqualityComparer.Default))
            if (t is INamedTypeSymbol { IsAnonymousType: false, IsTupleType: false } && InRepo(t)) facts.Edge(id, "uses_type", DeclareSymbol(t), file, line);
    }

    /// <summary>The named types inside a type: Task&lt;List&lt;Order[]&gt;&gt; -> Task, List, Order.</summary>
    static IEnumerable<ITypeSymbol> Unwrap(ITypeSymbol t)
    {
        switch (t)
        {
            case IArrayTypeSymbol a: foreach (var x in Unwrap(a.ElementType)) yield return x; break;
            case IPointerTypeSymbol p: foreach (var x in Unwrap(p.PointedAtType)) yield return x; break;
            case INamedTypeSymbol n:
                yield return n.OriginalDefinition;
                foreach (var arg in n.TypeArguments) foreach (var x in Unwrap(arg)) yield return x;
                break;
        }
    }

    // ---------------------------------------------------------------- targets outside the repo

    static bool IsSystemAssembly(string? name) =>
        name == null || name is "mscorlib" or "netstandard" or "Microsoft.CSharp" or "System" ||
        name.StartsWith("System.", StringComparison.Ordinal) && name != "System.Net.Mail" || name.StartsWith("Microsoft.VisualBasic", StringComparison.Ordinal); // sending mail is not noise

    /// <summary>
    /// The entity id for something a fact points at. A symbol declared in the repo gets its full entity;
    /// one from a package or the framework gets a small "external" entity. Uses of the base class library
    /// (string, List, Task ...) are dropped unless allowSystem: they are noise for calls, but they matter
    /// for "inherits" and "implements".
    /// </summary>
    string? Target(ISymbol symbol, bool allowSystem = false)
    {
        var s = Canon(symbol);
        if (s.Kind == SymbolKind.ErrorType || s is ITypeParameterSymbol) return null;
        // `new { a, b }` and (a, b) have no declaration to point at.
        if ((s as INamedTypeSymbol ?? s.ContainingType) is { } t && (t.IsAnonymousType || t.IsTupleType)) return null;
        if (InRepo(s)) return DeclareSymbol(s);
        var assembly = s.ContainingAssembly?.Name;
        if (!allowSystem && IsSystemAssembly(assembly)) return null;
        var id = IdOf(s);
        if (!facts.Entities.ContainsKey(id))
        {
            var e = facts.Entity(id, "external", NameOf(s));
            e.Attrs["symbol_kind"] = KindOf(s);
            e.Attrs["assembly"] = assembly;
            // Read from a version of the package that is not the one asked for: degraded, and every fact that points here says so.
            if (assembly != null && _approximate.TryGetValue(assembly, out var standIn)) e.Attrs["degraded"] = standIn;
            // Source that is generated during the build (not a file in the repo).
            if (s.Locations.Any(l => l.IsInSource)) e.Attrs["generated"] = true;
        }
        return id;
    }

    // ---------------------------------------------------------------- bodies: calls, creations, reads and writes

    sealed record Use(ISymbol Owner, string Rel, ISymbol Target, Location Location, bool Write, ImmutableArray<ITypeSymbol> TypeArgs, ISymbol? Constructor = null, bool OnlyCandidate = false, ISymbol? To = null)
    {
        /// <summary>What the member is called on: "self" (this, or no receiver), "base", or null for another object.</summary>
        public string? Self { get; init; }
        /// <summary>The class of the object it is called on, as the code types it, when that is not the class that declares the member.</summary>
        public ITypeSymbol? On { get; init; }
        /// <summary>The key the object was asked of the container with: [FromKeyedServices("redis")].</summary>
        public string? Key { get; init; }
    }

    [DiagnosticAnalyzer(LanguageNames.CSharp, LanguageNames.VisualBasic)]
    sealed class Collector : DiagnosticAnalyzer
    {
        static readonly DiagnosticDescriptor Descriptor = new("CTX0001", "ctx", "ctx", "ctx", DiagnosticSeverity.Info, true);
        public override ImmutableArray<DiagnosticDescriptor> SupportedDiagnostics => [Descriptor];
        public readonly ConcurrentBag<Use> Uses = [];
        public readonly ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> Unresolved = [];
        public readonly ConcurrentBag<Seen> Doors = [];
        public readonly ConcurrentBag<Note> Notes = [];
        public readonly ConcurrentBag<(ISymbol Owner, IMethodSymbol Target, Location Block)> NullBranches = [];
        public readonly ConcurrentBag<(IMethodSymbol Method, bool Never)> Returns = [];

        public override void Initialize(AnalysisContext context)
        {
            context.EnableConcurrentExecution();
            // Generated code is visited only for what came out of a .razor or .cshtml file (see On).
            context.ConfigureGeneratedCodeAnalysis(GeneratedCodeAnalysisFlags.Analyze);
            context.RegisterOperationAction(On, OperationKind.Invocation, OperationKind.ObjectCreation,
                OperationKind.PropertyReference, OperationKind.FieldReference, OperationKind.EventReference,
                OperationKind.MethodReference, OperationKind.ParameterReference, OperationKind.TypeOf, OperationKind.Invalid, OperationKind.SimpleAssignment, OperationKind.EventAssignment, OperationKind.CompoundAssignment,
                OperationKind.DynamicInvocation, OperationKind.DynamicMemberReference, OperationKind.DynamicObjectCreation,
                OperationKind.Throw, OperationKind.IsType, OperationKind.IsPattern, OperationKind.CatchClause, OperationKind.DeclarationPattern, OperationKind.TypePattern, OperationKind.Return);
            context.RegisterSyntaxNodeAction(c => NullChecks.Inspect(c, Owner(c.ContainingSymbol), NullBranches, Returns), SyntaxKind.IfStatement, SyntaxKind.MethodDeclaration);
        }

        /// <summary>
        /// A parameter that carries data (a class of the repository with no methods of its own) given whole to a call:
        /// which of its members are read from there on is not seen from this method. Recorded so that "no read of this
        /// member was seen" can be told apart from "the whole object went somewhere else".
        /// </summary>
        void HandedOn(IParameterReferenceOperation given, ISymbol owner, Location loc)
        {
            if (given.Parameter.Type is not INamedTypeSymbol { TypeKind: TypeKind.Class or TypeKind.Struct, SpecialType: SpecialType.None } type) return;
            if (!type.Locations.Any(l => l.IsInSource) || type.GetMembers().OfType<IMethodSymbol>().Any(m => m.MethodKind == MethodKind.Ordinary && !m.IsImplicitlyDeclared)) return;
            IOperation at = given;
            while (at.Parent is IConversionOperation or IParenthesizedOperation or IArrayInitializerOperation or IArrayCreationOperation) at = at.Parent;
            if (at.Parent is not IArgumentOperation { Parent: var call }) return;
            ISymbol? to = call switch { IInvocationOperation i => i.TargetMethod, IObjectCreationOperation o => o.Constructor, _ => null };
            if (to != null) Uses.Add(new Use(owner, "hands_on", type, loc, false, [], To: to));
        }

        void On(OperationAnalysisContext c)
        {
            var op = c.Operation;
            var owner = Owner(c.ContainingSymbol);
            if (owner == null) return;
            var loc = op.Syntax.GetLocation();
            if (c.IsGeneratedCode && RazorPath(loc) == null)
            {
                // A designer file is generated, but it is where a form ties its controls to its methods.
                if (op is IEventAssignmentOperation or ICompoundAssignmentOperation or IInvalidOperation &&
                    (loc.SourceTree?.FilePath ?? "").Contains(".designer.", StringComparison.OrdinalIgnoreCase)) BodyNotes.Inspect(op, owner, Notes, Unresolved, eventsOnly: true);
                // The EF Core model snapshot is generated too, but it says what the database does on a delete.
                else if (op is IInvocationOperation { TargetMethod.Name: "OnDelete" } && owner.ContainingType?.BaseType?.Name == "ModelSnapshot") BodyNotes.Inspect(op, owner, Notes, Unresolved);
                return;
            }
            if (op is IParameterReferenceOperation given) { HandedOn(given, owner, loc); return; }
            if (op is IInvocationOperation or IObjectCreationOperation) BodyDoors.Inspect(op, owner, Doors, Unresolved, Notes);
            BodyNotes.Inspect(op, owner, Notes, Unresolved);
            if (op is IEventAssignmentOperation or ICompoundAssignmentOperation) return;
            switch (op)
            {
                case IInvocationOperation i:
                    if (i.TargetMethod.MethodKind is MethodKind.LocalFunction or MethodKind.AnonymousFunction or MethodKind.DelegateInvoke) return;
                    Uses.Add(new Use(owner, "calls", i.TargetMethod, loc, false, i.TargetMethod.TypeArguments) { Self = SelfOf(i.Instance), On = ReceiverType(i.Instance, i.TargetMethod), Key = KeyOf(i.Instance) });
                    if (Reflected(i.TargetMethod) is { } reflected) Unresolved.Add((loc, reflected, owner));
                    break;
                case IObjectCreationOperation o when o.Type is INamedTypeSymbol created:
                    Uses.Add(new Use(owner, "creates", created, loc, false, created.TypeArguments, o.Constructor is { IsImplicitlyDeclared: false } made ? made : null));
                    break;
                case IMethodReferenceOperation m:
                    if (m.Method.MethodKind is MethodKind.LocalFunction or MethodKind.AnonymousFunction) return;
                    Uses.Add(new Use(owner, "references", m.Method, loc, false, m.Method.TypeArguments) { Self = SelfOf(m.Instance), On = ReceiverType(m.Instance, m.Method), Key = KeyOf(m.Instance) });
                    break;
                case IMemberReferenceOperation r: // property, field, event
                    Uses.Add(new Use(owner, "uses", r.Member, loc, IsWrite(r), []) { Self = r.Member is IPropertySymbol ? SelfOf(r.Instance) : null });
                    break;
                case ITypeOfOperation t:
                    Uses.Add(new Use(owner, "uses_type", t.TypeOperand, loc, false, []));
                    break;
                case IInvalidOperation:
                    // A call the compiler could not bind (a type it needs is in a package that was not restored) that still names
                    // one method of the repository: kept as that rule's conclusion. The line stays listed as unresolved.
                    if (op.Syntax.GetType().Name == "InvocationExpressionSyntax" && op.SemanticModel?.GetSymbolInfo(op.Syntax) is { Symbol: null, CandidateSymbols: [IMethodSymbol { MethodKind: MethodKind.Ordinary } only] }
                        && only.Locations.Any(l => l.IsInSource))
                        Uses.Add(new Use(owner, "calls", only, loc, false, [], OnlyCandidate: true));
                    if (op.Parent is not IInvalidOperation) Unresolved.Add((loc, "code the compiler could not resolve", owner));
                    break;
                case IDynamicInvocationOperation or IDynamicMemberReferenceOperation or IDynamicObjectCreationOperation:
                    Unresolved.Add((loc, "dynamic: the target is only known when the program runs", owner));
                    break;
            }
        }

        /// <summary>this.M(), M() and base.M(): the same object goes on with its work. Anything else is another object.</summary>
        static string? SelfOf(IOperation? instance) => instance is IInstanceReferenceOperation { ReferenceKind: InstanceReferenceKind.ContainingTypeInstance } r
            ? r.Syntax.GetType().Name is "BaseExpressionSyntax" or "MyBaseExpressionSyntax" ? "base" : "self" : null;

        /// <summary>The class the code types the receiver as, when a member inherited from or declared in a base class is called on it.</summary>
        static ITypeSymbol? ReceiverType(IOperation? instance, IMethodSymbol target)
        {
            while (instance is IConversionOperation { IsImplicit: true } or IParenthesizedOperation)
                instance = instance is IConversionOperation c ? c.Operand : ((IParenthesizedOperation)instance).Operand;
            if (instance is null or IInstanceReferenceOperation || instance.Type is not INamedTypeSymbol { TypeKind: TypeKind.Class } on) return null;
            return SymbolEqualityComparer.Default.Equals(on.OriginalDefinition, target.ContainingType?.OriginalDefinition) ? null : on.OriginalDefinition;
        }

        /// <summary>The key a parameter is asked of the container with, when the member is called on that parameter.</summary>
        static string? KeyOf(IOperation? instance)
        {
            while (instance is IConversionOperation { IsImplicit: true } or IParenthesizedOperation)
                instance = instance is IConversionOperation c ? c.Operand : ((IParenthesizedOperation)instance).Operand;
            if (instance is not IParameterReferenceOperation { Parameter: { } p }) return null;
            var keyed = p.GetAttributes().FirstOrDefault(a => a.AttributeClass?.Name == "FromKeyedServicesAttribute");
            return keyed == null ? null : keyed.ConstructorArguments is [{ Value: { } key }] ? key.ToString() : "?";
        }

        /// <summary>A call that makes or runs something named only when the program runs: the reader sees the call and cannot say what it reaches.</summary>
        static string? Reflected(IMethodSymbol m)
        {
            var type = m.ContainingType?.ToDisplayString();
            return (type, m.Name) switch
            {
                ("System.Activator", "CreateInstance" or "CreateInstanceFrom") when !m.IsGenericMethod => "reflection: what is created here is only known when the program runs",
                ("System.Reflection.MethodBase" or "System.Reflection.MethodInfo" or "System.Reflection.ConstructorInfo", "Invoke") => "reflection: what is called here is only known when the program runs",
                ("System.Type", "InvokeMember") => "reflection: what is called here is only known when the program runs",
                ("System.Delegate", "DynamicInvoke") => "reflection: what is called here is only known when the program runs",
                ("Microsoft.Extensions.DependencyInjection.ActivatorUtilities", "CreateInstance" or "GetServiceOrCreateInstance") when !m.IsGenericMethod => "reflection: what is created here is only known when the program runs",
                ("System.IServiceProvider", "GetService") or ("Microsoft.Extensions.DependencyInjection.ServiceProviderServiceExtensions", "GetService" or "GetRequiredService" or "GetServices") when !m.IsGenericMethod
                    => "a service asked of the container by a type value: which class answers is only known when the program runs",
                _ => null,
            };
        }

        static bool IsWrite(IOperation op) => op.Parent switch
        {
            IAssignmentOperation a => a.Target == op,
            IIncrementOrDecrementOperation => true,
            _ => false,
        };

        /// <summary>The member a piece of code belongs to: a lambda's code belongs to the method around it,
        /// a getter's to its property.</summary>
        static ISymbol? Owner(ISymbol? s)
        {
            while (s != null)
            {
                switch (s)
                {
                    case IMethodSymbol { MethodKind: MethodKind.LocalFunction or MethodKind.AnonymousFunction }: s = s.ContainingSymbol; continue;
                    case IMethodSymbol { AssociatedSymbol: IPropertySymbol or IEventSymbol } m: return m.AssociatedSymbol;
                    case IMethodSymbol or IPropertySymbol or IFieldSymbol or IEventSymbol or INamedTypeSymbol: return s;
                    default: s = s.ContainingSymbol; continue;
                }
            }
            return null;
        }
    }

    async Task ReadBodiesAsync(LoadedProject p)
    {
        var pid = _projectIds[p.Path];
        var collector = new Collector();
        var crashes = new ConcurrentBag<string>();
        var options = new CompilationWithAnalyzersOptions(new AnalyzerOptions([]), (ex, _, _) => crashes.Add(ex.Message),
                                                          concurrentAnalysis: true, logAnalyzerExecutionTime: false);
        await p.Compilation.WithAnalyzers([collector], options).GetAnalyzerDiagnosticsAsync();
        foreach (var c in crashes.Distinct().Order(StringComparer.Ordinal))
            facts.Gap("reader error: some code in this project was not read", pid, Rel(p.Path), 1, c);

        var plain = new HashSet<Edge>();
        var unkeyed = new HashSet<Edge>();
        static void AddTo(Edge edge, string key, string value)
        {
            var list = edge.Attrs.TryGetValue(key, out var had) && had is List<string> known ? known : [];
            if (!list.Contains(value)) list.Add(value);
            list.Sort(StringComparer.Ordinal);
            edge.Attrs[key] = list;
        }
        // Sorted, so the same code always produces the same facts in the same order.
        foreach (var u in collector.Uses.OrderBy(u => u.Location.SourceTree?.FilePath, StringComparer.Ordinal).ThenBy(u => u.Location.SourceSpan.Start))
        {
            string? file; int line; string src;
            if (RazorSite(u.Location) is var (rf, rl, rs))
            {
                // Writing the page out is what every line of markup compiles to: it says nothing about the page.
                if (Canon(u.Target).ContainingNamespace?.ToDisplayString() is { } ns && !InRepo(Canon(u.Target))
                    && (ns.StartsWith("Microsoft.AspNetCore.Components.Rendering", StringComparison.Ordinal) || ns.StartsWith("Microsoft.AspNetCore.Components.CompilerServices", StringComparison.Ordinal)
                        || ns.StartsWith("Microsoft.AspNetCore.Razor", StringComparison.Ordinal) || ns == "Microsoft.AspNetCore.Mvc.Razor" || ns == "Microsoft.AspNetCore.Mvc.Razor.Internal"
                        || ns == "System.Web.WebPages" || ns == "System.Web.Mvc.Razor")) continue;
                (file, line, src) = (rf, rl, rs);
            }
            else
            {
                file = RepoPath(u.Location.SourceTree?.FilePath);
                if (file == null || !InRepo(u.Owner)) continue; // generated during the build
                line = u.Location.GetLineSpan().StartLinePosition.Line + 1;
                src = DeclareSymbol(u.Owner);
            }
            if (u.Rel == "hands_on")
            {
                if (!InRepo(Canon(u.Target)) || u.To == null) continue;
                var given = facts.Edge(src, "hands_on", Target(u.Target), file, line);
                // Several calls may take it: each is kept by name, and the ones in this repository also by id, so a reader of the facts can follow them.
                var names = given.Attrs.TryGetValue("to", out var hadTo) && hadTo is List<string> knownTo ? knownTo : [];
                var toName = $"{u.To.ContainingType?.Name}.{(u.To is IMethodSymbol { MethodKind: MethodKind.Constructor } ? "new" : u.To.Name)}";
                if (!names.Contains(toName)) names.Add(toName);
                given.Attrs["to"] = names;
                if (InRepo(Canon(u.To)) && Target(u.To) is { } toId)
                {
                    var ids = given.Attrs.TryGetValue("to_ids", out var hadIds) && hadIds is List<string> knownIds ? knownIds : [];
                    if (!ids.Contains(toId)) ids.Add(toId);
                    given.Attrs["to_ids"] = ids;
                }
                continue;
            }
            // Reads and writes are kept for the repo's own members; calls and creations also for packages.
            var external = u.Rel is "calls" or "creates" or "references";
            var dst = external || InRepo(Canon(u.Target)) ? Target(u.Target) : null;
            if (u.Rel == "uses_type" && dst != null && facts.Entities[dst].Kind == "external") dst = null;
            if (dst != null)
            {
                var edge = u.OnlyCandidate ? facts.Edge(src, u.Rel, dst, file, line, "inferred").Rule("call.only-candidate") : facts.Edge(src, u.Rel, dst, file, line);
                if (u.OnlyCandidate) edge.Attrs["via"] = "the compiler could not bind this call (a type it needs was not loaded); it names this one method";
                if (!_written.TryGetValue(edge, out var places)) _written[edge] = places = [];
                places.Add((u.Location.SourceSpan.Start, u.Location.SourceSpan.End));
                if (u.Write) edge.Attrs["write"] = true;
                // A call made in a catch: what it changes undoes a failed step.
                if (u.Rel == "calls" && BodyNotes.InCatch(u.Location)) edge.Attrs["on_failure"] = true;
                // Started without being waited for (Task.Run, _ =): its work is not the caller's.
                if (u.Rel is "calls" or "references" or "creates" && BodyNotes.Background(u.Location) is { } how
                    && (how != "_ =" || u.Target is IMethodSymbol { ReturnType.Name: "Task" or "ValueTask" })) edge.Attrs["background"] = how;
                // Made only when a condition holds (inside an if, after ?.): what it leads to may not happen.
                if (u.Rel is "calls" or "references" or "creates" && BodyNotes.Conditional(u.Location)) edge.Attrs["cond"] = true;
                // What the code does with a check's result: a CanDelete kept on the reply checks nothing.
                if (u.Rel == "calls" && u.Target is IMethodSymbol { ReturnsVoid: false, ReturnType: var gives } && gives is not INamedTypeSymbol { Name: "Task" or "ValueTask", Arity: 0 }
                    && Words.IsCheckName(u.Target.Name) && BodyNotes.ResultUse(u.Location) is { } use) edge.Attrs["result"] = use;
                // What a controller runs before each action: the conditions each call there is under (Request.Method is "POST" or "PUT").
                if (u.Rel == "calls" && u.Owner is IMethodSymbol { Name: "OnActionExecuting" or "OnActionExecutionAsync", IsOverride: true } && BodyNotes.Conditions(u.Location) is { } cond)
                    edge.Attrs["when"] = Redact.Value(cond) is var shown && shown.Length > 120 ? shown[..120] + "…" : shown;
                if (u.TypeArgs.Length > 0) edge.Attrs["type_arguments"] = u.TypeArgs.Select(t => t.ToDisplayString(Short)).ToList();
                // What the member is called on, for the walk to tell which override runs: the same object (self, base),
                // an object the code types as a derived class (receivers), one asked of the container by a key.
                // Several calls of one member from one place are one fact: a call on some other object beside these is said too.
                if (u.Rel is "calls" or "references" || (u.Rel == "uses" && u.Self != null))
                {
                    var on = u.On != null && InRepo(Canon(u.On)) && InRepo(Canon(u.Target)) ? Target(u.On) : null;
                    if (u.Self == "self") edge.Attrs["self"] = true;
                    else if (u.Self == "base") edge.Attrs["base"] = true;
                    else if (on != null) AddTo(edge, "receivers", on);
                    else if (u.Rel != "uses") plain.Add(edge);
                    if (u.Key != null) AddTo(edge, "service_keys", u.Key);
                    else if (u.Rel != "uses" && u.Self == null) unkeyed.Add(edge);
                }
                // Which of its constructors: what runs when it is created is that one, not all of them.
                if (u.Constructor != null && InRepo(Canon(u.Constructor)) && Target(u.Constructor) is { } ctor)
                {
                    var list = edge.Attrs.TryGetValue("constructors", out var had) && had is List<string> known ? known : [];
                    if (!list.Contains(ctor)) list.Add(ctor);
                    list.Sort(StringComparer.Ordinal);
                    edge.Attrs["constructors"] = list;
                }
            }
            UsesTypes(src, u.TypeArgs, file, line);
        }

        foreach (var e in plain) if (e.Attrs.ContainsKey("self") || e.Attrs.ContainsKey("base") || e.Attrs.ContainsKey("receivers")) e.Attrs["other_receivers"] = true;
        foreach (var e in unkeyed) if (e.Attrs.ContainsKey("service_keys")) e.Attrs["unkeyed_too"] = true;

        // Null checks that may never be true: decided once every project's methods are known (see DropDeadBranches).
        foreach (var (m, never) in collector.Returns)
            if (InRepo(m) && Target(m) is { } mid) (never ? _neverNull : _maybeNull).Add(mid);
        foreach (var (o, t, block) in collector.NullBranches)
            if (RepoPath(block.SourceTree?.FilePath) is { } bf && InRepo(o) && Target(t, allowSystem: true) is { } tid)
            {
                var span = block.GetLineSpan();
                _nullBranches.Add((DeclareSymbol(o), tid, bf, span.StartLinePosition.Line + 1, span.EndLinePosition.Line + 1, block.SourceSpan.Start, block.SourceSpan.End));
            }

        // Ways in and out, registrations, table uses: kept until every project has been read (see Finish).
        EnterProject(p);
        _seen.AddRange(collector.Doors.Select(d => (d, _inTests)));
        _notes.AddRange(collector.Notes.Select(n => (n, _inTests)));
        // An app host whose own library did not resolve: what it adds and ties together is read from its words.
        foreach (var tree in p.Compilation.SyntaxTrees.Where(t => t is CSharpSyntaxTree && RepoPath(t.FilePath) != null).OrderBy(t => t.FilePath, StringComparer.Ordinal))
            if (!collector.Notes.Any(n => n.Kind.StartsWith("app-", StringComparison.Ordinal) && n.Location.SourceTree == tree) &&
                tree.TryGetText(out var words) && words.ToString().Contains("DistributedApplication.CreateBuilder", StringComparison.Ordinal))
                _notes.AddRange(BodyNotes.AppHostWords(tree, p.Compilation.GetSemanticModel(tree)).Select(n => (n, _inTests)));

        // One gap per file for unresolved code (a project without its references can have thousands),
        // one per site for dynamic code.
        foreach (var g in collector.Unresolved.GroupBy(x => (File: RepoPath(x.Location.SourceTree?.FilePath), x.Reason)).Where(g => g.Key.File != null)
                     .OrderBy(g => g.Key.File, StringComparer.Ordinal))
        {
            var lines = g.Select(x => x.Location.GetLineSpan().StartLinePosition.Line + 1).Distinct().Order().ToList();
            if (g.Key.Reason.StartsWith("dynamic", StringComparison.Ordinal) || g.Key.Reason.StartsWith("reflection", StringComparison.Ordinal) || g.Key.Reason.StartsWith("a service asked", StringComparison.Ordinal))
                foreach (var x in g.OrderBy(x => x.Location.SourceSpan.Start))
                    facts.Gap(g.Key.Reason, x.Owner != null && InRepo(x.Owner) ? DeclareSymbol(x.Owner) : null, g.Key.File,
                              x.Location.GetLineSpan().StartLinePosition.Line + 1);
            else
                // Every line kept as well, for `callers` to look at lines that may call a member.
                facts.Gap(g.Key.Reason, pid, g.Key.File, lines[0], $"{lines.Count} lines: {string.Join(", ", lines.Take(20))}{(lines.Count > 20 ? ", …" : "")}").Attrs["lines"] = lines;
        }

        // CS1705 (a package built against a newer version of another assembly) is settled by binding
        // redirects in a real build and does not stop names from resolving, so it is not counted.
        var errors = p.Compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error && !(p.Mode != "msbuild" && d.Id == "CS1705"))
            .GroupBy(d => d.Id).OrderByDescending(g => g.Count()).ThenBy(g => g.Key, StringComparer.Ordinal).ToList();
        if (errors.Count > 0)
        {
            // CTX_TRACE=1 prints the compiler's own words, for working out why a project does not resolve.
            if (Environment.GetEnvironmentVariable("CTX_TRACE") == "1")
                foreach (var d in errors.SelectMany(g => g.Take(4)))
                    Console.Error.WriteLine($"  [{p.Name}] {d.Id} {RepoPath(d.Location.SourceTree?.FilePath)}:{d.Location.GetLineSpan().StartLinePosition.Line + 1} {d.GetMessage()}");
            var total = errors.Sum(g => g.Count());
            facts.Entities[pid].Attrs["compile_errors"] = total;
            facts.Gap("project does not compile cleanly: facts about it may be incomplete", pid,
                      p.Mode == "loose" ? null : Rel(p.Path), p.Mode == "loose" ? null : 1,
                      $"{total} errors: " + string.Join(", ", errors.Take(5).Select(g => $"{g.Key} x{g.Count()}")));
        }
    }
}
