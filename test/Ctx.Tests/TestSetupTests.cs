using Ctx;

namespace Ctx.Tests;

// Package A of the audit of 2026-12-20: what a test has to do with code when the tie is not a call in the test's own
// lines: a request sent through a mediator, set-up that runs before the case (a constructor, a fixture), and a
// stand-in (a mock) the test puts in place of code, which then does not run for it. Each relationship says how sure
// the text makes it: observed, inferred or possible.
public class TestSetupTests : IDisposable
{
    readonly string _root = Path.Combine(Path.GetTempPath(), "ctx-setup-" + Guid.NewGuid().ToString("N")[..8]);

    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); }

    void Put(string path, string text)
    {
        var full = Path.Combine(_root, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
    }

    (List<System.Text.Json.JsonElement> Tests, List<string> Notes) Impact(string entity)
    {
        var (output, error) = (new StringWriter(), new StringWriter());
        var code = Query.Run("retrieve", ["impact", $"entity={entity}", "format=json", $"repo={_root}"], output, error, null);
        Assert.True(code == 0, $"{entity}: {error} {output}");
        var reply = System.Text.Json.JsonDocument.Parse(output.ToString()).RootElement;
        return (reply.GetProperty("items").EnumerateArray().Where(i => Text(i, "section") == "tests").ToList(),
                reply.GetProperty("notes").EnumerateArray().Select(n => n.GetString() ?? "").ToList());
    }

    static string? Text(System.Text.Json.JsonElement item, string key) => item.TryGetProperty(key, out var v) ? v.ValueKind == System.Text.Json.JsonValueKind.String ? v.GetString() : v.ToString() : null;
    static string Case(System.Text.Json.JsonElement item) => (Text(item, "src") ?? "").Split('.')[^2..] is var two ? string.Join('.', two) : "";

    async Task Shop()
    {
        Put("src/App/App.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>""");
        Put("src/App/MediatR.cs", """
            namespace MediatR
            {
                public interface IRequest<T> { }
                public interface IRequestHandler<TRequest, TResponse> where TRequest : IRequest<TResponse> { Task<TResponse> Handle(TRequest request, CancellationToken cancellationToken); }
                public interface ISender { Task<T> Send<T>(IRequest<T> request, CancellationToken cancellationToken = default); }
            }
            """);
        Put("src/App/Code.cs", """
            using MediatR;
            namespace App;
            public record PlaceOrder(int Id) : IRequest<int>;
            public interface IOrders { int Save(int id); }
            public class Orders : IOrders { public int Save(int id) => Audit.Write(id); }
            public static class Audit { public static int Write(int id) => id; }
            public class PlaceOrderHandler(IOrders orders) : IRequestHandler<PlaceOrder, int>
            {
                public Task<int> Handle(PlaceOrder request, CancellationToken cancellationToken) => Task.FromResult(orders.Save(request.Id));
            }
            public class Clock { public Clock() { Zone.Load(); } public int Now() => 1; }
            public static class Zone { public static void Load() { } }
            public static class Seeder { public static void Seed() { } }
            public static class Lonely { public static int Alone() => 1; }
            public class Ledger { public int Post() => Books.Close(); }
            public static class Books { public static int Close() => 1; }
            """);
        Put("tests/App.Tests/App.Tests.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../../src/App/App.csproj" /></ItemGroup></Project>""");
        Put("tests/App.Tests/Frameworks.cs", """
            namespace Xunit { public class FactAttribute : Attribute { } }
            namespace NSubstitute { public static class Substitute { public static T For<T>() where T : class => null!; } }
            """);
        Put("tests/App.Tests/OrderTests.cs", """
            using App;
            using MediatR;
            using NSubstitute;
            using Xunit;
            namespace App.Tests;
            public class Fixture { public Fixture() { Seeder.Seed(); } public ISender Sender() => null!; }
            // The request is made first and sent as a variable, through the application's own mediator.
            public class SendTests
            {
                readonly ISender _sender;
                public SendTests(Fixture fixture) { _sender = fixture.Sender(); }
                [Fact] public async Task Sends() { var command = new PlaceOrder(1); await _sender.Send(command); }
            }
            // The mediator is a stand-in: what is sent reaches no handler.
            public class StandInTests
            {
                readonly ISender _sender = Substitute.For<ISender>();
                [Fact] public async Task Sends_to_nothing() { await _sender.Send(new PlaceOrder(2)); }
            }
            // The handler is real and what it saves with is a stand-in; the clock is made in the constructor.
            public class HandlerTests
            {
                readonly IOrders _orders = Substitute.For<IOrders>();
                readonly Clock _clock;
                public HandlerTests() { _clock = new Clock(); }
                [Fact] public async Task Handles() { await new PlaceOrderHandler(_orders).Handle(new PlaceOrder(3), default); }
                [Fact] public void Other() { }
            }
            // A fake written with the tests is handed to the handler: the application's Orders does not run.
            public class FakeOrders : IOrders { public int Save(int id) => 0; }
            public class FakeTests
            {
                [Fact] public async Task Handles_with_a_fake() { await new PlaceOrderHandler(new FakeOrders()).Handle(new PlaceOrder(4), default); }
            }
            // A substitute of a concrete class: its members that are not virtual still run.
            public class ConcreteTests
            {
                [Fact] public void Posts() { Substitute.For<Ledger>().Post(); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
    }

    [Fact]
    public async Task A_request_a_test_sends_reaches_the_applications_handler_unless_the_tests_mediator_is_a_stand_in()
    {
        await Shop();
        var (tests, _) = Impact("PlaceOrderHandler.Handle");
        var sends = tests.Single(t => Case(t) == "SendTests.Sends");
        Assert.Equal("direct", Text(sends, "relationship"));
        Assert.Equal("inferred", Text(sends, "certainty"));
        Assert.Equal("mediator.handler", Text(sends, "rule"));
        // The test that calls the handler itself: read as written.
        var handles = tests.Single(t => Case(t) == "HandlerTests.Handles");
        Assert.Equal("direct", Text(handles, "relationship"));
        Assert.Equal("observed", Text(handles, "certainty"));
        Assert.DoesNotContain(tests, t => Case(t) == "StandInTests.Sends_to_nothing");
    }

    [Fact]
    public async Task A_test_is_not_related_to_code_it_reaches_only_through_what_it_mocks_and_the_reply_says_how_many()
    {
        await Shop();
        // Audit.Write is reached through IOrders.Save: the test that sends through the mediator runs the real Orders,
        // the test that hands the handler a stand-in for IOrders does not.
        var (tests, notes) = Impact("Audit.Write");
        var sends = tests.Single(t => Case(t) == "SendTests.Sends");
        Assert.Equal("indirect", Text(sends, "relationship"));
        Assert.Equal("inferred", Text(sends, "certainty"));
        Assert.DoesNotContain(tests, t => Case(t) == "HandlerTests.Handles");
        // Nor the test that hands it a fake written with the tests.
        Assert.DoesNotContain(tests, t => Case(t) == "FakeTests.Handles_with_a_fake");
        Assert.Contains(notes, n => n.StartsWith("2 test cases reach Audit.Write only through code they put a stand-in in place of", StringComparison.Ordinal));
        Assert.Contains(notes, n => n.Contains("a related test is one to look at or run, not one that is known to fail", StringComparison.Ordinal));
        // A substitute of a concrete class is not a stand-in for it: the method is not virtual and runs.
        var (books, _) = Impact("Books.Close");
        Assert.Equal("ConcreteTests.Posts", Case(Assert.Single(books)));
    }

    [Fact]
    public async Task What_a_constructor_or_a_fixture_does_before_a_test_case_is_the_test_cases_too()
    {
        await Shop();
        // The constructor of the test class makes a Clock, whose constructor loads the zone: both cases of the class.
        var (zone, _) = Impact("Zone.Load");
        Assert.Equal(["HandlerTests.Handles", "HandlerTests.Other"], zone.Select(Case).Order(StringComparer.Ordinal).ToArray());
        Assert.All(zone, t => Assert.Equal("indirect", Text(t, "relationship")));
        Assert.All(zone, t => Assert.Contains("the constructor of HandlerTests", Text(t, "detail") ?? ""));
        // The fixture the constructor is given is made first: what its constructor calls is the test's.
        var (seed, _) = Impact("Seeder.Seed");
        var sends = seed.Single(t => Case(t) == "SendTests.Sends");
        Assert.Equal("direct", Text(sends, "relationship"));
        Assert.Equal("observed", Text(sends, "certainty"));
        Assert.Contains("the constructor of the fixture Fixture", Text(sends, "detail") ?? "");
    }

    [Fact]
    public async Task A_test_given_a_WebApplicationFactory_starts_the_application_and_is_related_to_what_runs_at_start_only()
    {
        Put("src/Api/Api.csproj", """<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>""");
        Put("src/Api/Program.cs", """
            using Api;
            var builder = WebApplication.CreateBuilder(args);
            Wiring.AddStore(builder.Services);
            var app = builder.Build();
            app.MapGet("/price", () => Pricer.Price());
            app.Run();
            public partial class Program { }
            """);
        Put("src/Api/Code.cs", """
            namespace Api;
            public static class Wiring { public static void AddStore(IServiceCollection services) { Tables.Declare(); } }
            public static class Tables { public static void Declare() { } }
            public static class Pricer { public static int Price() => Rates.Today(); }
            public static class Rates { public static int Today() => 1; }
            """);
        Put("tests/Api.Tests/Api.Tests.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../../src/Api/Api.csproj" /></ItemGroup></Project>""");
        Put("tests/Api.Tests/Frameworks.cs", """
            namespace Xunit { public class FactAttribute : Attribute { } }
            namespace Microsoft.AspNetCore.Mvc.Testing { public class WebApplicationFactory<T> where T : class { public HttpClient CreateClient() => new(); } }
            """);
        Put("tests/Api.Tests/ApiTests.cs", """
            using Microsoft.AspNetCore.Mvc.Testing;
            using Xunit;
            namespace Api.Tests;
            public class ApiFactory : WebApplicationFactory<Program> { }
            public class HealthTests
            {
                readonly ApiFactory _factory;
                public HealthTests(ApiFactory factory) { _factory = factory; }
                [Fact] public void Starts() { _factory.CreateClient(); }
            }
            // The factory is made by the test class itself.
            public class MakesTests
            {
                readonly ApiFactory _factory = new ApiFactory();
                [Fact] public void Starts_too() { _factory.CreateClient(); }
            }
            public class PlainTests { [Fact] public void Adds() { } }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));

        // What the entry point calls as the application starts: the test given the factory, by that rule, as inferred.
        var (start, _) = Impact("Tables.Declare");
        Assert.Equal(["HealthTests.Starts", "MakesTests.Starts_too"], start.Select(Case).Order(StringComparer.Ordinal).ToArray());
        var starts = start.Single(t => Case(t) == "HealthTests.Starts");
        Assert.Contains("it makes ApiFactory, a WebApplicationFactory", System.Text.Json.JsonSerializer.Serialize(start.Single(t => Case(t) == "MakesTests.Starts_too")));
        Assert.Equal("indirect", Text(starts, "relationship"));
        Assert.Equal("inferred", Text(starts, "certainty"));
        Assert.Equal("test.starts-application", Text(starts, "rule"));
        Assert.Contains("the fixture ApiFactory, a WebApplicationFactory", Text(starts, "detail") ?? "");
        // What a route written in the entry point does when it is asked is not run by starting the application.
        var (asked, notes) = Impact("Rates.Today");
        Assert.Empty(asked);
        Assert.Contains(notes, n => n.StartsWith("No relationship was found between Rates.Today and the 3 test cases in the store", StringComparison.Ordinal));
    }

    [Fact]
    public async Task No_relationship_found_is_not_said_as_no_test_exists()
    {
        await Shop();
        var (tests, notes) = Impact("Lonely.Alone");
        Assert.Empty(tests);
        Assert.Contains(notes, n => n.StartsWith("No relationship was found between Lonely.Alone and the 6 test cases in the store", StringComparison.Ordinal) && n.Contains("That is not the same as no test running it", StringComparison.Ordinal));

        // A repository with no test at all says that instead.
        Directory.Delete(Path.Combine(_root, "tests"), recursive: true);
        Directory.Delete(Path.Combine(_root, ".ctx"), recursive: true);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        var (none, said) = Impact("Lonely.Alone");
        Assert.Empty(none);
        Assert.Contains(said, n => n.StartsWith("No test cases were found in what was read", StringComparison.Ordinal));
    }
}
