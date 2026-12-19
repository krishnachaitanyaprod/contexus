using Ctx;

namespace Ctx.Tests;

// Links in the repository that lead outside it are never followed, and a constant keeps its value only when the
// value cannot be a person's.
public class OutsideLinkTests : IDisposable
{
    readonly string _base = Path.Combine(Path.GetTempPath(), "ctx-links-" + Guid.NewGuid().ToString("N")[..8]);
    string Repo => Path.Combine(_base, "repo");
    string Outside => Path.Combine(_base, "outside");

    public OutsideLinkTests()
    {
        Directory.CreateDirectory(Path.Combine(Repo, "api"));
        Directory.CreateDirectory(Outside);
        File.WriteAllText(Path.Combine(Outside, "appsettings.json"), """{ "Admin": { "Email": "far@example.org" } }""");
        File.WriteAllText(Path.Combine(Outside, "Notes.cs"), "class Notes { }");
        File.WriteAllText(Path.Combine(Repo, "api", "appsettings.json"), """{ "Logging": { "Level": "Information" } }""");
        File.WriteAllText(Path.Combine(Repo, "api", "Real.cs"), "class Real { }");
        File.CreateSymbolicLink(Path.Combine(Repo, "api", "Notes.cs"), Path.Combine(Outside, "Notes.cs"));
        File.CreateSymbolicLink(Path.Combine(Repo, "api", "Same.cs"), Path.Combine(Repo, "api", "Real.cs"));
        Directory.CreateSymbolicLink(Path.Combine(Repo, "api", "Shared"), Outside);
        Directory.CreateSymbolicLink(Path.Combine(Repo, "api", "Loop"), Repo);
    }

    public void Dispose() { if (Directory.Exists(_base)) Directory.Delete(_base, recursive: true); }

    [Fact]
    public void Files_are_found_inside_the_repository_only()
    {
        var found = Loader.FindFiles(Repo, _ => true).Select(f => Path.GetRelativePath(Repo, f).Replace('\\', '/')).Order(StringComparer.Ordinal).ToList();
        // The link to a file inside is kept; the link to a file outside, the linked folder and the loop back are not.
        Assert.Equal(["api/Real.cs", "api/Same.cs", "api/appsettings.json"], found);
    }

    [Fact]
    public void A_path_that_leaves_through_a_link_is_told()
    {
        Assert.True(Loader.LeavesThroughLink(Repo, Path.Combine(Repo, "api", "Notes.cs")));
        Assert.True(Loader.LeavesThroughLink(Repo, Path.Combine(Repo, "api", "Shared", "Notes.cs")));
        Assert.False(Loader.LeavesThroughLink(Repo, Path.Combine(Repo, "api", "Real.cs")));
        Assert.False(Loader.LeavesThroughLink(Repo, Path.Combine(Repo, "api", "Same.cs")));
        // Named outside on purpose in a project file: not a link, so not this rule's business.
        Assert.False(Loader.LeavesThroughLink(Repo, Path.Combine(Outside, "Notes.cs")));
    }

    [Fact]
    public void Settings_behind_a_linked_folder_are_not_read()
    {
        var facts = new Facts();
        ConfigFiles.Read(Repo, facts);
        Assert.DoesNotContain(facts.Files.Keys, f => f.Contains("Shared", StringComparison.Ordinal));
        Assert.DoesNotContain(facts.Entities.Values, e => e.Name.Contains("Admin", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("Route", "api/orders", "api/orders")]
    [InlineData("NotFound", "Order not found", "Order not found")]
    [InlineData("Name", "Henrietta Thalzanton", null)]
    [InlineData("PatientMrn", "MRN85103202", null)]
    [InlineData("Fallback", "MRN85103202", null)]
    public void A_constant_keeps_its_value_only_when_it_cannot_be_personal(string name, string value, string? kept) =>
        Assert.Equal(kept, Redact.Constant(name, value));
}
