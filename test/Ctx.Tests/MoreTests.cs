using Ctx;

namespace Ctx.Tests;

// Dependency injection, the database, settings, user-interface files, infrastructure, connections inside the
// repository, masking, and the query commands: all read from the same sample repository.
public partial class IndexTests
{
    static List<string> Strings(object? value) => (List<string>)value!;

    string Page(string name) => File.ReadAllText(Path.Combine(repo.Root, ".ctx", name));

    List<Edge> From(string src, string rel) =>
        repo.Facts.Edges.Values.Where(e => e.Rel == rel && repo.Facts.Entities[e.Src].Name == src).ToList();

    string Target(Edge e) => repo.Facts.Entities[e.Dst].Name;

    // ---------------------------------------------------------------- privacy

    static readonly string[] Planted =
    [
        "Sup3rS3cret!Value", "sk_" + "live_51Hh2kLmN8pQrStUvWxYz0123456789", "kq8Zt1LmP0xW3vB7nY2cR5dF9hJ4sA6g", "jane.doe@example.org",
        "Hunter2Hunter2", "example-pw-123", "Pa55w0rdXyz", "patient@hospital.example", "123-45-6789", "OldPw0rd!Secret",
    ];

    [Fact]
    public void No_secret_or_personal_data_reaches_the_context_folder()
    {
        var files = Directory.EnumerateFiles(Path.Combine(repo.Root, ".ctx"), "*", SearchOption.AllDirectories).ToList();
        Assert.Contains(files, f => f.EndsWith("store.db", StringComparison.Ordinal));
        foreach (var file in files)
        {
            // The database too: its text is stored as plain UTF-8 inside the file.
            var text = System.Text.Encoding.UTF8.GetString(File.ReadAllBytes(file));
            foreach (var secret in Planted) Assert.False(text.Contains(secret, StringComparison.Ordinal), $"{secret} is in {Path.GetRelativePath(repo.Root, file)}");
            // Where the repository sits on this machine is nobody else's business either.
            if (!file.EndsWith("store.db", StringComparison.Ordinal)) Assert.DoesNotContain(repo.Root, text);
        }
    }

    [Fact]
    public void What_was_masked_is_listed_and_the_rest_is_kept()
    {
        // The constant is still there, by name; so is the fact that it has a value.
        Assert.Equal("[masked]", repo.One("field", "Api.Wiring.Setup.ApiKey").Attrs["value"]);
        Assert.Equal("hello", repo.One("field", "Api.Wiring.Setup.Greeting").Attrs["value"]);
        Assert.Contains(repo.Facts.Gaps.Values, g => g.Reason == Redact.Reason && g.File == "src/Api/Wiring.cs");
        // A connection string keeps its server and database; only the password goes.
        var set = From("src/Api/appsettings.json", "sets").Single(e => Target(e) == "ConnectionStrings:Shop");
        Assert.Equal("Server=db;Database=Shop;User Id=app;Password=[masked]", set.Attrs["value"]);
        Assert.Equal(2, set.Line);
        Assert.Equal("http://billing-api", From("src/Api/appsettings.json", "sets").Single(e => Target(e) == "Services:Billing").Attrs["value"]);
        Assert.Equal("[masked]", From("src/Api/appsettings.json", "sets").Single(e => Target(e) == "Jwt:Secret").Attrs["value"]);
        // Rows of test data are named, not copied.
        Assert.Equal(["InlineData(…)"], Strings(repo.One("method", "ApiTests.Smoke.Rows").Attrs["attributes"]));
        // A password in an address is cut out of the address, and the call is still known.
        var partner = Assert.Single(From("Api.Wiring.Reports.Partner", "calls_http"));
        Assert.Equal("partner.example", partner.Attrs["host"]);
        Assert.Equal("GET /api/orders", Target(partner));
    }

    [Theory]
    [InlineData("Server=db;Database=Shop;Password=abc123;Encrypt=true", "Server=db;Database=Shop;Password=[masked];Encrypt=true")]
    [InlineData("Endpoint=sb://x.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=abcd1234efgh=", "Endpoint=sb://x.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=[masked]")]
    [InlineData("amqp://guest:guest@rabbit:5672/", "amqp://[masked]@rabbit:5672/")]
    [InlineData("https://api.example.com/v1/items?api_key=abc123def&page=2", "https://api.example.com/v1/items?api_key=[masked]&page=2")]
    [InlineData("mail me at john.smith@contoso.com please", "mail me at [masked] please")]
    [InlineData("Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456", "Authorization: Bearer [masked]")]
    // Things that only look alike, and must stay as they are.
    [InlineData("uses: actions/checkout@v4.1", "uses: actions/checkout@v4.1")]
    [InlineData("Task Run(CancellationToken cancellationToken = default(CancellationToken))", "Task Run(CancellationToken cancellationToken = default(CancellationToken))")]
    [InlineData("otpauth://totp/{0}?secret={1}&digits=6", "otpauth://totp/{0}?secret={1}&digits=6")]
    [InlineData("System.Web, Version=4.0.0.0, PublicKeyToken=b03f5f7f11d50a3a", "System.Web, Version=4.0.0.0, PublicKeyToken=b03f5f7f11d50a3a")]
    [InlineData("GET /api/orders/{id}", "GET /api/orders/{id}")]
    // A home folder says whose machine; a route that starts the same way does not.
    [InlineData("built in /Users/jane/src/app and /home/ci/work", "built in [home folder]/src/app and [home folder]/work")]
    [InlineData("C:\\Users\\jane\\src", "[home folder]\\src")]
    [InlineData("route    POST /Users/Password", "route    POST /Users/Password")]
    [InlineData("GET /home/index and https://media.example/Users/Login", "GET /home/index and https://media.example/Users/Login")]
    [InlineData("the routes /Users/{}/Items and /Users/{userId}", "the routes /Users/{}/Items and /Users/{userId}")]
    [InlineData("if (token == null || apiToken === undefined) return; tokens.Where(token => token.Active)", "if (token == null || apiToken === undefined) return; tokens.Where(token => token.Active)")]
    [InlineData("if (password === 'hunter2' || apiKey != \"abc123\") deny();", "if (password === '[masked]' || apiKey != \"[masked]\") deny();")]
    public void Text_keeps_names_and_masks_secrets(string input, string expected)
    {
        Assert.Equal(expected, Redact.Text(input));
        Assert.Equal(expected, Redact.Text(Redact.Text(input))); // masking twice changes nothing
    }

    [Theory]
    [InlineData("AKIAIOSFODNN7EXAMPLE", true)]
    [InlineData("Zk3Vq9LmT0xW3vB7nY2cR5dF9hJ4sA6gP1oU8iKe", true)]
    [InlineData("9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", true)]
    [InlineData("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", true)]
    [InlineData("(555) 123-4567", true)]
    [InlineData("4111 1111 1111 1111", true)]
    // The id of a migration starts with the time it was made; this one passes the check card numbers pass.
    [InlineData("20231026091055_Outbox", false)]
    [InlineData("Migrations/20231026091055_Outbox.Designer.cs", false)]
    // The same digits where they are not the front of such an id, and a card number with a name after it, are still masked.
    [InlineData("20231026091055", true)]
    [InlineData("20231026091055-Outbox", true)]
    [InlineData("20231026091055_7", true)]
    [InlineData("2023 1026 0910 55_Outbox", true)]
    [InlineData("4111111111111111_Visa", true)]
    [InlineData("30569309025904_Diners", true)]
    // The exception is for the id and nothing beside it: a time that is not one, and a token or a card written after a kept id.
    [InlineData("20231326091003_Outbox", true)]
    [InlineData("20231026251006_Outbox", true)]
    [InlineData("21031026091009_Outbox", true)]
    [InlineData("20231026091055__Outbox", true)]
    [InlineData("20231026091055_ghp_16C7e42F292c6912E7710c838347Ae178B4a", true)]
    [InlineData("20231026091054_ghp_16C7e42F292c6912E7710c838347Ae178B4a", true)]
    [InlineData("20231026091055_sk_" + "live_Fake0Test1Data2Only3Xxxx", true)]
    [InlineData("20231026091055_outbox_4111111111111111", true)]
    [InlineData("20231026091055_AddOrderPaymentMethodIdColumnToOrdersAndBuyers", false)]
    [InlineData("3f2504e0-4f89-11d3-9a0c-0305e82c3301", false)]
    [InlineData("GetOrdersForCustomerByStatusAndDateRangeV2Async", false)]
    [InlineData("orders-service-dead-letter-queue-2024", false)]
    [InlineData("https://ordering-api/api/v1/orders/items/by-status", false)]
    [InlineData("Server=(localdb)\\mssqllocaldb;Database=Shop;Trusted_Connection=True", false)]
    public void A_value_is_masked_only_when_it_looks_like_a_secret(string value, bool masked) =>
        Assert.Equal(masked, Redact.Value(value).Contains(Redact.Mark));

