using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Text;
using Microsoft.CodeAnalysis.VisualBasic;

namespace Ctx;

/// <summary>
/// Reads a project that MSBuild would not load on this machine (an old .NET Framework project on macOS or
/// Linux, an SDK that is not installed, a missing workload). Instead of giving up on its references, it
/// works out from the project file what the build would have compiled and against what:
///   source files     the explicit list of an old-style project, or every file under an SDK-style one
///   packages         the assemblies NuGet picked: from obj/project.assets.json, or from a restore of a
///                    throw-away project with the same packages, kept outside the repository
///   the framework    .NET Framework reference assemblies for net4x projects, else the running .NET
///   settings         conditional symbols, implicit usings, nullable, root namespace, assembly name
/// Conditions in the project file are not evaluated, so this is close to the build, not equal to it.
/// </summary>
public static partial class SourceProject
{
    /// <param name="FromMachine">The packages taken from the package folder this machine shares between projects, as
    /// `package@id/version`, and those asked for that it does not have, as `package@id/-`: another machine, or this
    /// one later, can have others, so they are part of which revision a read is (docs/schema-v2.md).</param>
    public sealed record Result(Compilation Compilation, string Note, IReadOnlyList<string>? FromMachine = null)
    {
        /// <summary>Packages read in a version other than the one asked for: the assembly's name, and what was read in place of what.
        /// What is resolved through them is degraded, and every use of it says so.</summary>
        public IReadOnlyDictionary<string, string>? Approximate { get; init; }
    }

    /// <summary>A package read in a version that is not the one asked for.</summary>
    internal sealed record StandIn(string Id, string Asked, string Read, List<string> Dlls)
    {
        public string Text => Asked.Length > 0 ? $"{Id} {Read}, read in place of the {Asked} asked for" : $"{Id} {Read}, the newest on this machine, with no version asked for";
    }

    public static Result Build(string project, string name, string language, IReadOnlyDictionary<string, Compilation> compiled,
                               bool restore, Action<string> log)
    {
        var dir = Path.GetDirectoryName(project)!;
        var docs = new List<XDocument>();
        var own = Loader.Xml(project);
        if (own != null) docs.Add(own);
        for (var d = dir; d != null; d = Path.GetDirectoryName(d))
            if (Loader.Xml(Path.Combine(d, "Directory.Build.props")) is { } props) docs.Add(props);

        IEnumerable<XElement> All(string element) => docs.SelectMany(x => x.Descendants().Where(e => e.Name.LocalName == element));
        string? Prop(string element) => All(element).Select(e => e.Value.Trim()).FirstOrDefault(v => v.Length > 0 && !v.Contains("$("));
        bool On(string element) => Prop(element) is { } v && (v.Equals("enable", StringComparison.OrdinalIgnoreCase) || v.Equals("true", StringComparison.OrdinalIgnoreCase));

        var sdk = Loader.SdkOf(own);
        var sdkStyle = sdk != null;
        var tfm = Tfm(Loader.TargetFrameworksFromFile(project).FirstOrDefault(), sdkStyle);
        var netfx = NetFx().IsMatch(tfm);
        var web = sdk != null && sdk.Contains(".Web", StringComparison.OrdinalIgnoreCase);
        var worker = sdk != null && sdk.Contains(".Worker", StringComparison.OrdinalIgnoreCase);

        // ---- source files
        var ext = language == LanguageNames.VisualBasic ? ".vb" : ".cs";
        var disk = new Disk();
        var files = new SortedSet<string>(StringComparer.Ordinal);
        if (sdkStyle && !string.Equals(Prop("EnableDefaultCompileItems"), "false", StringComparison.OrdinalIgnoreCase))
            foreach (var f in Loader.FindFiles(dir, f => f.EndsWith(ext, StringComparison.OrdinalIgnoreCase)).Where(f => Loader.OwningProjectDir(f, dir)))
                files.Add(f);
        foreach (var item in own?.Descendants().Where(e => e.Name.LocalName == "Compile") ?? [])
        {
            if (item.Attribute("Include")?.Value is { } include)
                foreach (var f in Expand(disk, dir, include)) if (f.EndsWith(ext, StringComparison.OrdinalIgnoreCase)) files.Add(f);
            if (item.Attribute("Remove")?.Value is { } remove)
                foreach (var f in Expand(disk, dir, remove)) files.Remove(f);
        }

        // ---- references
        var refs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase); // file name -> path; the first one wins
        void Add(string path) { if (!refs.ContainsKey(Path.GetFileName(path)) && IsAssembly(path)) refs[Path.GetFileName(path)] = path; }

