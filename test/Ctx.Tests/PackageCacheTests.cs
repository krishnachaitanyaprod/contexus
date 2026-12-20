using Ctx;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace Ctx.Tests;

// NUGET_PACKAGES is the process's: these run alone.
[CollectionDefinition("NuGet cache", DisableParallelization = true)]
public class NuGetCacheCollection { }

// A clone with no restore output, read without the build: its packages come from the NuGet cache on this machine.
[Collection("NuGet cache")]
public class PackageCacheTests : IDisposable
{
    readonly string _root = Path.Combine(Path.GetTempPath(), "ctx-cache-" + Guid.NewGuid().ToString("N")[..8]);

    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); }

    void Put(string path, string text)
    {
        var full = Path.Combine(_root, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
    }

    // A package in the cache's own layout: <id>/<version>/lib/<framework>/<id>.dll and <id>.nuspec.
    void Package(string id, string version, string framework, string code, string? dependsOn = null, params string[] references)
    {
        var at = Path.Combine(_root, "cache", id.ToLowerInvariant(), version);
        var compilation = CSharpCompilation.Create(id, [CSharpSyntaxTree.ParseText(code)],
            ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator).Concat(references)
                .Select(f => (MetadataReference)MetadataReference.CreateFromFile(f)),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        Directory.CreateDirectory(Path.Combine(at, "lib", framework));
        using (var dll = File.Create(Path.Combine(at, "lib", framework, id + ".dll")))
            Assert.True(compilation.Emit(dll).Success);
        Put(Path.Combine("cache", id.ToLowerInvariant(), version, id.ToLowerInvariant() + ".nuspec"), $"""
            <?xml version="1.0"?>
            <package><metadata><id>{id}</id><version>{version}</version>
              <dependencies>{(dependsOn == null ? "" : $"<group targetFramework=\"net8.0\"><dependency id=\"{dependsOn}\" version=\"[1.0.0, )\" /></group>")}</dependencies>
            </metadata></package>
            """);
    }

    [Fact]
    public async Task A_clone_with_no_restore_output_takes_its_packages_from_the_NuGet_cache_and_says_which_are_not_there()
    {
        // Fake.Store is there in 1.2.0, not the 1.0.0 asked for, and depends on Fake.Base; Not.There is not in the cache.
        Package("Fake.Base", "1.1.0", "netstandard2.0", "namespace Fake.Base { public class Row { } }");
        Package("Fake.Store", "1.2.0", "net8.0", "namespace Fake.Store { public static class Rows { public static void Save(Fake.Base.Row row) { } } }",
            dependsOn: "Fake.Base", Path.Combine(_root, "cache", "fake.base", "1.1.0", "lib", "netstandard2.0", "Fake.Base.dll"));
        Put("App/App.csproj", """
            <Project Sdk="Microsoft.NET.Sdk">
              <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
              <ItemGroup>
                <PackageReference Include="Fake.Store" Version="1.0.0" />
                <PackageReference Include="Not.There" Version="1.0.0" />
              </ItemGroup>
            </Project>
            """);
        Put("App/Use.cs", "namespace App; public class Use { public void Go() => Fake.Store.Rows.Save(new Fake.Base.Row()); }");

        var was = Environment.GetEnvironmentVariable("NUGET_PACKAGES");
        Environment.SetEnvironmentVariable("NUGET_PACKAGES", Path.Combine(_root, "cache"));
        IndexResult? result;
        // The facts are read while the cache is the one of this test.
        try { result = await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true); _ = result?.Facts; }
        finally { Environment.SetEnvironmentVariable("NUGET_PACKAGES", was); }

        var f = Assert.IsType<IndexResult>(result).Facts;
        // The call reaches the package's method, through the package it depends on.
        Assert.Contains(f.Edges.Values, e => e.Rel == "calls" && e.Src.StartsWith("dotnet:method:App/App.Use.Go", StringComparison.Ordinal) && e.Dst.Contains("Fake.Store.Rows.Save(Fake.Base.Row)", StringComparison.Ordinal));
        Assert.DoesNotContain(f.Gaps.Values, g => g.Reason == "code the compiler could not resolve" && g.File == "App/Use.cs");
        var detail = f.Gaps.Values.Where(g => g.Entity == "dotnet:project:App/App.csproj").Select(g => g.Attrs.GetValueOrDefault("detail") as string ?? "").FirstOrDefault(d => d.Contains("NuGet cache", StringComparison.Ordinal)) ?? "";
        Assert.Contains("1 of its 2 packages were read from the NuGet cache on this machine (some in a version near the one asked for), and Not.There is not there", detail);
    }
}
