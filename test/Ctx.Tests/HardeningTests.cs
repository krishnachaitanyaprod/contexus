using Ctx;

namespace Ctx.Tests;

// From the preview.6 hardening phase (2026-12-25): a clone read before `dotnet restore` could not resolve its
// packages, and the restore made afterwards was not seen as a change, so the thin read was kept as up to date.
public class HardeningTests : IDisposable
{
    readonly string _root = Path.Combine(Path.GetTempPath(), "ctx-hard-" + Guid.NewGuid().ToString("N")[..8]);

    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); }

    void Put(string path, string text)
    {
        var full = Path.Combine(_root, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
    }

    [Fact]
    public void The_restore_output_of_each_project_is_watched_and_one_not_there_is_kept_as_absent()
    {
        Put("src/Api/Api.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"></Project>");
        Put("Tool.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"></Project>");
        Put("src/Api/A.cs", "class A { }");
        var read = new Dictionary<string, string>();

        var before = Fresh.Watched(_root, read);
        Assert.Equal("absent", before["src/Api/obj/project.assets.json"]);
        Assert.Equal("absent", before["obj/project.assets.json"]);

        Put("src/Api/obj/project.assets.json", "{\"version\":3}");
        var after = Fresh.Watched(_root, read);
        Assert.NotEqual("absent", after["src/Api/obj/project.assets.json"]);
        Assert.Equal("absent", after["obj/project.assets.json"]);

        Put("src/Api/obj/project.assets.json", "{\"version\":3,\"libraries\":{}}");
        Assert.NotEqual(after["src/Api/obj/project.assets.json"], Fresh.Watched(_root, read)["src/Api/obj/project.assets.json"]);
        // Nothing else under obj is watched.
        Put("src/Api/obj/Debug/x.cs", "class X { }");
        Assert.DoesNotContain(Fresh.Watched(_root, read).Keys, k => k.Contains("obj/Debug"));
        Assert.Contains("\"restore\":true", Fresh.Covers);
    }
}
