using System.Collections.Immutable;
using System.Reflection;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Diagnostics;
using Microsoft.CodeAnalysis.Text;

namespace Ctx;

/// <summary>
/// A project the build could not load has no compiled form of its .razor and .cshtml files, so the C# inside
/// them would go unread. This runs the Razor compiler that ships with the installed .NET SDK over those
/// files, in memory, and adds what it produces to the compilation. Nothing is written and nothing is run
/// from the repository. If the SDK has no Razor compiler, or it fails, the compilation is returned as it was.
/// </summary>
public static class RazorFiles
{
    public static CSharpCompilation Add(CSharpCompilation compilation, string projectDir, string rootNamespace, CSharpParseOptions options, bool web)
    {
        try
        {
            var files = Files(projectDir);
            if (files.Count == 0 || Generators() is not { Length: > 0 } generators) return compilation;

            var texts = files.Select(f => (AdditionalText)new FileText(f)).ToImmutableArray();
            var global = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["build_property.RazorLangVersion"] = "Latest",
                ["build_property.RazorConfiguration"] = web ? "MVC-3.0" : "Default",
                ["build_property.RootNamespace"] = rootNamespace,
                ["build_property.MSBuildProjectDirectory"] = projectDir,
                ["build_property.SuppressRazorSourceGenerator"] = "false",
                ["build_property.GenerateRazorMetadataSourceChecksumAttributes"] = "false",
            };
            var provider = new Options(global, projectDir);
            GeneratorDriver driver = CSharpGeneratorDriver.Create(generators, texts, options, provider);
            driver.RunGeneratorsAndUpdateCompilation(compilation, out var updated, out _);
            return updated as CSharpCompilation ?? compilation;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return compilation;
        }
    }

    /// <summary>The project's own .razor and .cshtml files.</summary>
    public static List<string> Files(string projectDir) =>
        Directory.EnumerateFiles(projectDir, "*", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true })
            .Where(f => f.EndsWith(".razor", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase))
            .Where(f => !Loader.IsIgnoredPath(Path.GetRelativePath(projectDir, f).Replace('\\', '/')) && !InAnotherProject(projectDir, f))
            .Order(StringComparer.Ordinal).ToList();

    /// <summary>Whether the compilation holds what the Razor compiler makes of such files.</summary>
    public static bool Compiled(Compilation compilation) =>
        compilation.SyntaxTrees.Any(t => t.FilePath.EndsWith("_razor.g.cs", StringComparison.OrdinalIgnoreCase) || t.FilePath.EndsWith("_cshtml.g.cs", StringComparison.OrdinalIgnoreCase));

    static bool InAnotherProject(string projectDir, string file)
    {
        for (var dir = Path.GetDirectoryName(file); dir != null && dir.Length > projectDir.Length; dir = Path.GetDirectoryName(dir))
            if (Directory.EnumerateFiles(dir, "*.*proj").Any()) return true;
        return false;
    }

    static IEnumerable<ISourceGenerator>? _generators;
    static bool _looked;

    static ISourceGenerator[]? Generators()
    {
        if (!_looked)
        {
            _looked = true;
            if (Env.DotnetRoot is { } root && Directory.Exists(Path.Combine(root, "sdk")))
            {
                var dll = Directory.EnumerateDirectories(Path.Combine(root, "sdk"))
                    .Select(d => Path.Combine(d, "Sdks", "Microsoft.NET.Sdk.Razor", "source-generators", "Microsoft.CodeAnalysis.Razor.Compiler.dll"))
                    .Where(File.Exists).OrderByDescending(d => d, StringComparer.Ordinal).FirstOrDefault();
                if (dll != null) _generators = new AnalyzerFileReference(dll, new FromFolder()).GetGenerators(LanguageNames.CSharp);
            }
        }
        return _generators?.ToArray();
    }

    sealed class FromFolder : IAnalyzerAssemblyLoader
    {
        public void AddDependencyLocation(string fullPath) { }
        public Assembly LoadFromPath(string fullPath) => Assembly.LoadFrom(fullPath);
    }

    sealed class FileText(string path) : AdditionalText
    {
        public override string Path => path;
        public override SourceText? GetText(CancellationToken cancellationToken = default) => SourceText.From(File.ReadAllText(path), Encoding.UTF8);
    }

    sealed class Options(Dictionary<string, string> global, string projectDir) : AnalyzerConfigOptionsProvider
    {
        public override AnalyzerConfigOptions GlobalOptions { get; } = new Values(global);
        public override AnalyzerConfigOptions GetOptions(SyntaxTree tree) => new Values([]);
        public override AnalyzerConfigOptions GetOptions(AdditionalText textFile) => new Values(new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            // Where the file sits in the project: the Razor compiler names the class and its namespace from it.
            ["build_metadata.AdditionalFiles.TargetPath"] = Convert.ToBase64String(Encoding.UTF8.GetBytes(System.IO.Path.GetRelativePath(projectDir, textFile.Path))),
            ["build_metadata.AdditionalFiles.CssScope"] = "",
        });
    }

    sealed class Values(Dictionary<string, string> values) : AnalyzerConfigOptions
    {
        public override bool TryGetValue(string key, out string value) => values.TryGetValue(key, out value!);
    }
}