        // The build hands a project everything the projects it references have, so collect those too.
        var closure = new List<string>();
        void Visit(string p)
        {
            foreach (var r in Loader.ProjectReferencesFromFile(p))
                if (!closure.Contains(r, StringComparer.OrdinalIgnoreCase) && !string.Equals(r, project, StringComparison.OrdinalIgnoreCase)) { closure.Add(r); Visit(r); }
        }
        Visit(project);
        var packages = Packages(dir, own, docs);
        var aspnetInherited = false;
        foreach (var r in closure)
        {
            var theirs = new List<XDocument>();
            if (Loader.Xml(r) is { } doc) theirs.Add(doc);
            for (var d = Path.GetDirectoryName(r); d != null; d = Path.GetDirectoryName(d))
                if (Loader.Xml(Path.Combine(d, "Directory.Build.props")) is { } props) theirs.Add(props);
            foreach (var (id, version) in Packages(Path.GetDirectoryName(r)!, theirs.FirstOrDefault(), theirs)) packages.TryAdd(id, version);
            if ((Loader.SdkOf(theirs.FirstOrDefault()) ?? "").Contains(".Web", StringComparison.OrdinalIgnoreCase) ||
                theirs.Any(x => x.Descendants().Any(e => e.Name.LocalName == "FrameworkReference" && e.Attribute("Include")?.Value == "Microsoft.AspNetCore.App")))
                aspnetInherited = true;
        }
        var assets = Path.Combine(dir, "obj", "project.assets.json");
        // Two project files can share a folder, and then obj/ belongs to only one of them.
        if (!AssetsBelongTo(assets, project)) assets = Shadow(project, tfm, netfx, packages, restore, log) ?? "";
        var (packageDlls, frameworkDir, aspnetFromPackages, elsewhere) = ReadAssets(assets, tfm);
        // With no restore output, a package named for ASP.NET Core (Serilog.AspNetCore, Microsoft.AspNetCore.Identity) stands in.
        if (!File.Exists(assets)) aspnetFromPackages = packages.Keys.Any(id => id.Contains("AspNetCore", StringComparison.OrdinalIgnoreCase));
        // Nor a restore here: the packages this machine already has, read from the NuGet cache.
        var cached = !File.Exists(assets) && packages.Count > 0 ? FromCache(packages, tfm) : default;
        if (cached.Dlls is { Count: > 0 }) packageDlls = cached.Dlls;
        // A version that is not the one asked for is never used silently: it is named, and what resolves through it is degraded.
        var standIns = (cached.StandIns ?? []).Concat(elsewhere?.Near ?? []).ToList();
        var approximate = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var s in standIns) foreach (var dll in s.Dlls) approximate.TryAdd(Path.GetFileNameWithoutExtension(dll), s.Text);
        var fromMachine = (cached.Picked ?? []).Concat(elsewhere?.Picked ?? []).ToList();

        // The framework first: the first assembly of a name wins, and a package's old copy of a framework assembly
        // (System.Runtime 4.3.0 for netstandard1.5) would hide the real one, as the build's conflict resolution prevents.
        string framework;
        frameworkDir ??= netfx ? InstalledFrameworkDir(tfm) : null;
        if (netfx && frameworkDir == null) frameworkDir = ReadAssets(Shadow(project, tfm, true, [], restore, log) ?? "", tfm).FrameworkDir;
        if (netfx && frameworkDir != null)
        {
            foreach (var dll in Directory.GetFiles(frameworkDir, "*.dll")) Add(dll);
            var facades = Path.Combine(frameworkDir, "Facades");
            if (Directory.Exists(facades)) foreach (var dll in Directory.GetFiles(facades, "*.dll")) Add(dll);
            framework = $".NET Framework reference assemblies ({tfm})";
        }
        else
        {
            foreach (var dll in RuntimeAssemblies()) Add(dll);
            var aspnet = web || aspnetInherited || aspnetFromPackages || All("FrameworkReference").Any(e => e.Attribute("Include")?.Value == "Microsoft.AspNetCore.App") ? AspNetDir() : null;
            if (aspnet != null) foreach (var dll in Directory.GetFiles(aspnet, "*.dll")) Add(dll);
            framework = netfx
                ? $"the running .NET {Environment.Version.Major} in place of .NET Framework, whose reference assemblies were not found, so System.Web and other .NET Framework-only names are unresolved"
                : $"the running .NET {Environment.Version.Major}{(aspnet != null ? " with ASP.NET Core" : "")}";
        }
        var fromFramework = refs.Count;
        foreach (var dll in packageDlls) Add(dll);
        var fromPackages = refs.Count - fromFramework;

        foreach (var hint in own?.Descendants().Where(e => e.Name.LocalName == "HintPath").Select(e => e.Value.Trim()) ?? [])
            if (!hint.Contains("$(") && disk.Find(dir, hint) is { } found) Add(found);

        var references = refs.Values.Select(p => (MetadataReference)MetadataReference.CreateFromFile(p)).ToList();
        var projectRefs = 0;
        foreach (var r in closure)
            if (compiled.TryGetValue(r, out var c)) { references.Add(c.ToMetadataReference()); projectRefs++; }

        var missing = cached.Dlls is { Count: > 0 }
            ? $"; with no restore output, {packages.Count - cached.Missing.Count} of its {packages.Count} packages were read from the NuGet cache on this machine{(cached.Missing.Count > 0 ? $", and {string.Join(", ", cached.Missing.Take(5))}{(cached.Missing.Count > 5 ? $" and {cached.Missing.Count - 5} more" : "")} {(cached.Missing.Count == 1 ? "is" : "are")} not there, so {(cached.Missing.Count == 1 ? "its" : "their")} names are unresolved" : "")}"
            // A restore made on another machine (a container, CI, another user): its folders are not here. Said, with what stood in.
            : elsewhere is { } away
            ? $"; {(away.Folders.Count > 0 ? $"its restore output names package folders that are not on this machine ({string.Join(", ", away.Folders.Take(2))}), so nothing was read from them" : "its restore output names packages that are not in its package folders")}: {away.Same} of {away.Asked} packages were read from the NuGet cache on this machine in the version the restore names{(away.Missing.Count > 0 ? $", and {away.Missing.Count} {(away.Missing.Count == 1 ? "is" : "are")} not there ({string.Join(", ", away.Missing.Take(6))}{(away.Missing.Count > 6 ? $" and {away.Missing.Count - 6} more" : "")}), so {(away.Missing.Count == 1 ? "its" : "their")} names are unresolved{(away.Missing.Any(TestPackage) ? ": that includes the test framework, so test cases here are known by the name of their attribute only" : "")}" : "")}; nothing was downloaded or run"
            : packages.Count > 0 && fromPackages == 0
            ? $"; none of its {packages.Count} packages could be resolved{(restore ? "" : " (no restore output, and none in the NuGet cache on this machine)")}, so their names are unresolved"
            : "";
        if (standIns.Count > 0)
            missing += $"; degraded: {standIns.Count} {(standIns.Count == 1 ? "package was" : "packages were")} not there in the version asked for, and the nearest later version of the same major version was read in its place ({string.Join(", ", standIns.Take(6).Select(s => s.Text))}{(standIns.Count > 6 ? $" and {standIns.Count - 6} more" : "")}), so what is resolved through {(standIns.Count == 1 ? "it" : "them")} may differ from what the build resolves";
        var note = $"read from {files.Count} source files against {framework}, {fromPackages} package assemblies and {projectRefs} project references{missing}; conditions in the project file are not evaluated";

        // ---- settings
        var assemblyName = Prop("AssemblyName") ?? name;
        var symbols = Symbols(tfm, netfx).Concat(All("DefineConstants").SelectMany(e => e.Value.Split(';', ',')).Select(s => s.Trim())
            .Where(s => s.Length > 0 && !s.Contains('$') && !s.Contains('='))).Distinct().ToList();
        var exe = Prop("OutputType") is { } ot ? ot.Contains("exe", StringComparison.OrdinalIgnoreCase) : web || worker;
        var kind = exe ? OutputKind.ConsoleApplication : OutputKind.DynamicallyLinkedLibrary;
        var usings = new List<string>();
        if (sdkStyle && On("ImplicitUsings"))
        {
            usings.AddRange(["System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Net.Http", "System.Threading", "System.Threading.Tasks"]);
            if (web) usings.AddRange(["System.Net.Http.Json", "Microsoft.AspNetCore.Builder", "Microsoft.AspNetCore.Hosting", "Microsoft.AspNetCore.Http", "Microsoft.AspNetCore.Routing"]);
            if (web || worker) usings.AddRange(["Microsoft.Extensions.Configuration", "Microsoft.Extensions.DependencyInjection", "Microsoft.Extensions.Hosting", "Microsoft.Extensions.Logging"]);
        }

        if (language == LanguageNames.VisualBasic)
        {
            var vbOptions = new VisualBasicParseOptions(Microsoft.CodeAnalysis.VisualBasic.LanguageVersion.Latest,
                preprocessorSymbols: symbols.Select(s => new KeyValuePair<string, object>(s, true)));
            var imports = (sdkStyle
                    ? ["Microsoft.VisualBasic", "System", "System.Collections", "System.Collections.Generic", "System.Diagnostics", "System.Linq", "System.Xml.Linq", "System.Threading.Tasks"]
                    : new List<string>())
                .Concat(own?.Descendants().Where(e => e.Name.LocalName == "Import" && e.Attribute("Project") == null)
                    .Select(e => e.Attribute("Include")?.Value ?? "").Where(v => v.Length > 0) ?? [])
                .Distinct().Select(i => GlobalImport.Parse(i));
            var rootNamespace = All("RootNamespace").Select(e => e.Value.Trim()).FirstOrDefault() ?? name;
            if (rootNamespace.Contains("$(") || !Identifier().IsMatch(rootNamespace)) rootNamespace = Identifier().IsMatch(name) ? name : "";
            var vbTrees = files.Select(f => VisualBasicSyntaxTree.ParseText(Read(f), vbOptions, f));
            return new Result(VisualBasicCompilation.Create(assemblyName, vbTrees, references,
                new VisualBasicCompilationOptions(kind, globalImports: imports, rootNamespace: rootNamespace)), note, fromMachine) { Approximate = approximate };
        }

        usings.AddRange(All("Using").Where(e => e.Attribute("Static") == null && e.Attribute("Alias") == null)
            .Select(e => e.Attribute("Include")?.Value ?? "").Where(v => Identifier().IsMatch(v)));
        var options = new CSharpParseOptions(Microsoft.CodeAnalysis.CSharp.LanguageVersion.Preview, preprocessorSymbols: symbols);
        var trees = files.Select(f => CSharpSyntaxTree.ParseText(Read(f), options, f)).ToList();
        // A file of top-level statements is a program, whatever the project file says or leaves to its SDK.
        if (trees.Any(t => t.GetRoot().ChildNodes().Any(n => n is Microsoft.CodeAnalysis.CSharp.Syntax.GlobalStatementSyntax)))
            kind = OutputKind.ConsoleApplication;
        if (usings.Count > 0)
            trees.Add(CSharpSyntaxTree.ParseText(string.Concat(usings.Distinct().Select(u => $"global using {u}; ")), options, ""));
        var compilation = CSharpCompilation.Create(assemblyName, trees, references,
            new CSharpCompilationOptions(kind, allowUnsafe: true,
                nullableContextOptions: On("Nullable") ? NullableContextOptions.Enable : NullableContextOptions.Disable));
        if (sdkStyle)
        {
            var space = All("RootNamespace").Select(e => e.Value.Trim()).FirstOrDefault() ?? name;
            if (space.Contains("$(") || !Identifier().IsMatch(space)) space = Identifier().IsMatch(name) ? name : "";
            compilation = RazorFiles.Add(compilation, Path.GetDirectoryName(Path.GetFullPath(project))!, space, options, web);
        }
        return new Result(compilation, note, fromMachine) { Approximate = approximate };
    }

    /// <summary>The assemblies of the running .NET: its shared framework, not the tool's own (Roslyn, SQLite), which
    /// the process also has loaded.</summary>
    static IEnumerable<string> RuntimeAssemblies()
    {
        var own = Path.GetFullPath(AppContext.BaseDirectory);
        return ((string?)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Where(p => !Path.GetFullPath(p).StartsWith(own, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Source files that belong to no project (scripts, Unity assets, samples): compiled together
    /// against the running .NET so their types and calls to each other are still read.</summary>
    public static Compilation Loose(string name, string language, IEnumerable<string> files)
    {
        var refs = RuntimeAssemblies().Select(p => (MetadataReference)MetadataReference.CreateFromFile(p)).ToList();
        if (language == LanguageNames.VisualBasic)
            return VisualBasicCompilation.Create(name, files.Select(f => VisualBasicSyntaxTree.ParseText(Read(f), path: f)), refs,
                new VisualBasicCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var options = new CSharpParseOptions(Microsoft.CodeAnalysis.CSharp.LanguageVersion.Preview);
        return CSharpCompilation.Create(name, files.Select(f => CSharpSyntaxTree.ParseText(Read(f), options, f)), refs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true));
    }

    // ---------------------------------------------------------------- pieces

    /// <summary>True for a .NET assembly: packages also carry native libraries, which are not references.</summary>
    static bool IsAssembly(string path)
    {
        try
        {
            using var stream = File.OpenRead(path);
            using var pe = new System.Reflection.PortableExecutable.PEReader(stream);
            return pe.HasMetadata && System.Reflection.Metadata.PEReaderExtensions.GetMetadataReader(pe).IsAssembly;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or BadImageFormatException) { return false; }
    }

    static bool AssetsBelongTo(string assets, string project)
    {
        if (!File.Exists(assets)) return false;
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllBytes(assets));
            var path = doc.RootElement.GetProperty("project").GetProperty("restore").GetProperty("projectPath").GetString();
            return path == null || string.Equals(Path.GetFileName(path.Replace('\\', '/')), Path.GetFileName(project), StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception e) when (e is JsonException or IOException or KeyNotFoundException or InvalidOperationException) { return false; }
    }

    [GeneratedRegex(@"^net[1-4]\d{1,2}$")]
    private static partial Regex NetFx();

    [GeneratedRegex(@"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")]
    private static partial Regex Identifier();

    /// <summary>Old-style files are often saved in a Windows code page: decode by the byte-order mark,
    /// then UTF-8, then the fallback the compiler itself uses.</summary>
    static SourceText Read(string path)
    {
        using var stream = File.OpenRead(path);
        return SourceText.From(stream);
    }

    /// <summary>"v4.7.2" -> "net472", "net8.0-windows10.0.19041" -> "net8.0"; a project that names none is
    /// an old-style one on its default (.NET Framework 4) or an SDK-style one on the running .NET.</summary>
    public static string Tfm(string? raw, bool sdkStyle)
    {
        if (string.IsNullOrWhiteSpace(raw) || raw.Contains("$(")) return sdkStyle ? $"net{Environment.Version.Major}.0" : "net48";
        raw = raw.Trim();
        if (raw.StartsWith('v') && raw.Length > 1 && char.IsDigit(raw[1])) return "net" + raw[1..].Replace(".", "");
        var dash = raw.IndexOf('-');
        return (dash > 0 ? raw[..dash] : raw).ToLowerInvariant();
    }

    /// <summary>The symbols the SDK defines for the target framework, so #if NET8_0_OR_GREATER and
    /// #if NETFRAMEWORK pick the branch the build would.</summary>
    static IEnumerable<string> Symbols(string tfm, bool netfx)
    {
        yield return "DEBUG";
        yield return "TRACE";
        if (netfx)
        {
            yield return "NETFRAMEWORK";
            yield return tfm.ToUpperInvariant();
            yield break;
        }
        if (tfm.StartsWith("netstandard", StringComparison.Ordinal))
        {
            yield return "NETSTANDARD";
            yield return tfm.ToUpperInvariant().Replace('.', '_');
            yield break;
        }
        if (tfm.StartsWith("netcoreapp", StringComparison.Ordinal))
        {
            yield return "NETCOREAPP";
            yield return tfm.ToUpperInvariant().Replace('.', '_');
            yield break;
        }
        if (tfm.StartsWith("net", StringComparison.Ordinal) && int.TryParse(tfm[3..].Split('.')[0], out var major) && major >= 5)
        {
            yield return "NETCOREAPP";
            yield return "NET";
            yield return $"NET{major}_0";
            for (var v = 5; v <= major; v++) yield return $"NET{v}_0_OR_GREATER";
        }
    }

    /// <summary>A Compile Include/Remove value -> the files it names. Handles ; lists, * ? and ** wildcards,
    /// Windows separators, and file names whose case differs from the disk (common in old projects).</summary>
    static IEnumerable<string> Expand(Disk disk, string dir, string value)
    {
        foreach (var raw in value.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (raw.Contains("$(") || raw.Contains("@(")) continue;
            var pattern = Uri.UnescapeDataString(raw).Replace('\\', '/');
            if (pattern.IndexOfAny(['*', '?']) < 0)
            {
                if (disk.Find(dir, pattern) is { } f) yield return f;
                continue;
            }
            var parts = pattern.Split('/');
            var fixedParts = parts.TakeWhile(p => p.IndexOfAny(['*', '?']) < 0).ToArray();
            var start = Path.GetFullPath(Path.Combine([dir, .. fixedParts]));
            if (!Directory.Exists(start)) continue;
            var rest = string.Join('/', parts.Skip(fixedParts.Length));
            var regex = new Regex("^" + Regex.Escape(rest).Replace(@"\*\*/", "(.*/)?").Replace(@"\*\*", ".*").Replace(@"\*", "[^/]*").Replace(@"\?", "[^/]") + "$",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            foreach (var f in Loader.FindFiles(start, _ => true))
                if (regex.IsMatch(Path.GetRelativePath(start, f).Replace('\\', '/'))) yield return f;
        }
    }

    /// <summary>
    /// The file a project-relative path points at, spelled the way the disk spells it. Old project files
    /// were written on Windows, where case does not matter: the path may differ in case from the real
    /// name, which fails on Linux and, on Windows and macOS, would record a path git does not know.
    /// </summary>
    sealed class Disk
    {
        readonly Dictionary<string, Dictionary<string, string>> _entries = new(StringComparer.Ordinal);

        Dictionary<string, string> Entries(string dir)
        {
            if (_entries.TryGetValue(dir, out var known)) return known;
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            try { foreach (var e in Directory.EnumerateFileSystemEntries(dir).Order(StringComparer.Ordinal)) map.TryAdd(Path.GetFileName(e), e); }
            catch (Exception e) when (e is UnauthorizedAccessException or IOException) { }
            return _entries[dir] = map;
        }

        public string? Find(string dir, string relative)
        {
            var current = dir;
            foreach (var part in relative.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries))
            {
                if (part == ".") continue;
                if (part == "..") { current = Path.GetDirectoryName(current); if (current == null) return null; continue; }
                var entries = Entries(current);
                // The exact spelling first, for a disk that holds both Order.cs and order.cs.
                var exact = Path.Combine(current, part);
                if (entries.Values.Contains(exact, StringComparer.Ordinal)) current = exact;
                else if (entries.TryGetValue(part, out var match)) current = match;
                else return null;
            }
            return File.Exists(current) ? current : null;
        }
    }

    /// <summary>Package name -> version: PackageReference items (with central versions) and packages.config.</summary>
    static Dictionary<string, string> Packages(string dir, XDocument? project, List<XDocument> docs)
    {
        var packages = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var central = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var all = new List<XDocument>(docs);
        for (var d = dir; d != null; d = Path.GetDirectoryName(d))
            if (Loader.Xml(Path.Combine(d, "Directory.Packages.props")) is { } props)
            {
                all.Add(props);
                foreach (var v in props.Descendants().Where(x => x.Name.LocalName == "PackageVersion"))
                    if (v.Attribute("Include")?.Value is { } n && v.Attribute("Version")?.Value is { } ver) central.TryAdd(n, ver);
            }

        // Versions are often written as a property, <PackageVersion Version="$(AspNetVersion)" />, defined
        // once in a props file: fill those in from the plain values the same files give.
        var properties = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var e in all.SelectMany(x => x.Descendants().Where(g => g.Name.LocalName == "PropertyGroup")).SelectMany(g => g.Elements()))
            if (!e.HasElements && e.Value.Trim() is { Length: > 0 } value) properties.TryAdd(e.Name.LocalName, value);
        string? Fill(string? text)
        {
            for (var pass = 0; text != null && text.Contains("$(") && pass < 5; pass++)
                text = PropertyUse().Replace(text, m => properties.GetValueOrDefault(m.Groups[1].Value, m.Value));
            return text == null || text.Contains("$(") ? null : text.Trim();
        }

        foreach (var r in docs.SelectMany(x => x.Descendants().Where(e => e.Name.LocalName == "PackageReference")))
        {
            var name = Fill(r.Attribute("Include")?.Value);
            var version = Fill(r.Attribute("Version")?.Value ?? r.Elements().FirstOrDefault(x => x.Name.LocalName == "Version")?.Value
                               ?? (name != null ? central.GetValueOrDefault(name) : null));
            if (!string.IsNullOrWhiteSpace(name) && !string.IsNullOrWhiteSpace(version)) packages.TryAdd(name, version);
        }
        foreach (var r in Loader.Xml(Path.Combine(dir, "packages.config"))?.Descendants().Where(x => x.Name.LocalName == "package") ?? [])
            if (r.Attribute("id")?.Value is { Length: > 0 } id && r.Attribute("version")?.Value is { Length: > 0 } version)
                packages.TryAdd(id, version);
        return packages;
    }

    [GeneratedRegex(@"\$\(([A-Za-z_][A-Za-z0-9_.]*)\)")]
    private static partial Regex PropertyUse();

    [GeneratedRegex(@"NU1\d{3}:.*?[Pp]ackage '?([A-Za-z0-9_.\-]+)")]
    private static partial Regex FailedPackage();

    /// <summary>
    /// Restores a throw-away project with the same target framework and packages, in the temp folder, and
    /// returns its project.assets.json: NuGet then tells us which assembly of each package the build would
    /// use, and for .NET Framework targets it brings the reference assemblies along. Nothing is written to
    /// the repository. A package NuGet cannot find or fit is dropped and the rest is tried again.
    /// </summary>
    static string? Shadow(string project, string tfm, bool netfx, Dictionary<string, string> packages, bool restore, Action<string> log)
    {
        if (packages.Count == 0 && !netfx) return null;
        var wanted = new SortedDictionary<string, string>(packages, StringComparer.OrdinalIgnoreCase);
        var config = NuGetConfig(Path.GetDirectoryName(project)!);
        // One folder per distinct request, so the answer is reused by later runs (and by --no-restore).
        var dir = Path.Combine(Path.GetTempPath(), "contexus", "restore",
            Facts.Sha([tfm, config ?? "", .. wanted.Select(p => $"{p.Key}/{p.Value}")]));
        var assets = Path.Combine(dir, "obj", "project.assets.json");
        if (File.Exists(assets)) return assets;
        if (!restore) return null;
        log($"  resolving packages for {Path.GetFileName(project)}");
        // Worked out in a folder of its own and moved into place when complete, so two runs at the same
        // time never see each other's half-written result.
        var work = $"{dir}.{Guid.NewGuid():N}";
        try
        {
            for (var attempt = 0; attempt < 6; attempt++)
            {
                if (Directory.Exists(work)) Directory.Delete(work, true);
                Directory.CreateDirectory(work);
                File.WriteAllText(Path.Combine(work, "refs.csproj"), new XElement("Project", new XAttribute("Sdk", "Microsoft.NET.Sdk"),
                    new XElement("PropertyGroup",
                        new XElement("TargetFramework", tfm),
                        new XElement("ManagePackageVersionsCentrally", "false"),
                        new XElement("NuGetAudit", "false"),
                        new XElement("TreatWarningsAsErrors", "false"),
                        new XElement("EnableWindowsTargeting", "true"),
                        new XElement("NoWarn", "NU1701;NU1603;NU1605;NU1608;NU1902;NU1903;NU1904")),
                    new XElement("ItemGroup", wanted.Select(p => new XElement("PackageReference", new XAttribute("Include", p.Key), new XAttribute("Version", p.Value)))))
                    .ToString());
                string[] arguments = config != null ? ["restore", "refs.csproj", "-v", "q", "--configfile", config] : ["restore", "refs.csproj", "-v", "q"];
                var run = Env.Run(work, TimeSpan.FromMinutes(5), arguments);
                if (run == null) break; // no SDK on this machine
                if (run.Value.Code == 0 && File.Exists(Path.Combine(work, "obj", "project.assets.json")))
                {
                    try { Directory.Move(work, dir); }
                    catch (IOException) { /* another run finished the same request first: use its result */ }
                    break;
                }
                var failed = FailedPackage().Matches(run.Value.Output).Select(m => m.Groups[1].Value.TrimEnd('.')).Where(wanted.ContainsKey).Distinct().ToList();
                if (failed.Count > 0) { foreach (var f in failed) wanted.Remove(f); continue; }
                if (wanted.Count > 0 && netfx) { wanted.Clear(); continue; }               // keep at least the framework
                var running = $"net{Environment.Version.Major}.0";
                if (!netfx && tfm != running) { tfm = running; continue; }                   // an SDK older than the project
                break;
            }
            if (Directory.Exists(work)) Directory.Delete(work, true);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException) { }
        return File.Exists(assets) ? assets : null;
    }

    static string? NuGetConfig(string dir)
    {
        for (var d = dir; d != null; d = Path.GetDirectoryName(d))
        {
            try
            {
                var found = Directory.EnumerateFiles(d).FirstOrDefault(f => Path.GetFileName(f).Equals("nuget.config", StringComparison.OrdinalIgnoreCase));
                if (found != null) return found;
                if (Directory.Exists(Path.Combine(d, ".git"))) return null; // the repository's own settings only
            }
            catch (Exception e) when (e is UnauthorizedAccessException or IOException) { return null; }
        }
        return null;
    }

    /// <summary>From project.assets.json: the compile-time assembly of every package, and the folder of
    /// .NET Framework reference assemblies when the restore brought one.</summary>
    /// <summary>Package compile assemblies, a .NET Framework reference folder if a package brings one, and whether
    /// ASP.NET Core comes in: a package such as Serilog.AspNetCore brings it without the project file naming it.</summary>
    internal sealed record Elsewhere(List<string> Folders, int Asked, int Same, List<StandIn> Near, List<string> Missing, List<string> Picked);

    static bool TestPackage(string id) => id.StartsWith("xunit", StringComparison.OrdinalIgnoreCase) || id.StartsWith("NUnit", StringComparison.OrdinalIgnoreCase) || id.StartsWith("MSTest", StringComparison.OrdinalIgnoreCase);

    static (List<string> Dlls, string? FrameworkDir, bool AspNet, Elsewhere? Elsewhere) ReadAssets(string assets, string tfm)
    {
        var dlls = new List<string>();
        Elsewhere? elsewhere = null;
        string? frameworkDir = null;
        var aspnet = false;
        static bool Names(JsonElement e) => e.ValueKind switch
        {
            JsonValueKind.Array => e.EnumerateArray().Any(x => x.ValueKind == JsonValueKind.String && x.GetString() == "Microsoft.AspNetCore.App"),
            JsonValueKind.Object => e.TryGetProperty("Microsoft.AspNetCore.App", out _),
            _ => false,
        };
        if (!File.Exists(assets)) return (dlls, null, false, null);
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllBytes(assets));
            var root = doc.RootElement;
            var folders = root.TryGetProperty("packageFolders", out var pf) ? pf.EnumerateObject().Select(f => f.Name).ToList() : [];
            if (root.TryGetProperty("project", out var proj) && proj.TryGetProperty("frameworks", out var fws) && fws.ValueKind == JsonValueKind.Object)
                aspnet = fws.EnumerateObject().Any(f => f.Value.TryGetProperty("frameworkReferences", out var fr) && Names(fr));
            if (!root.TryGetProperty("targets", out var targets) || !root.TryGetProperty("libraries", out var libraries)) return (dlls, null, aspnet, null);
            var target = targets.EnumerateObject().FirstOrDefault(t => !t.Name.Contains('/'));
            if (target.Value.ValueKind != JsonValueKind.Object) return (dlls, null, aspnet, null);
            // The folders the restore names may be another machine's (a container, CI, another user). The same package in
            // the same version in this machine's cache is the same files: it is read from there. Nothing is downloaded.
            var cache = Environment.GetEnvironmentVariable("NUGET_PACKAGES") is { Length: > 0 } set ? set
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
            var away = folders.Count > 0 && !folders.Any(Directory.Exists);
            if (away && Directory.Exists(cache)) folders.Add(cache);
            var absent = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            int asked = 0, same = 0;
            foreach (var lib in target.Value.EnumerateObject().OrderBy(l => l.Name, StringComparer.Ordinal))
            {
                if (lib.Value.TryGetProperty("frameworkReferences", out var libFr) && Names(libFr)) aspnet = true;
                if (!libraries.TryGetProperty(lib.Name, out var info) || !info.TryGetProperty("path", out var path)) continue;
                if (info.TryGetProperty("type", out var type) && type.GetString() != "package") continue;
                var home = folders.Select(f => Path.Combine(f, path.GetString()!)).FirstOrDefault(Directory.Exists);
                asked++;
                if (home == null)
                {
                    var slash = lib.Name.IndexOf('/');
                    if (slash > 0 && lib.Value.TryGetProperty("compile", out var needs) && needs.EnumerateObject().Any(f => f.Name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))) absent[lib.Name[..slash]] = lib.Name[(slash + 1)..];
                    else asked--;
                    continue;
                }
                same++;
                if (lib.Name.StartsWith("Microsoft.NETFramework.ReferenceAssemblies.", StringComparison.OrdinalIgnoreCase))
                {
                    var build = Path.Combine(home, "build", ".NETFramework");
                    if (Directory.Exists(build)) frameworkDir = Directory.GetDirectories(build).Order(StringComparer.Ordinal).LastOrDefault();
                    continue;
                }
                if (!lib.Value.TryGetProperty("compile", out var compile)) continue;
                foreach (var file in compile.EnumerateObject())
                    if (file.Name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                        dlls.Add(Path.Combine(home, file.Name.Replace('/', Path.DirectorySeparatorChar)));
            }
            if (away || absent.Count > 0)
            {
                // Not there in that version. The version the restore names is the one wanted: this machine's cache may have it.
                // Failing that, a later version of the same major version stands in, named and marked as degraded; any other does not.
                var near = absent.Count > 0 ? FromCache(absent, tfm, transitive: false) : default;
                if (near.Dlls is { Count: > 0 }) dlls.AddRange(near.Dlls);
                var missing = near.Missing ?? [];
                var stoodIn = near.StandIns ?? [];
                same += absent.Count - missing.Count - stoodIn.Count;
                elsewhere = new Elsewhere(folders.Where(f => f != cache || !away).Where(f => !Directory.Exists(f)).ToList(), asked, same, stoodIn, missing, near.Picked ?? []);
            }
        }
        catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException) { /* read without packages */ }
        return (dlls, frameworkDir, aspnet, elsewhere);
    }

    /// <summary>.NET Framework reference assemblies already on the machine: the targeting pack on Windows,
    /// or the NuGet package of the same content in the package cache.</summary>
    static string? InstalledFrameworkDir(string tfm)
    {
        var digits = tfm[3..];
        var version = "v" + string.Join('.', digits.ToCharArray());
        var candidates = new List<string>();
        foreach (var pf in new[] { Environment.GetEnvironmentVariable("ProgramFiles(x86)"), Environment.GetEnvironmentVariable("ProgramFiles") })
            if (!string.IsNullOrEmpty(pf)) candidates.Add(Path.Combine(pf, "Reference Assemblies", "Microsoft", "Framework", ".NETFramework", version));
        var cache = Environment.GetEnvironmentVariable("NUGET_PACKAGES")
                    ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
        var package = Path.Combine(cache, $"microsoft.netframework.referenceassemblies.{tfm}");
        if (Directory.Exists(package))
            foreach (var v in Directory.GetDirectories(package).OrderDescending(StringComparer.Ordinal))
                candidates.Add(Path.Combine(v, "build", ".NETFramework", version));
        return candidates.FirstOrDefault(c => File.Exists(Path.Combine(c, "mscorlib.dll")));
    }

    /// <summary>
    /// With no restore output: each package, and the packages it depends on, from the NuGet cache on this machine
    /// when it is there. Only files are read: nothing is downloaded and nothing runs (a package's analyzers and
    /// build files are left alone). The version asked for is the one read. When the cache does not have it, the nearest
    /// later version of the same major version stands in, and is returned as a stand-in so that it is never silent.
    /// </summary>
    static (List<string> Dlls, List<string> Missing, List<StandIn> StandIns, List<string> Picked) FromCache(Dictionary<string, string> packages, string tfm, bool transitive = true)
    {
        var root = Environment.GetEnvironmentVariable("NUGET_PACKAGES") is { Length: > 0 } set ? set
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
        var dlls = new List<string>();
        var missing = new List<string>();
        var standIns = new List<StandIn>();
        var picked = new List<string>();
        if (!Directory.Exists(root)) return (dlls, packages.Select(p => p.Value.Length > 0 ? $"{p.Key} {p.Value}" : p.Key).Order(StringComparer.OrdinalIgnoreCase).ToList(), standIns, packages.Keys.Select(k => $"package@{k.ToLowerInvariant()}/-").ToList());
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var queue = new Queue<(string Id, string Version, bool Asked)>(packages.OrderBy(p => p.Key, StringComparer.OrdinalIgnoreCase).Select(p => (p.Key, p.Value, true)));
        while (queue.Count > 0 && seen.Count < 500)
        {
            var (id, version, asked) = queue.Dequeue();
            if (!seen.Add(id)) continue;
            var folder = Path.Combine(root, id.ToLowerInvariant());
            var versions = Directory.Exists(folder) ? Directory.GetDirectories(folder).Select(Path.GetFileName).OfType<string>().Where(v => VersionOf(v) != null).ToList() : [];
            if (versions.Count == 0) { if (asked) missing.Add(version.Length > 0 ? $"{id} {version}" : id); picked.Add($"package@{id.ToLowerInvariant()}/-"); continue; }
            var want = VersionOf(version);
            // Only a version that can stand in: the one asked for, else the nearest later one of the same major version.
            // With no version asked for (set somewhere the reader does not evaluate), the newest there.
            // A range's lowest version is the one a restore takes when it is to be had: [1.0.0, ) is 1.0.0.
            var lowest = Regex.Match(version, @"^[\[\s]*(\d+(\.\d+){1,3}(-[\w.]+)?)").Groups[1].Value;
            var exact = versions.FirstOrDefault(v => string.Equals(v, version, StringComparison.OrdinalIgnoreCase) || (lowest.Length > 0 && string.Equals(v, lowest, StringComparison.OrdinalIgnoreCase)));
            var pick = exact
                ?? (want == null ? versions.MaxBy(v => VersionOf(v)) : versions.Where(v => VersionOf(v)!.CompareTo(want) >= 0 && VersionOf(v)!.Major == want.Major).MinBy(v => VersionOf(v)));
            if (pick == null) { if (asked) missing.Add(version.Length > 0 ? $"{id} {version}" : id); picked.Add($"package@{id.ToLowerInvariant()}/-"); continue; }
            var standIn = exact != null ? null : new StandIn(id, version, pick, []);
            if (standIn != null) standIns.Add(standIn);
            var at = Path.Combine(folder, pick);
            picked.Add($"package@{id.ToLowerInvariant()}/{pick}");
            // The reference assemblies when the package has them, else its libraries, for the nearest framework.
            foreach (var kind in new[] { "ref", "lib" })
            {
                var best = Directory.Exists(Path.Combine(at, kind)) ? Directory.GetDirectories(Path.Combine(at, kind)).Select(d => (Dir: d, Rank: Fits(Path.GetFileName(d), tfm))).Where(x => x.Rank > 0).OrderByDescending(x => x.Rank).Select(x => x.Dir).FirstOrDefault() : null;
                if (best == null) continue;
                dlls.AddRange(Directory.GetFiles(best, "*.dll"));
                standIn?.Dlls.AddRange(Directory.GetFiles(best, "*.dll"));
                break;
            }
            if (!transitive || Loader.Xml(Path.Combine(at, id.ToLowerInvariant() + ".nuspec")) is not { } spec) continue;
            var deps = spec.Descendants().FirstOrDefault(e => e.Name.LocalName == "dependencies");
            if (deps == null) continue;
            var groups = deps.Elements().Where(e => e.Name.LocalName == "group").ToList();
            var chosen = groups.Count == 0 ? deps : groups.Select(g => (G: g, Rank: Fits(ShortTfm(g.Attribute("targetFramework")?.Value ?? ""), tfm))).Where(x => x.Rank > 0).OrderByDescending(x => x.Rank).Select(x => x.G).FirstOrDefault();
            foreach (var d in chosen?.Elements().Where(e => e.Name.LocalName == "dependency") ?? [])
                if (d.Attribute("id")?.Value is { Length: > 0 } dep) queue.Enqueue((dep, d.Attribute("version")?.Value ?? "", false));
        }
        return (dlls, missing, standIns, picked);

        static Version? VersionOf(string text) => Regex.Match(text, @"\d+(\.\d+){0,3}") is { Success: true } m && Version.TryParse(m.Value.Contains('.') ? m.Value : m.Value + ".0", out var v) ? v : null;
        // .NETStandard2.0 is netstandard2.0, .NETCoreApp3.1 netcoreapp3.1, .NETFramework4.7.2 net472.
        static string ShortTfm(string name) => Regex.Replace(name, @"^\.NETStandard", "netstandard", RegexOptions.IgnoreCase) is var s1 && Regex.Replace(s1, @"^\.NETCoreApp", "netcoreapp", RegexOptions.IgnoreCase) is var s2
            && Regex.Match(s2, @"^\.NETFramework(\d)\.(\d)(?:\.(\d))?$", RegexOptions.IgnoreCase) is { Success: true } fx ? $"net{fx.Groups[1].Value}{fx.Groups[2].Value}{fx.Groups[3].Value}" : s2.ToLowerInvariant();
        // How well a package's framework folder fits the project's: higher is nearer, 0 does not fit.
        static int Fits(string folder, string project)
        {
            static (string Family, Version V)? Parse(string t)
            {
                if (t.Contains('-')) return null; // net8.0-windows: a platform of its own
                if (Regex.Match(t, @"^netstandard(\d+\.\d+)$") is { Success: true } ns) return ("standard", Version.Parse(ns.Groups[1].Value));
                if (Regex.Match(t, @"^netcoreapp(\d+\.\d+)$") is { Success: true } nc) return ("core", Version.Parse(nc.Groups[1].Value));
                if (Regex.Match(t, @"^net(\d+\.\d+)$") is { Success: true } n5) return ("core", Version.Parse(n5.Groups[1].Value));
                if (Regex.Match(t, @"^net(\d)(\d)(\d)?$") is { Success: true } fx) return ("fx", new Version(int.Parse(fx.Groups[1].Value), int.Parse(fx.Groups[2].Value), fx.Groups[3].Success ? int.Parse(fx.Groups[3].Value) : 0));
                return null;
            }
            if (Parse(folder.ToLowerInvariant()) is not var (family, v) || Parse(project.ToLowerInvariant().Split('-')[0]) is not var (mine, wanted)) return 0;
            if (family == mine && v <= wanted) return 1000 + v.Major * 10 + v.Minor;
            // .NET Standard fits both; 2.1 not .NET Framework.
            if (family == "standard" && (mine == "core" || v < new Version(2, 1))) return 100 + v.Major * 10 + v.Minor;
            return 0;
        }
    }

    /// <summary>The ASP.NET Core assemblies that ship next to the running .NET.</summary>
    static string? AspNetDir()
    {
        if (Env.DotnetRoot == null) return null;
        var shared = Path.Combine(Env.DotnetRoot, "shared", "Microsoft.AspNetCore.App");
        if (!Directory.Exists(shared)) return null;
        var versions = Directory.GetDirectories(shared);
        var major = $"{Environment.Version.Major}.";
        return versions.Where(v => Path.GetFileName(v).StartsWith(major, StringComparison.Ordinal)).Order(StringComparer.Ordinal).LastOrDefault()
               ?? versions.Order(StringComparer.Ordinal).LastOrDefault();
    }
}
