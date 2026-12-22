namespace Ctx.Tests;

// What a test has to do with code, worked out by the core from what the reader wrote: direct, indirect or by name
// only. Read from the text of the code, and never given as coverage.
public sealed partial class LinkTests
{
    [Fact]
    public async Task Says_which_tests_touch_code_directly_indirectly_or_by_name_only()
    {
        var dir = Path.Combine(_root, "tested");
        var api = Path.Combine(dir, "services", "Api");
        Write(api, "Api.csproj", WebProject);
        Write(api, "Program.cs", """
            using Api;
            var builder = WebApplication.CreateBuilder(args);
            var app = builder.Build();
            app.MapPost("/orders", (OrderService orders, OrderRequest r) => orders.Place(r));
            app.MapDelete("/orders/{id}", (OrderService orders, int id) => orders.Cancel(id));
            app.Run();
            public partial class Program { }
            """);
        Write(api, "OrderService.cs", """
            namespace Api;
            public record OrderRequest(string Sku, int Quantity);
            public class Pricing { public decimal Total(string sku, int quantity) => quantity * 2m; public decimal Discount(decimal total) => total > 100 ? 10 : 0; }
            public class OrderService(Pricing pricing)
            {
                public decimal Place(OrderRequest r) => pricing.Total(r.Sku, r.Quantity);
                public bool Cancel(int id) => id > 0;
            }
            """);
        var tests = Path.Combine(dir, "tests", "Api.Tests");
        Write(tests, "Api.Tests.csproj", $"""<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>{SampleRepo.Tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><PackageReference Include="xunit" Version="2.9.0" /><ProjectReference Include="../../services/Api/Api.csproj" /></ItemGroup></Project>""");
        Write(tests, "Xunit.cs", """
            namespace Xunit
            {
                public class FactAttribute : Attribute { public string? Skip { get; set; } }
                public class TheoryAttribute : FactAttribute { }
                public static class Assert { public static void Equal<T>(T expected, T actual) { } }
            }
            """);
        Write(tests, "OrderServiceTests.cs", """
            using Api;
            using Xunit;
            namespace Api.Tests;
            public class OrderServiceTests
            {
                [Fact]
                public void Place_gives_the_total() { var s = new OrderService(new Pricing()); Assert.Equal(4m, s.Place(new OrderRequest("a", 2))); }
                [Theory]
                public void Place_again() { var s = Make(); s.Place(new OrderRequest("a", 1)); }
                private static OrderService Make() => new(new Pricing());
            }
            public class PricingTests
            {
                [Fact(Skip = "not written yet")]
                public void Discount_over_a_hundred() { }
            }
            public class OrdersApiTests(HttpClient client)
            {
                [Fact]
                public async Task Delete_answers_ok() { var r = await client.DeleteAsync("/orders/3"); r.EnsureSuccessStatusCode(); }
            }
            """);
        Write(tests, "packages.lock.json", $$"""{ "version": 1, "dependencies": { "{{SampleRepo.Tfm}}": { "xunit": { "type": "Direct", "requested": "[2.9.0, )", "resolved": "2.9.2" } } } }""");
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));

        string Ask(params string[] a)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Query.Run(a[0], [.. a.Skip(1), "--in", dir], output, error, null);
            return BriefText.Flat(output.ToString() + error.ToString());
        }

        // Direct: the test's own code calls it. The fact is the core's, from the reader's call, with the test's line.
        var place = Ask("brief", "OrderService.Place");
        Assert.Matches(@"OrderServiceTests\.Place_gives_the_total tests OrderService\.Place \(by a call; framework xunit\) tests/Api\.Tests/OrderServiceTests\.cs:7 \[direct; observed; test\]", place);
        Assert.Matches(@"OrderServiceTests\.Place_again tests OrderService\.Place \(by a call; framework xunit\) tests/Api\.Tests/OrderServiceTests\.cs:9 \[direct; observed; test\]", place);
        Assert.Contains("Nothing was run: a related test is one to look at or run, not one that is known to fail when this code changes, and this is not coverage", place);

        // Indirect: the tests of Place reach Total one call on; the test named after Pricing has no call of it at all.
        var total = Ask("brief", "Pricing.Total");
        Assert.Matches(@"Place_gives_the_total tests OrderService\.Place \(by a call; framework xunit; which reaches Pricing\.Total\) \S+:7 \[1 call in; indirect; observed; test\]", total);
        Assert.Matches(@"PricingTests tests Api\.Pricing \(cases 1; which holds Pricing\.Total\) \S+:12 \[by name only; test; inferred by test\.type-name: the type is named after it; no call of it was found in its test cases\]", total);
        Assert.DoesNotMatch(@"\[direct; \w+; test\]", total);

        // A request written with its values is the one route whose shape it fits: said as inferred, and it reaches
        // Cancel through the lambda that answers that route, not through the other lambda of the same method.
        var cancel = Ask("brief", "OrderService.Cancel");
        Assert.Matches(@"OrdersApiTests\.Delete_answers_ok tests DELETE /orders/\{\} \(DELETE /orders/3; by a request it sends; framework xunit; which reaches OrderService\.Cancel\) \S+:20 \[2 calls in; indirect; inferred; test; inferred by route\.shape", cancel);
        Assert.Contains("Program.<Main>$ serves_http DELETE /orders/{}", cancel);
        Assert.DoesNotContain("POST /orders", cancel);
        Assert.DoesNotContain("Place_gives_the_total", cancel);

        // Nothing but a name: said so, and a member no test touches says that none was found.
        var discount = Ask("brief", "Pricing.Discount");
        Assert.Contains("[by name only; test; inferred by test.type-name", discount);
        Assert.DoesNotMatch(@"\[(direct|[^\]]*indirect)", discount);

        // A package's version, each for what it is: what the project asks for, what the lock file says was picked, and
        // nothing about what is deployed, which no file of the repository records.
        Assert.Contains("Api.Tests references_package xunit (declared 2.9.0; resolved 2.9.2 (tests/Api.Tests/packages.lock.json); deployed: not recorded)", Ask("brief", "Api.Tests", "--kind", "project"));

        // The stored facts carry who worked them out, and a skipped test says it is skipped.
        using var db = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={Path.Combine(dir, ".ctx", "store.db")};Mode=ReadOnly;Pooling=False");
        db.Open();
        using var q = db.CreateCommand();
        q.CommandText = "SELECT count(*), sum(origin = 'derived' AND engine = 'core'), sum(attrs LIKE '%\"relationship\":\"inferred\"%' AND provenance = 'inferred') FROM edges WHERE rel = 'tests'";
        using var row = q.ExecuteReader();
        Assert.True(row.Read());
        Assert.True(row.GetInt64(0) >= 6);
        Assert.Equal(row.GetInt64(0), row.GetInt64(1));
        Assert.Equal(1L, row.GetInt64(2));
    }
}