    [Theory]
    [InlineData("Jwt:Secret", "anything-at-all", "[masked]")]
    [InlineData("Jwt:SecretName", "kv-entry", "kv-entry")]
    [InlineData("PasswordMinLength", "8", "8")]
    [InlineData("TokenEndpoint", "https://login.example/token", "https://login.example/token")]
    [InlineData("ConnectionStrings:Db", "Data Source=app.db", "Data Source=app.db")]
    [InlineData("ApiKey", "${API_KEY}", "${API_KEY}")]
    [InlineData("LogLevel", "Warning", "Warning")]
    public void A_name_can_say_that_its_value_is_a_secret(string name, string value, string expected) =>
        Assert.Equal(expected, Redact.Named(name, value));

    // ---------------------------------------------------------------- dependency injection

    [Fact]
    public void Reads_what_is_registered_for_dependency_injection()
    {
        var clock = Assert.Single(repo.Edges("Api.Wiring.SystemClock", "registered_as", "Api.Wiring.IClock"));
        Assert.Equal("scoped", clock.Attrs["lifetime"]);
        Assert.Equal("src/Api/Wiring.cs", clock.File);
        Assert.Equal("singleton", Assert.Single(repo.Edges("Api.Wiring.Reports", "registered_as", "Api.Wiring.Reports")).Attrs["lifetime"]);
        Assert.Contains("| [`IClock`](specs/types/Api/Api.Wiring.IClock.md) | [`SystemClock`](specs/types/Api/Api.Wiring.SystemClock.md) | scoped |", Page("wiring.md"));
        Assert.Contains("Handed out when asked for: [`SystemClock`]", Page("specs/types/Api/Api.Wiring.IClock.md"));
    }

    // ---------------------------------------------------------------- settings

    [Fact]
    public void Reads_settings_and_the_code_that_reads_them()
    {
        const string setup = "Api.Wiring.Setup.Add";
        Assert.Equal(["ConnectionStrings:Shop", "Queues", "Services:Billing"], From(setup, "reads_config").Select(Target).Order().ToList());
        Assert.Equal("Queues", Target(Assert.Single(From("Api.Wiring.QueueOptions", "binds_config"))));
        var page = Page("config.md");
        Assert.Contains("- `Services:Billing`", page);
        Assert.Contains("`src/Api/appsettings.json:3` = `http://billing-api`", page);
    }

    [Fact]
    public void Fills_in_addresses_and_names_that_come_from_settings()
    {
        // The client was registered with a base address taken from a setting; its calls are relative.
        var invoice = Assert.Single(From("Api.Wiring.BillingClient.Invoice", "calls_http"));
        Assert.Equal("GET /api/invoices/{}", Target(invoice));
        Assert.Equal("billing-api", invoice.Attrs["host"]);
        // A queue named by an options class that is filled from the "Queues" section.
        var audit = Assert.Single(From("Api.Wiring.Auditor.Send", "publishes"));
        Assert.Equal("audit-events", Target(audit));
        Assert.Equal("inferred", audit.Provenance);
        Assert.Contains("name from config", (string)audit.Attrs["via"]!);
    }

    [Fact]
    public void An_address_handed_to_a_shared_helper_belongs_to_the_caller()
    {
        var daily = Assert.Single(From("Api.Wiring.Reports.Daily", "calls_http"));
        Assert.Equal("GET /reports/daily", Target(daily));
        Assert.Equal("reports.internal", daily.Attrs["host"]);
        Assert.Contains("sent through Get", (string)daily.Attrs["via"]!);
        Assert.Empty(From("Api.Wiring.ApiHelper.Get", "calls_http"));
    }

    // ---------------------------------------------------------------- database

    [Fact]
    public void Reads_the_tables_behind_the_classes()
    {
        // [Table] names the table; without it the DbSet property does.
        Assert.Equal("customers", Target(Assert.Single(From("Api.Data.Customer", "maps_to"))));
        var invoices = Assert.Single(From("Api.Data.Invoice", "maps_to"));
        Assert.Equal("Invoices", Target(invoices));
        Assert.Equal("ShopContext", invoices.Attrs["context"]);
        Assert.Equal(["Id: int (key)", "Name: string (max 80)"], Strings(repo.One("db_table", "customers").Attrs["columns"]));
        Assert.Equal("many", Assert.Single(repo.Edges("Api.Data.Customer", "relates_to", "Api.Data.Invoice")).Attrs["kind"]);
        Assert.Equal("one", Assert.Single(repo.Edges("Api.Data.Invoice", "relates_to", "Api.Data.Customer")).Attrs["kind"]);
    }

    [Fact]
    public void Reads_who_reads_and_writes_each_table()
    {
        Assert.Equal(["Invoices"], From("Api.Data.Billing.Count", "reads_table").Select(Target).Distinct().ToList());
        Assert.Equal(["Invoices"], From("Api.Data.Billing.Add", "writes_table").Select(Target).ToList());
        // SQL written out: the table and what is done to it are kept, the SQL is not.
        Assert.Equal(["audit_log"], From("Api.Data.Raw.Purge", "writes_table").Select(Target).ToList());
        var page = Page("data.md");
        Assert.Contains("### Invoices", page);
        Assert.Contains("- Written by: [`Billing.Add`]", page);
        Assert.DoesNotContain("@cutoff", page);
    }

    [Theory]
    [InlineData("select o.Id from dbo.Orders o join [OrderItems] i on i.OrderId = o.Id", "reads Orders;reads OrderItems")]
    [InlineData("INSERT INTO audit.Log (At) VALUES (@at)", "writes:insert audit.Log")]
    [InlineData("update Customers set Name = @n where Id = @id", "writes:update Customers")]
    [InlineData("DELETE FROM Baskets WHERE Id = @id", "writes:delete Baskets")]
    [InlineData("DELETE d FROM Devices d WHERE d.UserId = @id", "writes:delete Devices")]
    [InlineData("UPDATE WC SET Name = @n OUTPUT INSERTED.Id INTO @ids FROM WebAuthnCredential WC WHERE WC.Id = @id", "writes:update WebAuthnCredential")]
    [InlineData("WITH recent AS (SELECT Id FROM Orders) DELETE FROM OrderLines WHERE OrderId IN (SELECT Id FROM recent)", "reads Orders;writes:delete OrderLines")]
    [InlineData("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'Grant'", null)]
    [InlineData("CREATE TABLE IF NOT EXISTS Grant (Id int)", "writes:create Grant")]
    [InlineData("EXEC dbo.usp_CloseMonth @month", "calls usp_CloseMonth")]
    [InlineData("usp_GetOrders", "calls usp_GetOrders")]
    [InlineData("select 1", null)]
    [InlineData("SELECT NEXT VALUE FOR catalog_hilo", "takes catalog_hilo")]
    [InlineData("insert into Orders (Id) values (next value for dbo.order_ids)", "takes order_ids;writes:insert Orders")]
    public void Reads_the_tables_out_of_sql(string sql, string? expected) => Assert.Equal(expected, BodyNotes.Tables(sql));

    // ---------------------------------------------------------------- user-interface files

    [Fact]
    public void Reads_razor_pages_and_views()
    {
        // A Razor page: its address comes from where the file is, its verbs from the page model.
        Assert.Equal(["GET /invoices/detail/{}"], From("Api.Pages.DetailModel.OnGet", "serves_http").Select(Target).ToList());
        Assert.Equal(["POST /invoices/detail/{}"], From("Api.Pages.DetailModel.OnPostPay", "serves_http").Select(Target).ToList());
        const string view = "src/Api/Views/Home/Index.cshtml";
        Assert.Equal(["Api.Data.Customer"], From(view, "uses_model").Select(Target).ToList());
        Assert.Equal(["src/Api/Views/Shared/_Menu.cshtml"], From(view, "includes").Select(Target).ToList());
        Assert.Equal(["Api.OrdersController.Create"], From(view, "links_to").Select(Target).ToList());
        Assert.Equal([view], From("Api.HomeController.Index", "renders").Select(Target).ToList());
        Assert.Contains("`src/Api/Pages/Invoices/Detail.cshtml`: route `GET /Invoices/Detail/{id:int}`, `POST /Invoices/Detail/{id:int}`", Page("ui.md"));
    }

    // ---------------------------------------------------------------- build and run

    [Fact]
    public void Reads_how_the_code_is_built_and_run()
    {
        Assert.Equal(["Api"], From("src/Api/Dockerfile", "packages").Select(Target).ToList());
        Assert.Equal(["mcr.microsoft.com/dotnet/sdk:10.0", "mcr.microsoft.com/dotnet/aspnet:10.0"], Strings(repo.One("dockerfile", "src/Api/Dockerfile").Attrs["base_images"]));
        Assert.Equal(["src/Api/Dockerfile"], From("api", "builds").Select(Target).ToList());
        Assert.Equal(["db"], From("api", "depends_on").Select(Target).ToList());
        // An environment variable with __ is the same setting as the key with a colon.
        var conn = From("api", "sets").Single(e => Target(e) == "ConnectionStrings:Shop");
        Assert.Equal("Server=db;Database=Shop;Password=[masked]", conn.Attrs["value"]);
        // A value that comes from a Kubernetes secret: the name of the secret, nothing else.
        var jwt = Assert.Single(From("Deployment/api", "sets"));
        Assert.Equal("Jwt:Secret", Target(jwt));
        Assert.Equal("secret shop-secrets", jwt.Attrs["from"]);
        Assert.False(jwt.Attrs.ContainsKey("value"));
        var ci = repo.One("pipeline", "CI");
        Assert.Equal(["dotnet test Shop.slnx"], Strings(ci.Attrs["dotnet_commands"]));
        Assert.Equal(["actions/checkout@v4.1"], Strings(ci.Attrs["uses"]));
        Assert.Equal("Microsoft.Web/sites", repo.One("cloud_resource", "site").Attrs["type"]);
        Assert.Contains("| `src/Api/Dockerfile` | [`Api`](specs/projects/Api.md) |", Page("infra.md"));
    }

