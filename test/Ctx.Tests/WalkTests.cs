using Ctx;

namespace Ctx.Tests;

// One way of walking for every reply: what runs when an object is made, which override runs for the class the object
// is, which registration a call gets, and calls the reader cannot follow, said as unresolved. brief, flow and callers
// are asked the same things and have to agree.
public class WalkTests : IDisposable
{
    readonly string _root = Path.Combine(Path.GetTempPath(), "ctx-walk-" + Guid.NewGuid().ToString("N")[..8]);

    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); }

    void Put(string path, string text)
    {
        var full = Path.Combine(_root, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
    }

    string Ask(string command, params string[] args)
    {
        var (output, error) = (new StringWriter(), new StringWriter());
        Assert.Equal(0, Query.Run(command, [.. args, "--in", _root], output, error, null));
        return System.Text.RegularExpressions.Regex.Replace(output.ToString(), @"\s+", " ");
    }

    async Task Shop()
    {
        Put("Shop/Shop.csproj", """<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>""");
        Put("Shop/Program.cs", """
            using Microsoft.AspNetCore.Authorization;
            using Microsoft.AspNetCore.Mvc;
            using Shop;
            var builder = WebApplication.CreateBuilder(args);
            builder.Services.AddControllers();
            builder.Services.AddScoped<IPricer, Pricer>();
            builder.Services.AddScoped<IPayment, CardPayment>();
            builder.Services.AddScoped<IPayment, CashPayment>();
            builder.Services.AddKeyedSingleton<ICache, MemoryCache>("memory");
            builder.Services.AddKeyedSingleton<ICache, RedisCache>("redis");
            builder.Services.AddScoped<RealSender>();
            builder.Services.AddScoped<ISender, LoggingSender>();
            var app = builder.Build();
            app.MapGet("/report", () => new ReportBuilder().Build());
            app.MapGet("/notify/email", () => new EmailNotifier().Notify());
            app.MapGet("/price/{id}", (int id, IPricer pricer) => pricer.Price(id));
            app.MapGet("/locate", (IPricer pricer) => pricer.Price(1));
            app.MapGet("/pay", (IPayment payment) => payment.Pay());
            app.MapGet("/cache", ([FromKeyedServices("redis")] ICache cache) => cache.Get());
            app.MapGet("/send", (ISender sender) => sender.Send());
            app.MapGet("/misc", () => Activator.CreateInstance(typeof(Pricer)));
            app.MapGet("/find", (Finder finder) => finder.Lookup());
            app.MapControllers();
            app.Run();
            """);
        Put("Shop/Code.cs", """
            using Microsoft.AspNetCore.Authorization;
            using Microsoft.AspNetCore.Mvc;
            namespace Shop;
            public static class Log { public static void Say(string what) { } public static string Stamp(string what) => what; }
            public class ReportBase { public ReportBase() { Log.Say("base constructor"); } }
            public class ReportBuilder : ReportBase
            {
                readonly string _seed = Log.Stamp("field initialiser");
                static ReportBuilder() { Log.Say("static constructor"); }
                public ReportBuilder() { Log.Say("constructor"); }
                public string Build() => _seed;
            }
            public abstract class Notifier
            {
                public void Notify() { Prepare(); Send(); }
                protected virtual void Prepare() { Log.Say("base prepare"); }
                protected abstract void Send();
            }
            public class EmailNotifier : Notifier { protected override void Send() { Log.Say("email"); } }
            public class SmsNotifier : Notifier { protected override void Prepare() { Log.Say("sms prepare"); } protected override void Send() { Log.Say("sms"); } }
            public interface IPricer { decimal Price(int id); }
            public class Pricer : IPricer { public decimal Price(int id) => id; }
            public interface IPayment { void Pay(); }
            public class CardPayment : IPayment { public void Pay() { Log.Say("card"); } }
            public class CashPayment : IPayment { public void Pay() { Log.Say("cash"); } }
            public interface ICache { string Get(); }
            public class MemoryCache : ICache { public string Get() => Log.Stamp("memory"); }
            public class RedisCache : ICache { public string Get() => Log.Stamp("redis"); }
            public interface ISender { void Send(); }
            public class RealSender : ISender { public void Send() { Log.Say("real"); } }
            public class LoggingSender(ISender inner) : ISender { public void Send() { Log.Say("logging"); inner.Send(); } }
            public class Finder
            {
                public Pricer Find() => new Pricer();
                public int Lookup() { var found = Find(); if (found == null) { Log.Stamp("never"); return 0; } if (found.Price(1) > 0) Log.Say("dear"); return 1; }
            }
            [Authorize]
            [Route("api/[controller]")]
            public abstract class ApiBase : ControllerBase { }
            public class ItemsController(IPricer pricer) : ApiBase
            {
                [HttpGet("{id}")]
                public decimal Get(int id) => pricer.Price(id);
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
    }

    // The items of a retrieval reply, as JSON: what each fact is said to rest on is compared between replies.
    List<System.Text.Json.JsonElement> Items(string tool, string entity)
    {
        var (output, error) = (new StringWriter(), new StringWriter());
        var code = Query.Run("retrieve", [tool, $"entity={entity}", "format=json", $"repo={_root}"], output, error, null);
        Assert.True(code == 0, $"{tool} {entity}: {error} {output}");
        return System.Text.Json.JsonDocument.Parse(output.ToString()).RootElement.GetProperty("items").EnumerateArray().ToList();
    }

    static string? Text(System.Text.Json.JsonElement item, string key) => item.TryGetProperty(key, out var v) ? v.ValueKind == System.Text.Json.JsonValueKind.String ? v.GetString() : v.ToString() : null;

    [Fact]
    public async Task Every_reply_says_the_same_of_the_same_fact_what_it_rests_on_whether_it_is_one_of_several_its_condition_and_that_it_does_not_run()
    {
        await Shop();
        // One fact, asked of every retrieval reply that gives it: the same basis, rule, possible, condition and does-not-run.
        void Same(string dst, string? rule, string? possible, string? conditional, bool unreachable, params (string Tool, string Entity)[] asked)
        {
            foreach (var (tool, entity) in asked)
            {
                var (from, to) = dst.Split('>') is [var a, var b] ? (a, b) : ("", dst);
                var item = Items(tool, entity).FirstOrDefault(i => (Text(i, "dst") ?? "").EndsWith(to, StringComparison.Ordinal) && (Text(i, "src") ?? "").EndsWith(from, StringComparison.Ordinal) && Text(i, "rel") is "calls" or "resolves_to" or "runs" or "creates");
                Assert.True(item.ValueKind == System.Text.Json.JsonValueKind.Object, $"{tool} {entity} does not give {dst}");
                Assert.True(rule == Text(item, "rule"), $"{tool} {entity}: rule of {dst} is {Text(item, "rule")}");
                Assert.True(possible == Text(item, "possible"), $"{tool} {entity}: possible of {dst} is {Text(item, "possible")}");
                Assert.True(conditional == Text(item, "conditional"), $"{tool} {entity}: conditional of {dst} is {Text(item, "conditional")}");
                Assert.True(unreachable == (Text(item, "unreachable") ?? "").StartsWith("inside a check for null of what Shop.Finder.Find returns", StringComparison.Ordinal), $"{tool} {entity}: unreachable of {dst} is {Text(item, "unreachable")}");
                Assert.Equal(rule == null ? "resolved" : "inferred", Text(item, "basis"));
                // And the lines behind the fact say the same.
                var (output, error) = (new StringWriter(), new StringWriter());
                Assert.Equal(0, Query.Run("retrieve", ["evidence", $"id={Text(item, "id")}", "format=json", $"repo={_root}"], output, error, null));
                var ev = System.Text.Json.JsonDocument.Parse(output.ToString()).RootElement;
                Assert.Equal(rule, Text(ev, "rule"));
                Assert.Equal(possible, Text(ev, "possible"));
                Assert.Equal(conditional, Text(ev, "conditional"));
                Assert.Equal(Text(item, "unreachable"), Text(ev, "unreachable"));
            }
        }
        // Worked out by a rule, and the one that runs.
        Same("CashPayment.Pay", "di.registration", null, null, false, ("slice", "GET /pay"), ("context", "CashPayment.Pay"), ("impact", "CashPayment.Pay"), ("neighbours", "CashPayment.Pay"));
        // Worked out by the same rule, and only possible.
        Same("CardPayment.Pay", "di.registration", "True", null, false, ("slice", "GET /pay"), ("context", "CardPayment.Pay"), ("impact", "CardPayment.Pay"), ("neighbours", "CardPayment.Pay"));
        // Read from the code, in a block that does not run; the calls after the block on the same line do run.
        Same("Finder.Lookup>Log.Stamp", null, null, "True", true, ("slice", "GET /find"), ("context", "Finder.Lookup"), ("impact", "Log.Stamp"), ("neighbours", "Finder.Lookup"));
        Same("Finder.Lookup>Pricer.Price", null, null, null, false, ("slice", "GET /find"), ("neighbours", "Finder.Lookup"));
        Same("Finder.Lookup>Log.Say", null, null, "True", false, ("slice", "GET /find"), ("neighbours", "Finder.Lookup"));

        // The commands that answer in sentences say the same things in their own words.
        const string why = "does not run, by the reader's analysis: inside a check for null of what Shop.Finder.Find returns";
        Assert.Contains($"Finder.Lookup calls Log.Stamp Shop/Code.cs:35 [1 call in; under a condition; {why}", Ask("brief", "GET /find"));
        var flow = Ask("flow", "GET /find", "--steps");
        Assert.Contains("does not run, by the reader's analysis calls Log.Stamp (inside a check for null of what Shop.Finder.Find returns", flow);
        Assert.Contains("Pricer.Price (Shop/Code.cs:22) Log.Say (Shop/Code.cs:4) [under a condition]", flow);
        Assert.Contains($"Finder.Lookup (Code.cs:35) [under a condition; {why}", Ask("callers", "Log.Stamp"));
        Assert.DoesNotContain("GET /find", Ask("callers", "Log.Stamp", "--up"));
        var show = Ask("show", "Finder.Lookup");
        Assert.Contains($"Shop.Log.Stamp (Shop/Code.cs:35) [under a condition] [{why}", show);
        Assert.DoesNotContain("Shop.Pricer.Price (Shop/Code.cs:35) [does not run", show);
        // One of several, and by which rule.
        Assert.Contains("CardPayment.Pay (Shop/Code.cs:24) [possible: which code runs here is not known; worked out (di.registration)", Ask("flow", "GET /pay", "--steps"));
        var card = Ask("show", "CardPayment.Pay");
        Assert.Contains("Program.<Main>$ (Shop/Program.cs:18) [possible: which code runs is not known] [through Shop.IPayment.Pay]", card);
        Assert.Contains("Shop.IPayment.Pay (Shop/Code.cs:24) [worked out (di.registration): registered for Shop.IPayment (scoped) at Shop/Program.cs:7", card);
        Assert.Contains("Program.<Main>$ (Program.cs:18) [possible: which code runs for this call is not known]", Ask("callers", "CardPayment.Pay"));
        Assert.Contains("Program.<Main>$ (Shop/Program.cs:18) [through Shop.IPayment.Pay]", Ask("show", "CashPayment.Pay"));
        // A class the key rules out has no caller in any reply: show does not list the caller of the interface's member either.
        Assert.Contains("Nothing in the application calls MemoryCache.Get", Ask("callers", "MemoryCache.Get"));
        Assert.DoesNotContain("called by", Ask("show", "MemoryCache.Get"));
        Assert.DoesNotContain(Items("impact", "MemoryCache.Get"), i => Text(i, "section") == "entry points");
        Assert.Contains("Program.<Main>$ (Shop/Program.cs:19) [through Shop.ICache.Get]", Ask("show", "RedisCache.Get"));
    }

    [Fact]
    public async Task Making_an_object_runs_its_initialisers_its_base_constructor_and_once_its_static_constructor()
    {
        await Shop();
        var brief = Ask("brief", "GET /report");
        Assert.Contains("ReportBase.ReportBase [inferred by ctor.implicit-base]", brief);
        Assert.Contains("ReportBuilder._seed [inferred by ctor.field-initialiser]", brief);
        Assert.Contains("ReportBuilder.ReportBuilder [under a condition; inferred by ctor.static]", brief);
        // The older command walks the same steps and names the same rules.
        var flow = Ask("flow", "GET /report", "--steps");
        Assert.Contains("ReportBase.ReportBase (Shop/Code.cs:5) [worked out (ctor.implicit-base)", flow);
        Assert.Contains("ReportBuilder._seed (Shop/Code.cs:8) [worked out (ctor.field-initialiser)", flow);
        Assert.Contains("[under a condition; worked out (ctor.static)", flow);
        // Upwards too: the base constructor is called by the constructor of the class derived from it.
        Assert.Contains("ReportBuilder.ReportBuilder (Code.cs:6) [worked out (ctor.implicit-base)", Ask("callers", "ReportBase.ReportBase"));
        // What another route's lambda leaves unresolved is not said of this route.
        Assert.DoesNotContain("unresolved (", brief);
    }

    [Fact]
    public async Task The_override_of_the_class_the_object_is_runs_and_no_other()
    {
        await Shop();
        var brief = Ask("brief", "GET /notify/email");
        Assert.Contains("runs EmailNotifier.Send Shop/Code.cs:19, inferred by dispatch.receiver-type", brief);
        Assert.DoesNotContain("SmsNotifier", brief);
        var flow = Ask("flow", "GET /notify/email", "--steps");
        Assert.Contains("EmailNotifier.Send (Shop/Code.cs:19) [worked out (dispatch.receiver-type)", flow);
        Assert.Contains("Notifier.Prepare (Shop/Code.cs:16)", flow);
        Assert.DoesNotContain("SmsNotifier", flow);
        // Asked from the override: the base method's call may reach it, and which class the object is is not known there.
        Assert.Contains("Notifier.Notify (Code.cs:15) [possible: which code runs for this call is not known]", Ask("callers", "SmsNotifier.Prepare"));
    }

    [Fact]
    public async Task A_registration_decides_which_class_a_call_gets_by_order_by_key_and_around_a_decorator()
    {
        await Shop();
        // Two registrations of one interface: the last is what a single injection gets; the earlier one is possible only.
        var pay = Ask("flow", "GET /pay", "--steps");
        Assert.Contains("CashPayment.Pay (Shop/Code.cs:25) [worked out (di.registration): registered for Shop.IPayment (scoped) at Shop/Program.cs:8]", pay);
        Assert.Contains("CardPayment.Pay (Shop/Code.cs:24) [possible: which code runs here is not known; worked out (di.registration)", pay);
        var brief = Ask("brief", "GET /pay");
        Assert.Contains("resolves_to CardPayment.Pay [possible, inferred by di.registration]", brief);
        Assert.Contains("resolves_to CashPayment.Pay [inferred by di.registration]", brief);
        // A keyed service: only the class registered with the key asked for.
        var cache = Ask("flow", "GET /cache", "--steps");
        Assert.Contains("RedisCache.Get (Shop/Code.cs:28) [worked out (di.registration)", cache);
        Assert.DoesNotContain("MemoryCache", cache);
        // A decorator calls the service it wraps: which class that is was not read, so it is possible.
        var send = Ask("flow", "GET /send", "--steps");
        Assert.Contains("LoggingSender.Send (Shop/Code.cs:31) [worked out (di.registration)", send);
        Assert.Contains("RealSender.Send (Shop/Code.cs:30) [possible: which code runs here is not known; worked out (di.wrapped-service)", send);
    }

    [Fact]
    public async Task Every_route_that_reaches_code_is_listed_and_what_cannot_be_followed_is_said()
    {
        await Shop();
        // Two routes mapped in Program reach the same method: both are ways in, with the controller's.
        var up = Ask("callers", "Pricer.Price", "--up");
        Assert.Contains("GET /locate → Program.<Main>$ → Pricer.Price", up);
        Assert.Contains("GET /price/{} → Program.<Main>$ → Pricer.Price", up);
        Assert.Contains("GET /api/items/{} → ItemsController.Get → Pricer.Price", up);
        var impact = Ask("brief", "Pricer.Price");
        foreach (var route in new[] { "GET /locate", "GET /price/{}", "GET /api/items/{}" }) Assert.Contains($"serves_http {route}", impact);
        // Reflection: a gap at the call, on the route whose lambda makes it.
        Assert.Contains("unresolved (1) Program.<Main>$: reflection: what is created here is only known when the program runs Shop/Program.cs:21", Ask("brief", "GET /misc"));
        // [Authorize] on the base controller is written for the route of the class derived from it.
        Assert.Contains("Shop.ApiBase annotated_with Authorization.AuthorizeAttribute (Authorize; written on the base class Shop.ApiBase, which Shop.ItemsController derives from)", Ask("brief", "GET /api/items/{}"));
    }

    [Fact]
    public async Task A_restore_made_on_another_machine_is_said_and_a_test_is_still_known_by_its_attribute()
    {
        Put("Lib/Lib.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>""");
        Put("Lib/Price.cs", "namespace Lib; public static class Price { public static int Twice(int n) => n * 2; }");
        Put("Checks/Checks.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Made.Up.Testing" Version="9.9.9" /><ProjectReference Include="../Lib/Lib.csproj" /></ItemGroup></Project>""");
        Put("Checks/PriceTests.cs", "using Made.Up.Testing; namespace Checks; public class PriceTests { [Fact] public void Doubles() { Lib.Price.Twice(2); } }");
        // What a restore in a container leaves: the package is in a folder this machine does not have, and in no cache here.
        Put("Checks/obj/project.assets.json", $$"""
            {
              "version": 3,
              "targets": { "net8.0": { "Made.Up.Testing/9.9.9": { "type": "package", "compile": { "lib/net8.0/Made.Up.Testing.dll": {} } } } },
              "libraries": { "Made.Up.Testing/9.9.9": { "type": "package", "path": "made.up.testing/9.9.9" } },
              "packageFolders": { "/nuget-of-another-machine/": {} },
              "project": { "restore": { "projectPath": "{{Path.Combine(_root, "Checks/Checks.csproj").Replace("\\", "\\\\")}}", "frameworks": { "net8.0": { "projectReferences": {} } } }, "frameworks": { "net8.0": {} } }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        var gaps = File.ReadAllText(Path.Combine(_root, ".ctx", "gaps.md"));
        Assert.Contains("its restore output names package folders that are not on this machine (/nuget-of-another-machine/)", gaps);
        Assert.Contains("1 is not there (Made.Up.Testing 9.9.9), so its names are unresolved", gaps);
        Assert.Contains("nothing was downloaded or run", gaps);
        // [Fact] resolved to nothing: the method is still a test case, and the reply says by what.
        var brief = Ask("brief", "Price.Twice");
        Assert.Contains("PriceTests.Doubles", brief);
        Assert.Contains("taken for a test by the name of its attribute: the test framework's package was not resolved on this machine", brief);
    }
}
