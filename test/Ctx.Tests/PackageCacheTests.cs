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
        Assert.Contains("1 of its 2 packages were read from the NuGet cache on this machine, and Not.There 1.0.0 is not there", detail);
        // Neither version is the one asked for: said as degraded, on the project and on the fact resolved through the package.
        Assert.Contains("degraded: 2 packages were not there in the version asked for", detail);
        Assert.Contains("Fake.Store 1.2.0, read in place of the 1.0.0 asked for", detail);
        Assert.Contains("Fake.Base 1.1.0, read in place of the [1.0.0, ) asked for", detail);
        Assert.Contains(f.Gaps.Values, g => g.Reason == "package read in a version other than the one asked for (degraded)" && g.Entity == "dotnet:project:App/App.csproj");
        var call = f.Edges.Values.First(e => e.Rel == "calls" && e.Dst.Contains("Fake.Store.Rows.Save", StringComparison.Ordinal));
        Assert.Equal("Fake.Store 1.2.0, read in place of the 1.0.0 asked for", call.Attrs.GetValueOrDefault("degraded"));
    }

    [Fact]
    public async Task The_version_asked_for_is_the_one_read_when_it_is_there_and_nothing_is_degraded()
    {
        // Both versions are in the cache: the one asked for is read, not the later one.
        Package("Fake.Base", "1.0.0", "netstandard2.0", "namespace Fake.Base { public class Row { } }");
        var row = Path.Combine(_root, "cache", "fake.base", "1.0.0", "lib", "netstandard2.0", "Fake.Base.dll");
        Package("Fake.Store", "1.0.0", "net8.0", "namespace Fake.Store { public static class Rows { public static void Save(Fake.Base.Row row) { } } }", dependsOn: "Fake.Base", row);
        Package("Fake.Store", "1.2.0", "net8.0", "namespace Fake.Store { public static class Rows { public static void Keep(Fake.Base.Row row) { } } }", dependsOn: "Fake.Base", row);
        Put("App/App.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Fake.Store" Version="1.0.0" /></ItemGroup></Project>""");
        Put("App/Use.cs", "namespace App; public class Use { public void Go() => Fake.Store.Rows.Save(new Fake.Base.Row()); }");

        var was = Environment.GetEnvironmentVariable("NUGET_PACKAGES");
        Environment.SetEnvironmentVariable("NUGET_PACKAGES", Path.Combine(_root, "cache"));
        IndexResult? result;
        try { result = await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true); _ = result?.Facts; }
        finally { Environment.SetEnvironmentVariable("NUGET_PACKAGES", was); }

        var f = Assert.IsType<IndexResult>(result).Facts;
        var call = f.Edges.Values.First(e => e.Rel == "calls" && e.Dst.Contains("Fake.Store.Rows.Save", StringComparison.Ordinal));
        Assert.False(call.Attrs.ContainsKey("degraded"));
        Assert.DoesNotContain(f.Gaps.Values, g => g.Reason.Contains("degraded", StringComparison.Ordinal) || (g.Attrs.GetValueOrDefault("detail") as string ?? "").Contains("degraded", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_restore_made_elsewhere_takes_the_version_it_names_from_this_machine_and_a_stand_in_is_degraded_and_another_major_version_is_missing()
    {
        Package("Fake.Exact", "2.0.0", "net8.0", "namespace Fake.Exact { public static class A { public static void Go() { } } }");
        Package("Fake.Exact", "2.5.0", "net8.0", "namespace Fake.Exact { public static class A { public static void Other() { } } }");
        Package("Fake.Later", "3.1.0", "net8.0", "namespace Fake.Later { public static class B { public static void Go() { } } }");
        Package("Fake.Major", "5.0.0", "net8.0", "namespace Fake.Major { public static class C { public static void Go() { } } }");
        Put("App/App.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Fake.Exact" Version="2.0.0" /><PackageReference Include="Fake.Later" Version="3.0.0" /><PackageReference Include="Fake.Major" Version="4.0.0" /></ItemGroup></Project>""");
        Put("App/Use.cs", "namespace App; public class Use { public void Go() { Fake.Exact.A.Go(); Fake.Later.B.Go(); } }");
        string Lib(string id, string v) => $$"""
            "{{id}}/{{v}}": { "type": "package", "compile": { "lib/net8.0/{{id}}.dll": {} } }
            """;
        string Path_(string id, string v) => $$"""
            "{{id}}/{{v}}": { "type": "package", "path": "{{id.ToLowerInvariant()}}/{{v}}" }
            """;
        Put("App/obj/project.assets.json", $$"""
            {
              "version": 3,
              "targets": { "net8.0": { {{Lib("Fake.Exact", "2.0.0")}}, {{Lib("Fake.Later", "3.0.0")}}, {{Lib("Fake.Major", "4.0.0")}} } },
              "libraries": { {{Path_("Fake.Exact", "2.0.0")}}, {{Path_("Fake.Later", "3.0.0")}}, {{Path_("Fake.Major", "4.0.0")}} },
              "packageFolders": { "/nuget-of-another-machine/": {} },
              "project": { "restore": { "projectPath": "{{Path.Combine(_root, "App/App.csproj").Replace("\\", "\\\\")}}", "frameworks": { "net8.0": { "projectReferences": {} } } }, "frameworks": { "net8.0": {} } }
            }
            """);

        var was = Environment.GetEnvironmentVariable("NUGET_PACKAGES");
        Environment.SetEnvironmentVariable("NUGET_PACKAGES", Path.Combine(_root, "cache"));
        IndexResult? result;
        try { result = await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true); _ = result?.Facts; }
        finally { Environment.SetEnvironmentVariable("NUGET_PACKAGES", was); }

        var f = Assert.IsType<IndexResult>(result).Facts;
        var detail = string.Join("\n", f.Gaps.Values.Where(g => g.Entity == "dotnet:project:App/App.csproj").Select(g => g.Attrs.GetValueOrDefault("detail") as string ?? ""));
        Assert.Contains("1 of 3 packages were read from the NuGet cache on this machine in the version the restore names", detail);
        Assert.Contains("1 is not there (Fake.Major 4.0.0)", detail);
        Assert.Contains("degraded: 1 package was not there in the version asked for", detail);
        Assert.Contains("Fake.Later 3.1.0, read in place of the 3.0.0 asked for", detail);
        var exact = f.Edges.Values.First(e => e.Rel == "calls" && e.Dst.Contains("Fake.Exact.A.Go", StringComparison.Ordinal));
        Assert.False(exact.Attrs.ContainsKey("degraded"));
        var later = f.Edges.Values.First(e => e.Rel == "calls" && e.Dst.Contains("Fake.Later.B.Go", StringComparison.Ordinal));
        Assert.Equal("Fake.Later 3.1.0, read in place of the 3.0.0 asked for", later.Attrs.GetValueOrDefault("degraded"));
        // The reply says it where the fact is given.
        using StringWriter output = new(), error = new();
        Assert.Equal(0, Query.Run("brief", ["Use.Go", "--in", _root], output, error, null));
        var brief = output.ToString();
        Assert.Contains("degraded: resolved through Fake.Later 3.1.0, read in place of the 3.0.0 asked for", brief);
    }
}