    // ---------------------------------------------------------------- connections inside the repository

    [Fact]
    public void Finds_which_project_calls_which_and_what_nothing_here_answers()
    {
        var page = Page("connections.md");
        Assert.Contains("### Api → Billing", page);
        Assert.Contains("`GET http://billing-api/api/invoices/{}` from `Api.Wiring.BillingClient.Invoice` (`src/Api/Wiring.cs:", page);
        Assert.Contains("→ handled by `Billing.Host.Main` (`src/Billing/Program.cs:8`)", page);
        // The payment and shipping services are not in this repository.
        Assert.Contains("### HTTP calls to host `shipping.internal`", page);
        Assert.Contains("`contexus link <git address or folder>`", page);
        Assert.True(repo.Result.Connections.Inside >= 1);
        Assert.True(repo.Result.Connections.Outside >= 3);
        Assert.DoesNotContain("only-in-tests", page);
    }

    // ---------------------------------------------------------------- asking

    static (int Code, string Out, string Err) Ask(string command, params string[] args)
    {
        var output = new StringWriter();
        var error = new StringWriter();
        var code = Query.Run(command, args.ToList(), output, error);
        return (code, output.ToString(), error.ToString());
    }

    [Fact]
    public void Find_lists_what_matches_a_name()
    {
        var (code, text, _) = Ask("find", "OrderService", "--in", repo.Root);
        Assert.Equal(0, code);
        // The class itself comes before the things that only have the word in their name.
        Assert.Contains("match \"OrderService\"", text.Split('\n')[0]);
        Assert.StartsWith("class        Shop.Core.OrderService (src/Core/Orders.cs:", text.Split('\n')[1]);
        Assert.Contains("method       Shop.Core.OrderService.Place (src/Core/Orders.cs:", text);
        Assert.Contains("db_table     customers", Ask("find", "customers", "--kind", "db_table", "--in", repo.Root).Out);
    }

    [Fact]
    public void Show_prints_what_is_known_about_one_thing()
    {
        var (code, text, _) = Ask("show", "Shop.Core.IOrderStore.Save", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.StartsWith("method Shop.Core.IOrderStore.Save (src/Core/Orders.cs:", text);
        Assert.Contains("called by (1):", text);
        Assert.Contains("Shop.Core.OrderService.Place  (src/Core/Orders.cs:41)", text);
        Assert.Contains("implemented by (1):", text);
        // A name that fits several things is not guessed at.
        var several = Ask("show", "Order", "--in", repo.Root);
        Assert.Equal(2, several.Code);
        Assert.Contains("fits more than one thing", several.Err);
        // For a program: the same as JSON.
        var json = System.Text.Json.JsonDocument.Parse(Ask("show", "Api.Data.Invoice", "--json", "--in", repo.Root).Out).RootElement;
        Assert.Equal("class", json.GetProperty("kind").GetString());
        Assert.Contains(json.GetProperty("facts").EnumerateArray(), f => f.GetProperty("what").GetString() == "is stored in the table");
    }

    [Fact]
    public void Sql_asks_the_store_and_cannot_change_it()
    {
        var (code, text, _) = Ask("sql", "select count(*) as n from entities where kind = 'db_table'", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.StartsWith("n\n", text.ReplaceLineEndings("\n"));
        var write = Ask("sql", "delete from entities", "--in", repo.Root);
        Assert.Equal(1, write.Code);
        Assert.Contains("readonly", write.Err);
    }

    // ---------------------------------------------------------------- wrappers, older stacks, copies

    [Fact]
    public void A_message_sent_through_a_wrapper_or_an_outbox_is_still_found()
    {
        // The message goes into a helper, and the helper hands it to the bus.
        var raised = Assert.Single(From("Api.More.Alerts.Raise", "publishes"));
        Assert.Equal("Api.More.StockGone", Target(raised));
        Assert.Equal("inferred", raised.Provenance);
        // Saved to an outbox: where it is sent was not followed, but it is a message and it is created here.
        var changed = Assert.Single(From("Api.More.Pricing.Change", "publishes"));
        Assert.Equal("Api.More.PriceChanged", Target(changed));
        Assert.Equal("inferred", changed.Provenance);
        // The base class every message derives from is not itself a message somebody publishes.
        Assert.DoesNotContain(repo.Facts.Edges.Values, e => e.Rel == "publishes" && Target(e) == "Api.Messages.IntegrationEvent");
    }

    [Fact]
    public void Reads_Autofac_registrations()
    {
        var edge = Assert.Single(From("Api.More.Mailer", "registered_as"));
        Assert.Equal("Api.More.IMailer", Target(edge));
        // Said as Autofac writes it, with what it is in the terms of the other containers.
        Assert.Equal("singleton (SingleInstance)", edge.Attrs["lifetime"]);
    }

    [Fact]
    public void Reads_a_table_named_in_the_model_and_a_migration()
    {
        Assert.Equal("shipments", Target(Assert.Single(From("Api.More.Shipment", "maps_to"))));
        // What a migration undoes (Down) is not a change to the database as it stands.
        var created = Assert.Single(repo.Facts.Edges.Values, e => e.Rel == "migrates" && Target(e) == "ledger_entries");
        Assert.StartsWith("Api.More.AddLedger", repo.Facts.Entities[created.Src].Name);
        Assert.Contains("ledger_entries", Page("data.md"));
    }

    [Fact]
    public void Reads_WCF_contracts_from_code_and_from_the_settings_file()
    {
        Assert.Contains(From("Api.More.Rates", "serves_wcf"), e => Target(e).EndsWith("IRates", StringComparison.Ordinal));
        Assert.Contains(From("Api.More.RatesClient.Get", "calls_wcf"), e => Target(e).EndsWith("IRates", StringComparison.Ordinal));
        Assert.Contains(From("old/OldApp/Web.config", "calls_wcf"), e => Target(e).EndsWith("IRates", StringComparison.Ordinal));
        // The old application reaches the new one: a connection between two projects of this repository.
        var page = Page("connections.md");
        Assert.Contains("### OldApp → Api", page);
        Assert.Contains("WCF service `IRates`", page);
    }

    [Fact]
    public void Reads_the_old_settings_file_and_a_Web_Forms_page()
    {
        var sets = From("old/OldApp/Web.config", "sets");
        Assert.Contains(sets, e => Target(e).EndsWith("Mode", StringComparison.Ordinal) && (string?)e.Attrs["value"] == "legacy");
        Assert.Contains(sets, e => (string?)e.Attrs["value"] == "Server=old;Database=Old;User Id=sa;Password=[masked]");
        Assert.Equal("OldApp.Services.OrderService", Target(Assert.Single(From("old/OldApp/Orders.aspx", "code_behind"))));
        Assert.Contains(From("old/OldApp/Orders.aspx", "serves_http"), e => (string?)e.Attrs["text"] == "ANY /Orders.aspx");
    }

    [Fact]
    public void Reads_a_Blazor_component()
    {
        Assert.Equal("Api.More.IMailer", Target(Assert.Single(From("src/Api/Components/Counter.razor", "injects"))));
        Assert.Contains(From("src/Api/Components/Counter.razor", "serves_http"), e => ((string?)e.Attrs["text"])!.EndsWith("/counter", StringComparison.Ordinal));
    }

    [Fact]
    public void Two_projects_with_the_same_name_are_kept_apart()
    {
        var books = repo.Facts.Entities.Values.Where(e => e.Kind == "class" && e.Name == "Ledger.Book").ToList();
        Assert.Equal(["v1/Ledger/Book.cs", "v2/Ledger/Book.cs"], books.Select(b => b.File!).Order(StringComparer.Ordinal).ToList());
        Assert.Equal("v1/Ledger/Book.cs", repo.One("method", "Ledger.Book.V1").File);
        Assert.Equal("v2/Ledger/Book.cs", repo.One("method", "Ledger.Book.V2").File);
        // Each has a page of its own.
        Assert.Equal(2, Directory.EnumerateFiles(Path.Combine(repo.Root, ".ctx", "specs", "types"), "Ledger.Book.md", SearchOption.AllDirectories).Count());
    }

    [Fact]
    public void Find_takes_several_words()
    {
        var output = new StringWriter();
        Assert.Equal(0, Query.Run("find", ["mailer", "more", "--in", repo.Root], output, new StringWriter()));
        Assert.Contains("Api.More.IMailer", output.ToString());
    }

    [Fact]
    public void Reads_the_code_written_inside_a_Razor_file()
    {
        // The tool's .NET 8 build cannot load the Razor compiler of a newer SDK: then it must say so, not stay silent.
        if (!repo.Facts.Edges.Values.Any(e => e.Rel == "calls" && e.File == "src/Api/Components/Counter.razor"))
        {
#if NET10_0_OR_GREATER
            Assert.Fail("the Razor compiler of the SDK should load in this build");
#endif
            Assert.Contains(repo.Facts.Gaps.Values, g => g.Reason == "C# inside Razor files not read" && g.File == "src/Api/Api.csproj");
            return;
        }
        // What the component's own C# calls is recorded as done by the file, at the file's own line.
        var call = Assert.Single(From("src/Api/Components/Counter.razor", "calls"), e => Target(e) == "Api.More.Rates.Rate");
        Assert.Equal("src/Api/Components/Counter.razor", call.File);
        Assert.Equal(8, call.Line);
        // Writing the markup out is not something the page "calls".
        Assert.DoesNotContain(From("src/Api/Components/Counter.razor", "calls"), e => Target(e).Contains("RenderTreeBuilder", StringComparison.Ordinal));
    }

    [Fact]
    public void An_interface_member_leads_to_the_class_that_answers()
    {
        // Registered: the registration decides.
        var registered = Assert.Single(From("Api.Wiring.IClock.Now", "resolves_to"));
        Assert.Equal("Api.Wiring.SystemClock.Now", Target(registered));
        Assert.StartsWith("registered for Api.Wiring.IClock", (string)registered.Attrs["via"]!);
        Assert.Equal("inferred", registered.Provenance);
        // Not registered anywhere, and one class implements it.
        var only = Assert.Single(From("Api.More.IRates.Rate", "resolves_to"));
        Assert.Equal("Api.More.Rates.Rate", Target(only));
        Assert.StartsWith("no registration was found", (string)only.Attrs["via"]!);
    }

    // ---------------------------------------------------------------- links nobody writes as a call

    [Fact]
    public void A_route_mapped_to_a_named_method_is_served_by_that_method()
    {
        var served = Assert.Single(From("Api.Flow.InvoiceApi.PlaceAsync", "serves_http"));
        Assert.Equal("POST /api/invoices", Target(served));
        Assert.Equal("Api.Flow.InvoiceApi.MapInvoices", served.Attrs["mapped_in"]);
        // A lambda stays with the method it is written in; its lines tell it from the routes mapped beside it.
        var lambda = From("Api.Flow.InvoiceApi.MapInvoices", "serves_http").Single(e => Target(e) == "POST /api/invoices/wrapped");
        Assert.Matches(@"^\d+-\d+$", (string)lambda.Attrs["body_lines"]!);
        Assert.False(lambda.Attrs.ContainsKey("handler"));
    }

    [Fact]
    public void A_route_whose_lambda_hands_over_to_one_method_is_answered_by_that_method()
    {
        var route = From("Api.Flow.InvoiceApi.MapInvoices", "serves_http").Single(e => Target(e) == "DELETE /api/invoices/{}");
        Assert.Equal("Api.Flow.InvoiceApi.Strike", repo.Facts.Entities[(string)route.Attrs["handler"]!].Name);
        Assert.Contains("served by InvoiceApi.Strike", Ask("find", "DELETE api/invoices", "--kind", "route", "--in", repo.Root).Out);
        var flow = Ask("flow", "DELETE /api/invoices/{id}", "--in", repo.Root).Out;
        Assert.Contains("is served by InvoiceApi.Strike in Api", flow);
        Assert.Contains("mapped in InvoiceApi.MapInvoices", flow);
        Assert.Contains("answers DELETE /api/invoices/{}", Ask("flow", "Api.Flow.InvoiceApi.Strike", "--in", repo.Root).Out);
        Assert.Contains("InvoiceApi.Strike", Page("boundary.md"));
    }

    [Fact]
    public void An_overload_is_picked_by_what_it_takes()
    {
        var (code, text, _) = Ask("code", "Till.Ask(string, int)", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.Contains("* count", text);
        Assert.DoesNotContain("* count", Ask("code", "Till.Ask(String)", "--in", repo.Root).Out);
        var both = Ask("code", "Till.Ask", "--in", repo.Root);
        Assert.Equal(2, both.Code);
        Assert.Contains("Till.Ask(String, Int32)", both.Err);
    }

    [Fact]
    public void A_kind_or_a_part_that_is_not_there_is_said_not_answered_with_nothing()
    {
        var (code, _, err) = Ask("find", "invoices", "--kind", "bogus", "--in", repo.Root);
        Assert.Equal(1, code);
        Assert.Contains("The kinds here:", err);
        Assert.Contains("http_route", err);
        var part = Ask("show", "Shop.Core.MemoryOrderStore.Save", "--only", "nonsense", "--in", repo.Root).Out;
        Assert.Contains("has no part called \"nonsense\". Its parts:", part);
        Assert.Contains("called by", part);
        // A route is in a project when something of the project serves or calls it.
        Assert.Contains("POST /api/invoices", Ask("find", "invoices", "--kind", "route", "--project", "Api", "--in", repo.Root).Out);
        Assert.DoesNotContain("POST /api/invoices", Ask("find", "invoices", "--kind", "route", "--project", "Shop.Core", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_request_sent_to_a_mediator_leads_to_its_handler()
    {
        var call = Assert.Single(From("Api.Flow.InvoiceApi.PlaceAsync", "calls"), e => Target(e) == "Api.Flow.PlaceInvoiceHandler.Handle");
        Assert.Equal("inferred", call.Provenance);
        Assert.Equal("MediatR: PlaceInvoiceHandler handles PlaceInvoice", call.Attrs["via"]);
        // A request wrapped in another: the wrapper's handler is generic and sends on what it was closed with.
        Assert.Equal(["Api.Flow.PlaceInvoiceHandler.Handle", "Api.Flow.WrappedHandler<T>.Handle"],
                     From("Api.Flow.InvoiceApi.MapInvoices", "calls").Where(e => e.Provenance == "inferred").Select(Target).Order(StringComparer.Ordinal).ToList());
        // A notification nobody sends by its own type: where it is created stands for where it is sent.
        var created = Assert.Single(From("Api.Flow.PlaceInvoiceHandler.Handle", "calls"), e => Target(e) == "Api.Flow.InvoicePlacedHandler.Handle");
        Assert.Contains("which is created here", (string)created.Attrs["via"]!);
    }

    // ---------------------------------------------------------------- asking by what is wanted

    [Fact]
    public void Find_goes_by_what_a_thing_does()
    {
        // Nothing is called "place invoice": the method that serves the route is, in other words.
        var lines = Ask("find", "place", "invoice", "--in", repo.Root).Out.Split('\n');
        Assert.Contains("match \"place invoice\"", lines[0]);
        Assert.StartsWith("method       Api.Flow.InvoiceApi.PlaceAsync (src/Api/Flow.cs:", lines[1]);
        Assert.Contains("serves POST /api/invoices", lines[2]);
        // Words from the comment above a class find it.
        Assert.Contains("Api.Flow.PlaceInvoiceHandler", Ask("find", "tells the rest of the system", "--in", repo.Root).Out);
        // The application comes before its tests, and what matches nothing says so.
        Assert.Equal("Nothing in the context matches \"zebra crossing\".", Ask("find", "zebra", "crossing", "--in", repo.Root).Out.Trim());
    }

    [Fact]
    public void Brief_gives_what_is_written_about_who_may_send_a_route_and_what_it_deletes()
    {
        var members = Ask("brief", "DELETE /api/members/{}", "--in", repo.Root).Out;
        Assert.StartsWith("http_route DELETE /api/members/{}", members);
        // The guard is put on what the mapping helper returns, in another method: it is on the line of the route.
        Assert.Matches(@"serves_http DELETE /api/members/\{\} \([^\n]*checks RequireAuthorization\(""Staff""\)", members);
        Assert.Matches(@":\d+ writes_table customers \(delete\)", members);
        // A request as it is sent finds the route it fits.
        Assert.StartsWith("http_route DELETE /api/members/{}", Ask("brief", "DELETE /api/members/12", "--in", repo.Root).Out);
        var vault = Ask("brief", "DELETE /api/vault/{}", "--in", repo.Root).Out;
        Assert.Matches(@"VaultController annotated_with Authorization\.AuthorizeAttribute \(Authorize\(Roles = ""Admin""\)\)  src/Api/Briefed\.cs:\d+", vault);
        Assert.DoesNotContain("AllowAnonymous", vault);
        // What the method says for itself is given beside what its class says: neither is weighed against the other.
        var status = Ask("brief", "GET /api/vault/status", "--in", repo.Root).Out;
        Assert.Matches(@"VaultController\.Status annotated_with Authorization\.AllowAnonymousAttribute \(AllowAnonymous\)  src/Api/Briefed\.cs:\d+", status);
        Assert.Contains("Authorize(Roles = \"Admin\")", status);
        Assert.DoesNotContain("Invoices", members);
    }

    [Fact]
    public void A_generic_repository_runs_the_procedure_named_after_its_type()
    {
        // ISecretRepository is IRepository<Secret, Guid>: Repository<T, TId>.DeleteAsync runs [dbo].[{typeof(T).Name}_DeleteById].
        var forget = Assert.Single(From("Api.Vault.SecretService.Forget", "calls_procedure"));
        Assert.Equal("Secret_DeleteById", Target(forget));
        Assert.Equal("Secret", forget.Attrs["named_after"]);
        Assert.Contains(From("Secret_DeleteById", "writes_table"), e => Target(e) == "Secret");
        // Draft_DeleteById has no .sql file: no procedure is made up for it.
        Assert.Empty(From("Api.Vault.SecretService.Discard", "calls_procedure"));
        Assert.DoesNotContain(repo.Facts.Entities.Values, e => e.Name == "Draft_DeleteById");
    }

    [Fact]
    public void Brief_gives_the_messages_a_route_publishes_and_the_code_that_takes_them_up()
    {
        var (code, text, _) = Ask("brief", "POST /api/invoices", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.StartsWith("http_route POST /api/invoices\n", text);
        Assert.Matches(@":\d+ publishes Flow\.InvoiceSaved \(sends Id\)  \[via MassTransit\]", text);
        Assert.Matches(@":\d+  InvoiceSavedConsumer\.Consume consumes Flow\.InvoiceSaved", text);
        Assert.Matches(@":\d+ writes_table Invoices \(insert\)", text);
        // The same as JSON: the replies of slice and impact, and the commands that give each.
        var json = System.Text.Json.JsonDocument.Parse(Ask("brief", "POST /api/invoices", "--json", "--in", repo.Root).Out).RootElement;
        Assert.Equal("http_route", json.GetProperty("about").GetProperty("kind").GetString());
        Assert.Contains(json.GetProperty("does").GetProperty("items").EnumerateArray(), i => i.GetProperty("rel").GetString() == "publishes");
        Assert.StartsWith("contexus retrieve impact entity=e:", json.GetProperty("from").GetProperty("depends_on_it").GetString());
        // A table does nothing itself: what is one step from it, and what depends on it.
        var table = Ask("brief", "customers", "--kind", "db_table", "--in", repo.Root);
        Assert.Equal(0, table.Code);
        Assert.StartsWith("db_table customers\n", table.Out);
        Assert.Matches(@"Members\.Remove writes_table customers \(delete\)  src/Api/Briefed\.cs:\d+", table.Out);
    }

    [Fact]
    public void Flow_says_what_happens_behind_a_route()
    {
        var (code, text, _) = Ask("flow", "POST /api/invoices", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.StartsWith("POST /api/invoices is served by InvoiceApi.PlaceAsync in Api (src/Api/Flow.cs:", text);
        Assert.Contains("writes the table Invoices: Billing.Add (src/Api/Data.cs:", text);
        Assert.Contains("publishes InvoiceSaved: PlaceInvoiceHandler.Handle (src/Api/Flow.cs:", text);
        // What picks the message up is the next stage, with what it does.
        Assert.Contains("InvoiceSaved is handled in Api by InvoiceSavedConsumer.Consume (src/Api/Flow.cs:", text);
        Assert.Contains("calls Ledger.Note", text);
        Assert.Contains("worked out", text);
        // The methods on the path are there when asked for, and not before.
        Assert.DoesNotContain("every method on the path:", text);
        Assert.Contains("PlaceInvoiceHandler.Handle (src/Api/Flow.cs:", Ask("flow", "POST /api/invoices", "--steps", "--in", repo.Root).Out);
        // The other route of the same method does not borrow this one's lines.
        Assert.Contains("POST /api/invoices/wrapped is served by InvoiceApi.MapInvoices", Ask("flow", "POST /api/invoices/wrapped", "--in", repo.Root).Out);
        // A table does nothing by itself.
        Assert.Equal(2, Ask("flow", "customers", "--kind", "db_table", "--in", repo.Root).Code);
    }

    [Fact]
    public void Callers_lists_who_calls_and_where_from()
    {
        var (code, text, _) = Ask("callers", "Api.Data.Billing.Add", "--up", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.Contains("Billing.Add (src/Api/Data.cs:", text.Split('\n')[0]);
        Assert.Contains("  PlaceInvoiceHandler.Handle  (Flow.cs:", text);
        Assert.Contains("POST /api/invoices → InvoiceApi.PlaceAsync → PlaceInvoiceHandler.Handle → Billing.Add", text);
        // A class's method is called by whoever calls the interface member it stands behind.
        var through = Ask("callers", "Shop.Core.MemoryOrderStore.Save", "--in", repo.Root).Out;
        Assert.Contains("through IOrderStore.Save", through);
        Assert.Contains("OrderService.Place  (Orders.cs:41)", through);
    }

    [Fact]
    public void A_repository_of_an_entity_reads_and_writes_its_table()
    {
        var text = Ask("show", "Api.Data.Ledgers.Post", "--in", repo.Root).Out;
        Assert.Contains("Invoices", text);
        Assert.Contains("the repository call IRepository<Invoice>.Add", text);
        Assert.Contains("reads", Ask("show", "Api.Data.Ledgers.Get", "--only", "tables", "--in", repo.Root).Out + Ask("show", "Api.Data.Ledgers.Get", "--in", repo.Root).Out);
        // A repository of something that has no table says nothing about tables.
        Assert.DoesNotContain("repository call", Ask("show", "Api.Data.Ledgers.Keep", "--in", repo.Root).Out);
        // Only the method's name says it adds: brief gives the write as inferred, with the rule and the call it was inferred from.
        var brief = Ask("brief", "Api.Data.Ledgers.Post", "--in", repo.Root).Out;
        Assert.Contains(":44 writes_table Invoices (insert)  [inferred by ef.repository-call: the repository call IRepository<Invoice>.Add]", brief);
    }

    [Fact]
    public void A_page_is_the_way_in_to_what_its_handlers_call()
    {
        var text = Ask("callers", "Api.Data.Ledgers.Post", "--up", "--in", repo.Root).Out;
        Assert.Contains("DetailModel.OnPostPay", text);
        Assert.Contains("POST /invoices/detail/{} → DetailModel.OnPostPay → Ledgers.Post", text);
        // The flow behind the page's handler names the table.
        Assert.Contains("writes the table Invoices: Ledgers.Post", Ask("flow", "Api.Pages.DetailModel.OnPostPay", "--in", repo.Root).Out);
    }

    [Fact]
    public void Code_prints_the_lines_of_one_method()
    {
        var (code, text, _) = Ask("code", "Api.Data.Ledgers.Get", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.StartsWith("method Ledgers.Get (src/Api/Data.cs:", text);
        Assert.Contains("id > 0 ? invoices.Find(id) : null", text);
        Assert.DoesNotContain("public void Keep", text);
        // A route has no lines of its own.
        Assert.Equal(1, Ask("code", "POST /api/invoices", "--in", repo.Root).Code);
        // The kinds as people say them.
        Assert.Contains("http_route", Ask("find", "invoices", "--kind", "route", "--in", repo.Root).Out);
    }

    [Fact]
    public void Code_is_printed_with_written_out_secrets_masked_and_nothing_else_touched()
    {
        Assert.Equal("    public const string JWT_SECRET_KEY = \"[masked]\";", global::Ctx.Words.MaskCode("    public const string JWT_SECRET_KEY = \"SecretKeyOfDoomThatMustBeAMinimumNumberOfBytes\";"));
        // An expression is not a value: the words of the code stay as they are.
        var line = "var credential = new ChainedTokenCredential(new AzureDeveloperCliCredential());";
        Assert.Equal(line, global::Ctx.Words.MaskCode(line));
        var keyed = "var connectionString = builder.Configuration[builder.Configuration[\"SQL_CONNECTION_STRING_KEY\"] ?? \"\"];";
        Assert.Equal(keyed, global::Ctx.Words.MaskCode(keyed));
    }

    [Fact]
    public void Show_prints_only_the_part_asked_for()
    {
        var text = Ask("show", "Shop.Core.MemoryOrderStore.Save", "--only", "called by", "--in", repo.Root).Out;
        Assert.Contains("called by (", text);
        Assert.Contains("[through Shop.Core.IOrderStore.Save]", text);
        Assert.DoesNotContain("implements (", text);
        Assert.DoesNotContain("accessibility:", text);
    }

    [Fact]
    public void A_page_per_type_is_written_only_when_asked_for()
    {
        // The read of the fixture asked for a page per type; a read that does not ask writes none.
        Assert.True(Directory.Exists(Path.Combine(repo.Root, ".ctx", "specs", "types")));
        var dir = Path.Combine(Path.GetTempPath(), "ctx-pages-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(Path.Combine(dir, "Core"));
            File.WriteAllText(Path.Combine(dir, "Core", "Core.csproj"), """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>""");
            File.WriteAllText(Path.Combine(dir, "Core", "Store.cs"), "namespace Shop.Core { public class MemoryOrderStore { public void Save() { } } }");
            var read = Tool.Run("index", dir, "--force");
            Assert.True(read.Code == 0, read.Out + read.Err);
            Assert.False(Directory.Exists(Path.Combine(dir, ".ctx", "specs", "types")));
            // The project page says what each type is, so the map is still there.
            Assert.Contains("| `MemoryOrderStore` | class |", File.ReadAllText(Path.Combine(dir, ".ctx", "specs", "projects", "Core.md")));
            Assert.Contains("`contexus flow <route or name>`", File.ReadAllText(Path.Combine(dir, ".ctx", "README.md")));
        }
        finally { Directory.Delete(dir, recursive: true); }
    }

    // ---------------------------------------------------------------- what 0.6.0 added

    [Fact]
    public void A_table_saved_with_its_parent_is_named()
    {
        var held = Assert.Single(From("Api.Later.Customers.Join", "writes_table"), e => Target(e) == "Invoices");
        Assert.Equal("inferred", held.Provenance);
        // The reader does not see the list filled here, so the rule gives it as possible, and names itself.
        Assert.Equal("saved together with customers if Customer.Invoices holds rows: the reader did not see where the row is filled", held.Attrs["via"]);
        Assert.Equal("ef.saved-with-parent", held.Attrs["rule"]);
        Assert.Equal(true, held.Attrs["possible"]);
        Assert.Contains("writes the table Invoices (saved together with customers): Customers.Join", Ask("flow", "Api.Later.Customers.Join", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_gRPC_call_leads_to_the_method_that_answers_it()
    {
        Assert.Contains("shop.Stock/Reserve", From("Api.Later.Shelf.Hold", "calls_grpc").Select(Target));
        Assert.Contains("shop.Stock/Reserve", From("Api.Later.StockService.Reserve", "serves_grpc").Select(Target));
        var up = Ask("callers", "Api.Later.StockService.Reserve", "--up", "--in", repo.Root).Out;
        Assert.Contains("Shelf.Hold → gRPC call shop.Stock/Reserve → StockService.Reserve", up);
        Assert.Contains("is answered in Api by StockService.Reserve", Ask("flow", "Api.Later.Shelf.Hold", "--in", repo.Root).Out);
        // The file that other repositories are matched on names the service, not each of its calls.
        Assert.DoesNotContain("shop.Stock/Reserve", Page("boundary.json"));
    }

    [Fact]
    public void An_event_of_a_control_is_a_way_in()
    {
        var run = Assert.Single(From("Api.Later.Shelf.OnTick", "handles_event"));
        Assert.Equal("_timer.Elapsed (Timer event)", Target(run));
        Assert.Contains("event _timer.Elapsed (Timer event) → Shelf.OnTick → Shelf.Hold", Ask("callers", "Api.Later.Shelf.Hold", "--up", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_view_component_a_layout_and_a_form_are_tied_to_the_code()
    {
        var up = Ask("callers", "Api.Later.CartViewComponent.Invoke", "--up", "--in", repo.Root).Out;
        Assert.Contains("src/Api/Views/Shared/_Frame.cshtml → CartViewComponent.Invoke", up);
        Assert.Contains("src/Api/Views/_ViewStart.cshtml (sets the layout of every page under src/Api/Views/) → src/Api/Views/Shared/_Frame.cshtml → CartViewComponent.Invoke", up);
        Assert.Contains("src/Api/Views/Shared/Components/Cart/Default.cshtml", From("Api.Later.CartViewComponent.Invoke", "renders").Select(Target));
        // A form in a shared view that posts to a page: the handler it reaches.
        var link = Assert.Single(From("src/Api/Views/Shared/_Frame.cshtml", "links_to"));
        Assert.Equal("Api.Pages.DetailModel.OnPostPay", Target(link));
        Assert.Equal("posts to the page src/Api/Pages/Invoices/Detail.cshtml, handler Pay", link.Attrs["via"]);
        // And said as what sends that handler's request.
        var pay = System.Text.RegularExpressions.Regex.Replace(Ask("brief", "POST /Invoices/Detail/Pay", "--in", repo.Root).Out, @"\s+", " ");
        Assert.Contains("pages and forms that send it (1) src/Api/Views/Shared/_Frame.cshtml links_to DetailModel.OnPostPay src/Api/Views/Shared/_Frame.cshtml:2 [inferred: posts to the page src/Api/Pages/Invoices/Detail.cshtml, handler Pay]", pay);
        // A type from a package that a component asks for is named, though it has no page of its own.
        // With the name the component gives it, as in "@inject NavigationManager Nav".
        Assert.Equal(["Microsoft.AspNetCore.Components.NavigationManager Nav"], Strings(repo.Facts.Entities["view:src/Api/Components/Counter.razor"].Attrs["injects_from_packages"]));
    }

    [Fact]
    public void A_controller_without_route_attributes_answers_to_the_route_table()
    {
        List<string> Keys(string member) => From(member, "serves_http").Select(Target).Order(StringComparer.Ordinal).ToList();
        Assert.Equal(["ANY /", "ANY /shelf", "ANY /shelf/index", "ANY /shelf/index/{}"], Keys("Api.Later.ShelfController.Index"));
        Assert.Equal(["ANY /shelf/pick", "ANY /shelf/pick/{}"], Keys("Api.Later.ShelfController.Pick"));
        Assert.All(From("Api.Later.ShelfController.Pick", "serves_http"), e => Assert.Equal("MVC controller, address from the route table (route \"default\": {controller=Shelf}/{action=Index}/{id?})", e.Attrs["via"]));
    }

    [Fact]
    public void A_registration_says_the_condition_it_sits_under()
    {
        Assert.Equal("if (cloud)", Assert.Single(From("Api.Later.Customers", "registered_as")).Attrs["when"]);
        Assert.Equal("when not (cloud)", Assert.Single(From("Api.Later.CartViewComponent", "registered_as")).Attrs["when"]);
        Assert.Contains("[if (cloud)]", Ask("show", "Api.Later.Customers", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_migration_says_the_columns_keys_and_indexes()
    {
        var steps = From("Api.Later.AddShelves.Up", "migrates").OrderBy(e => e.Line).ToList();
        Assert.Equal(["column Id: int, required", "column Label: nvarchar(40), max 40, null allowed"], Strings(steps[0].Attrs["detail"]));
        Assert.Equal(["index IX_shelves_Label on Label, unique"], Strings(steps[1].Attrs["detail"]));
    }

    [Fact]
    public void Reads_the_files_that_set_things_for_every_project()
    {
        var sdk = repo.Facts.Entities["infra:build:tools/global.json"];
        Assert.Equal("8.0.100", sdk.Attrs["sdk_version"]);
        Assert.Equal("latestFeature", sdk.Attrs["sdk_roll_forward"]);
        Assert.Equal(["Serilog 3.1.0"], Strings(repo.Facts.Entities["infra:build:tools/Directory.Packages.props"].Attrs["packages"]));
        Assert.Equal("src/Api", repo.Facts.Entities["infra:compose:docker-compose.yml#api"].Attrs["build_context"]);
        Assert.Equal(["ubuntu-latest"], Strings(repo.Facts.Entities["infra:pipeline:.github/workflows/ci.yml"].Attrs["runs_on"]));
        // A generic base says of what it is one.
        Assert.Contains(repo.Facts.Edges.Values, e => e.Rel == "inherits" && repo.Facts.Entities[e.Src].Name == "Api.Later.Stock.StockClient" && e.Attrs.TryGetValue("type_arguments", out var of) && Strings(of) is [var one] && one.EndsWith("StockClient"));
    }

    // ---------------------------------------------------------------- what 0.7.0 added

    [Fact]
    public void A_row_that_is_changed_and_saved_is_a_write_to_its_table()
    {
        var write = Assert.Single(From("Api.Seven.Renames.Rename", "writes_table"));
        Assert.Equal("customers", Target(write));
        Assert.Equal("inferred", write.Provenance);
        Assert.Equal("a row is changed here (Name) and saved in the same method", write.Attrs["via"]);
        // Changed but never saved: no write.
        Assert.Empty(From("Api.Seven.Renames.Look", "writes_table"));
    }

    [Fact]
    public void An_event_of_the_repository_leads_from_where_it_is_raised_to_its_handler()
    {
        var call = Assert.Single(From("Api.Seven.Bell.Press", "calls"), e => Target(e) == "Api.Seven.Porter.Answer");
        Assert.Equal("inferred", call.Provenance);
        Assert.StartsWith("the event Rung, which this method is subscribed to at src/Api/Seven.cs:", (string)call.Attrs["via"]!);
        Assert.Contains("writes the table customers: Renames.Rename", Ask("flow", "Api.Seven.Bell.Press", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_WCF_call_leads_to_the_method_that_answers_it()
    {
        Assert.Contains("IPricing/Quote", From("Api.Seven.PricingClient.Quote", "calls_wcf").Select(Target));
        Assert.Contains("IPricing/Quote", From("Api.Seven.PricingService.Quote", "serves_wcf").Select(Target));
        Assert.Contains("IPricing/Quote is answered in Api by PricingService.Quote", Ask("flow", "Api.Seven.PricingClient.Quote", "--in", repo.Root).Out);
        var up = Ask("callers", "Api.Seven.PricingService.Quote", "--up", "--in", repo.Root).Out;
        // The code on the other side of the wire is reached; the call itself is a step, not a way in of its own.
        Assert.Contains("Till.Ask", up);
        Assert.DoesNotContain("WCF call IPricing/Quote → PricingService.Quote", up);
        // Two callers that print alike are told apart by what they take.
        var callers = Ask("callers", "Api.Seven.PricingClient.Quote", "--in", repo.Root).Out;
        Assert.Contains("Till.Ask(String)", callers);
        Assert.Contains("Till.Ask(String, Int32)", callers);
    }

    [Fact]
    public void A_long_list_of_callers_comes_in_pages_that_say_what_is_left()
    {
        // One caller a page: each page says where it is and how to get the next, and --limit 0 gives all of it.
        var first = Ask("callers", "Api.Seven.PricingClient.Quote", "--limit", "1", "--in", repo.Root).Out;
        var second = Ask("callers", "Api.Seven.PricingClient.Quote", "--limit", "1", "--page", "2", "--in", repo.Root).Out;
        Assert.Contains("Page 1 of 2: calls 1 to 1 of 2.", first);
        Assert.Contains("--limit 1 --page 2 (--limit 0 for all).", first);
        Assert.Contains("By project: Api 2.", first);
        Assert.Contains("Page 2 of 2: calls 2 to 2 of 2.", second);
        Assert.DoesNotContain("Next:", second);
        foreach (var caller in new[] { "Till.Ask(String)  (", "Till.Ask(String, Int32)  (" })
            Assert.True(first.Contains(caller) ^ second.Contains(caller), caller + "\n" + first + "\n" + second);

        var page = System.Text.Json.JsonDocument.Parse(Ask("callers", "Api.Seven.PricingClient.Quote", "--limit", "1", "--json", "--in", repo.Root).Out).RootElement;
        Assert.Equal(2, page.GetProperty("pages").GetInt32());
        Assert.Equal(1, page.GetProperty("called_by").GetArrayLength());
        Assert.Equal(2, page.GetProperty("by_project").GetProperty("Api").GetInt32());
        Assert.EndsWith("--limit 1 --page 2 --json", page.GetProperty("next").GetString());
        var all = System.Text.Json.JsonDocument.Parse(Ask("callers", "Api.Seven.PricingClient.Quote", "--limit", "0", "--json", "--in", repo.Root).Out).RootElement;
        Assert.Equal(2, all.GetProperty("called_by").GetArrayLength());
        Assert.False(all.TryGetProperty("next", out _));

        Assert.Equal(1, Ask("callers", "Api.Seven.PricingClient.Quote", "--page", "0", "--in", repo.Root).Code);
        Assert.Equal(1, Ask("find", "Quote", "--page", "2", "--in", repo.Root).Code);
    }

    [Fact]
    public void Show_says_what_a_fact_holds_beyond_the_names()
    {
        Assert.Contains("[scoped]", Ask("show", "Api.Later.Customers", "--only", "registered", "--in", repo.Root).Out);
        Assert.Contains("DbSet<Customer>", Ask("show", "Api.Data.ShopContext", "--only", "members", "--in", repo.Root).Out);
        var migration = Ask("show", "Api.Later.AddShelves.Up", "--in", repo.Root).Out;
        Assert.Contains("column Label: nvarchar(40), max 40, null allowed", migration);
        Assert.Contains("index IX_shelves_Label on Label, unique", migration);
    }

    [Fact]
    public void A_name_can_be_a_file_and_can_be_narrowed_to_a_project()
    {
        Assert.StartsWith("pipeline", Ask("show", ".github/workflows/ci.yml", "--in", repo.Root).Out);
        Assert.Equal(1, Ask("show", "No.Such.Thing", "--project", "Api", "--in", repo.Root).Code);
        var (code, shown, _) = Ask("show", "Api.Seven.Renames", "--project", "src/Api", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.StartsWith("class Api.Seven.Renames", shown);
        Assert.Equal(1, Ask("show", "Api.Seven.Renames", "--project", "Billing", "--in", repo.Root).Code);
        // A wrong column in a query is answered with the columns there are.
        Assert.Contains("entities: id, kind, name, file, line_start", Ask("sql", "select line from entities", "--in", repo.Root).Err);
    }

    // ---------------------------------------------------------------- what 0.7.1 added

    [Fact]
    public void A_pipeline_behaviour_runs_around_the_requests_it_is_for()
    {
        var around = Assert.Single(From("Api.SevenOne.Refunds.Ask", "calls"), e => Target(e) == "Api.SevenOne.AuditBehavior<TRequest, TResponse>.Handle");
        Assert.Equal("inferred", around.Provenance);
        Assert.Equal("MediatR: the pipeline behaviour AuditBehavior runs around every request sent, Refund here", around.Attrs["via"]);
        // Its TRequest has to be an IAudited: an invoice is not.
        Assert.DoesNotContain(From("Api.Flow.InvoiceApi.PlaceAsync", "calls"), e => Target(e).Contains("AuditBehavior"));
        // A generic class is named without what it takes.
        Assert.Equal(0, Ask("code", "AuditBehavior.Handle", "--in", repo.Root).Code);
    }

    [Fact]
    public void A_route_says_its_API_version_and_the_method_its_lambda_hands_over_to()
    {
        var mapped = From("Api.SevenOne.NoteApi.MapNotes", "serves_http");
        var post = mapped.Single(e => Target(e) == "POST /api/notes");
        Assert.Equal("1.0", post.Attrs["api_version"]);
        Assert.Equal("Api.SevenOne.Notebook.Add", repo.Facts.Entities[(string)post.Attrs["handler"]!].Name);
        // A lambda that does more than hand the request over is answered where it is written.
        Assert.False(mapped.Single(e => Target(e) == "GET /api/notes/{}").Attrs.ContainsKey("handler"));
        Assert.Equal("2.0", Assert.Single(From("Api.SevenOne.NotesController.Add", "serves_http")).Attrs["api_version"]);
        var flow = Ask("flow", "POST /api/notes", "--in", repo.Root).Out;
        Assert.Contains("POST /api/notes (API version 2.0) is served by NotesController.Add in Api", flow);
        Assert.Contains("POST /api/notes (API version 1.0) is served by Notebook.Add in Api", flow);
        // Under the class: the member each route is answered by.
        var routes = Ask("show", "Api.Flow.InvoiceApi", "--only", "routes", "--in", repo.Root).Out;
        Assert.Contains("its methods answer (3):", routes);
        Assert.Contains(routes.Split('\n'), l => l.Contains("DELETE /api/invoices/{}") && l.Contains("[written DELETE /api/invoices/{id:int}]") && l.EndsWith("[by InvoiceApi.Strike]"));
        Assert.Contains("[answered by Notebook.Add; API version 1.0]", Ask("show", "Api.SevenOne.NoteApi", "--only", "routes", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_call_inside_the_lambda_of_one_route_leads_up_to_that_route_only()
    {
        var find = Ask("callers", "Api.SevenOne.NoteCache.Find", "--up", "--in", repo.Root).Out;
        Assert.Contains("GET /api/notes/{} → NoteApi.MapNotes → NoteCache.Find", find);
        Assert.Contains("POST /api/notes → Notebook.Add → NoteCache.Find", find);
        var keep = Ask("callers", "Api.SevenOne.NoteCache.Keep", "--up", "--in", repo.Root).Out;
        Assert.DoesNotContain("GET /api/notes/{}", keep);
        // What the host runs by itself and what the program starts with are ways in too.
        Assert.Contains("background service Sweeper.ExecuteAsync → NoteCache.Keep", keep);
        Assert.Contains("start-up Program.<Main>$ → OrderService.Place", Ask("callers", "Shop.Core.OrderService.Place", "--up", "--in", repo.Root).Out);
    }

    [Fact]
    public void An_exception_is_followed_to_the_code_that_turns_it_into_a_response()
    {
        Assert.Equal("Api.SevenOne.DuplicateNoteException", Target(Assert.Single(From("Api.SevenOne.Notebook.Add", "throws"))));
        var handled = Assert.Single(From("Api.SevenOne.ErrorMiddleware.InvokeAsync", "handles_exception"));
        Assert.Equal("middleware", handled.Attrs["via"]);
        Assert.Equal("409", handled.Attrs["status"]);
        Assert.Contains("throws DuplicateNoteException (turned into a response by ErrorMiddleware.InvokeAsync, middleware, 409): Notebook.Add", Ask("flow", "POST /api/notes", "--in", repo.Root).Out);
        Assert.Contains("[middleware, answers 409]", Ask("show", "Api.SevenOne.DuplicateNoteException", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_cache_key_ties_the_code_that_writes_it_to_the_code_that_reads_it()
    {
        Assert.Equal("memory", repo.One("cache_key", "note-{}").Attrs["store"]);
        Assert.Equal(["note-{}"], From("Api.SevenOne.NoteCache.Keep", "writes_cache").Select(Target));
        Assert.Equal(["note-{}"], From("Api.SevenOne.NoteCache.Find", "reads_cache").Select(Target));
        Assert.Contains("writes the cache key note-{} (memory cache; read by NoteCache.Find): NoteCache.Keep", Ask("flow", "POST /api/notes", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_setting_read_through_an_options_class_is_a_read_of_that_setting()
    {
        var read = Assert.Single(From("Api.Wiring.Auditor.Send", "reads_config"), e => Target(e) == "Queues:Audit");
        Assert.Equal("inferred", read.Provenance);
        Assert.StartsWith("through the options class QueueOptions, filled from Queues (src/Api/Wiring.cs:", (string)read.Attrs["via"]!);
    }

    [Fact]
    public void Infrastructure_and_pages_are_found_by_what_they_say()
    {
        var release = repo.Facts.Entities["infra:pipeline:.github/workflows/release.yml"];
        Assert.Equal(["Install the SDK", "Publish the shop"], Strings(release.Attrs["steps"]));
        Assert.Equal(["9.0.x"], Strings(release.Attrs["dotnet_sdk"]));
        Assert.Contains("pipeline     release", Ask("find", "publish", "the", "shop", "--in", repo.Root).Out);
        Assert.StartsWith("compose_service", Ask("find", "docker", "compose", "service", "--in", repo.Root).Out.Split('\n')[1]);
        // A page: the words it shows, and the type inside the list its model is.
        var model = Assert.Single(From("src/Api/Views/Home/List.cshtml", "uses_model"));
        Assert.Equal("Api.Data.Invoice", Target(model));
        Assert.Equal("IEnumerable<Api.Data.Invoice>", model.Attrs["as"]);
        Assert.Contains("src/Api/Views/Home/List.cshtml", Ask("find", "remind", "everyone", "--in", repo.Root).Out);
        Assert.Equal("Mailer", Assert.Single(From("src/Api/Components/Counter.razor", "injects")).Attrs["as"]);
    }

    [Fact]
    public void An_app_host_says_which_server_a_database_is_on()
    {
        Assert.Equal("notes-server", Target(Assert.Single(From("notesdb", "hosted_by"))));
        Assert.Contains("is on the server (1):", Ask("show", "notesdb", "--in", repo.Root).Out);
    }

    [Fact]
    public void Where_a_WCF_service_and_an_event_are_is_their_own()
    {
        Assert.Equal("src/Api/Seven.cs", repo.One("wcf_service", "IPricing").File);
        // An event is the event of the method that subscribes to it, in its project.
        Assert.Equal("ui:event:Api/Api.Later.Shelf.Start:_timer.Elapsed", Assert.Single(From("Api.Later.Shelf.OnTick", "handles_event")).Dst);
    }

    [Fact]
    public void Answers_name_what_could_be_meant_by_a_name()
    {
        // A flow that names a method another one shares the name of gives its id.
        var steps = Ask("flow", "POST /api/notes", "--steps", "--in", repo.Root).Out;
        Assert.Contains("Names above that something else has too, by id (code, show and callers take the id):", steps);
        Assert.Contains("  Ledger.Note in Api: dotnet:method:Api/Api.SevenOne.Ledger.Note(System.Int32)", steps);
        // A line the reader could not resolve that names the method: said, as a place to look.
        Assert.Contains("Lines that name Twice( that the reader could not resolve, so they may call it too: src/Broken/Widget.cs:17", Ask("callers", "Broken.Helper.Twice", "--in", repo.Root).Out);
        // Two projects of one name: the project file picks one.
        var (code, book, _) = Ask("show", "Ledger.Book", "--project", "v1/Ledger/Ledger.csproj", "--in", repo.Root);
        Assert.Equal(0, code);
        Assert.StartsWith("class Ledger.Book (v1/Ledger/Book.cs:3)", book);
        var both = Ask("show", "Ledger.Book", "--project", "Ledger", "--in", repo.Root);
        Assert.Equal(2, both.Code);
        Assert.Contains("--project Ledger names 2 projects. For one of them, give its folder or project file: v1/Ledger/Ledger.csproj, v2/Ledger/Ledger.csproj", both.Err);
        // A route with and without its last part, answered by the same code: one line.
        var shelf = Ask("find", "shelf", "--kind", "route", "--in", repo.Root).Out;
        Assert.Contains("http_route   ANY /shelf/pick[/{}]", shelf);
        Assert.DoesNotContain("ANY /shelf/pick/{}", shelf);
    }

    [Fact]
    public void Code_and_sql_print_part_of_what_is_long()
    {
        var part = Ask("code", "Api.SevenOne.Notebook.Add", "--lines", "62-63", "--in", repo.Root).Out;
        Assert.StartsWith("method Notebook.Add (src/Api/SevenOne.cs:62-63)", part);
        Assert.Contains("throw new DuplicateNoteException()", part);
        Assert.DoesNotContain("public int Add", part);
        var about = Ask("code", "Api.SevenOne.Notebook.Add", "--about", "duplicate", "--in", repo.Root).Out;
        Assert.Contains("throw new DuplicateNoteException()", about);
        Assert.DoesNotContain("return id;", about);
        Assert.Equal(1, Ask("show", "Api.SevenOne.Notebook.Add", "--lines", "1-2", "--in", repo.Root).Code);
        var cut = Ask("sql", "select group_concat(name) from entities", "--in", repo.Root).Out;
        Assert.Contains("more characters]", cut);
        Assert.Contains("(long cells were cut at 300 characters: --json gives them whole", cut);
    }

    // ---------------------------------------------------------------- what 0.7.2 fixed

    [Fact]
    public void An_options_class_is_filled_by_the_binding_of_the_application_it_runs_in()
    {
        // Billing binds it in its own code: its reader is filled from there.
        var billing = Assert.Single(From("Billing.Pricing.Where", "reads_config"));
        Assert.Equal("Shop:Url", Target(billing));
        Assert.StartsWith("through the options class ShopOptions, filled from Shop (src/Billing/Limits.cs:", (string)billing.Attrs["via"]!);
        // A library's reader: from the applications that use the library.
        var library = Assert.Single(From("Shop.Core.Limits.Where", "reads_config"));
        Assert.StartsWith("through the options class ShopOptions, filled from Shop in the applications that use this project (Billing at src/Billing/Limits.cs:", (string)library.Attrs["via"]!);
        // App binds nothing and nothing runs its code: Billing's binding says nothing about it.
        Assert.Empty(From("Shop.App.Report.Run", "reads_config"));
        // A host's own configuration class (Blazor WebAssembly's) is configuration too.
        Assert.Equal(["Admin"], repo.Facts.Edges.Values.Where(e => e.Rel == "binds_config" && repo.Facts.Entities[e.Src].Name == "Billing.AdminOptions").Select(Target).ToList());
    }

    [Fact]
    public void An_exception_is_caught_on_the_way_or_answered_by_its_own_applications_middleware()
    {
        Assert.Contains("throws DuplicateNoteException (caught in Checkout.Pay, src/Api/SevenTwo.cs:12)", Ask("flow", "Api.SevenTwo.Checkout.Pay", "--in", repo.Root).Out);
        Assert.Contains("throws DuplicateNoteException (turned into a response by ErrorMiddleware.InvokeAsync, middleware, 409; thrown again by Checkout.Retry (src/Api/SevenTwo.cs:17))",
                        Ask("flow", "Api.SevenTwo.Checkout.Retry", "--in", repo.Root).Out);
        // Thrown before the try: the catch does not see it.
        Assert.Contains("throws DuplicateNoteException (turned into a response by ErrorMiddleware.InvokeAsync, middleware, 409)", Ask("flow", "Api.SevenTwo.Checkout.Late", "--in", repo.Root).Out);
        // One exception, two applications in one solution: only Billing has the middleware for it.
        Assert.Contains("throws LimitReachedException (turned into a response by LimitMiddleware.InvokeAsync, middleware, 429)", Ask("flow", "Billing.Checks.Run", "--in", repo.Root).Out);
        var app = Ask("flow", "Shop.App.Report.Run", "--in", repo.Root).Out;
        Assert.Contains("throws LimitReachedException", app);
        Assert.DoesNotContain("LimitMiddleware", app);
        // brief: one caught on the way does not stop the work, and is listed as caught.
        var pay = Ask("brief", "Api.SevenTwo.Checkout.Pay", "--in", repo.Root).Out;
        Assert.Contains(":62 throws SevenOne.DuplicateNoteException (when cache.Find(id) != null; caught in Checkout.Pay src/Api/SevenTwo.cs:12)", pay);
        // One caught and thrown again is said as that.
        Assert.Contains("caught in Checkout.Retry src/Api/SevenTwo.cs:17, which throws it again)", Ask("brief", "Api.SevenTwo.Checkout.Retry", "--in", repo.Root).Out);
    }

    [Fact]
    public void A_group_with_two_API_versions_keeps_both()
    {
        var route = Assert.Single(From("Api.SevenTwo.MemoApi.MapMemos", "serves_http"));
        Assert.Equal("1.0, 2.0", route.Attrs["api_version"]);
        Assert.Contains("[API versions 1.0, 2.0]", Ask("show", Target(route), "--in", repo.Root).Out);
    }

    [Fact]
    public void A_class_registered_under_two_conditions_is_two_lines()
    {
        var lines = Ask("show", "Api.SevenTwo.MemoStore", "--only", "registered", "--in", repo.Root).Out.Split('\n').Where(l => l.StartsWith("  Api.SevenTwo.IMemoStore", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, lines.Count);
        Assert.Contains(lines, l => l.Contains("[singleton]") && l.Contains("[if (fast)]"));
        Assert.Contains(lines, l => l.Contains("[scoped]") && l.Contains("not (fast)") && !l.Contains("singleton"));
    }

    [Fact]
    public void A_row_saved_new_and_empty_does_not_write_its_child_table()
    {
        Assert.Equal(["customers"], From("Api.SevenTwo.Signups.Fresh", "writes_table").Select(Target).ToList());
        Assert.Equal(["Invoices", "customers"], From("Api.SevenTwo.Signups.WithInvoice", "writes_table").Select(Target).Order(StringComparer.Ordinal).ToList());
    }
}
