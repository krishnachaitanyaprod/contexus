namespace Ctx.Tests;

// The content of a contract: the fields of what a call sends, of what a route answers and of what the calling code
// reads of an answer. Names only, and only what the code shows; where not all of it is in sight, the list is open.
public sealed partial class LinkTests
{
    [Fact]
    public async Task Reads_the_fields_sent_answered_and_read()
    {
        var dir = Path.Combine(_root, "fields");
        var web = Path.Combine(dir, "Shop");
        Write(web, "Shop.csproj", WebProject);
        Write(web, "Program.cs", """
            using Microsoft.AspNetCore.Http.HttpResults;
            using Shop;
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.MapGet("/health", () => new { status = "ok", Uptime = 1 });
            app.MapGet("/items/{id}", (int id) => id > 0 ? Results.Ok(new Item { Id = id }) : Results.NotFound());
            app.MapPost("/items", Handlers.Create);
            app.MapGet("/typed", Results<Ok<Item>, NotFound> (int id) => TypedResults.NotFound());
            app.Run();
            """);
        Write(web, "Bus.cs", """
            namespace MassTransit { public interface IPublishEndpoint { Task Publish<T>(T message) where T : class; } }
            """);
        Write(web, "Model.cs", """
            using System.Runtime.Serialization;
            using System.Text.Json.Serialization;
            namespace Shop;
            public class Entity { public int Id { get; set; } [JsonIgnore] public string Secret { get; set; } = ""; }
            public class Order : Entity
            {
                public decimal Total { get; set; }
                [JsonPropertyName("customer_id")] public int CustomerId { get; set; }
                public string Note = "";
                public static int Count { get; set; }
                internal int Hidden { get; set; }
            }
            public class Charge
            {
                [JsonPropertyName("amount_cents")] public int Amount { get; set; }
                [DataMember(Name = "currency")] public string Currency { get; set; } = "";
            }
            public record Receipt(int Id, string Status);
            public class Item { public int Id { get; set; } public string Name { get; set; } = ""; }
            public record OrderPlaced(int OrderId, decimal Total);
            public abstract class Shape { public string Kind { get; set; } = ""; }
            public class Wide
            {
                public int A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12, A13, A14, A15, A16, A17, A18, A19, A20, A21,
                           A22, A23, A24, A25, A26, A27, A28, A29, A30, A31, A32, A33, A34, A35, A36, A37, A38, A39, A40, A41;
            }
            """);
        Write(web, "Client.cs", """
            using System.Net.Http.Json;
            using System.Text.Json;
            namespace Shop;
            public class Client(HttpClient http)
            {
                public Task Create(Order order) => http.PostAsJsonAsync("https://pay.example/orders", order);
                public Task Pay(Charge charge) => http.PostAsJsonAsync("https://pay.example/charges", charge);
                public Task Anonymous(int id) => http.PutAsJsonAsync("https://pay.example/things", new { id, Kind = "x" });
                public Task Loose(Dictionary<string, object> bag) => http.PatchAsJsonAsync("https://pay.example/bags", bag);
                public Task Many(List<Item> items) => http.PostAsJsonAsync("https://pay.example/many", items);
                public Task Drawn(Shape shape) => http.PostAsJsonAsync("https://pay.example/shapes", shape);
                public Task Broad(Wide wide) => http.PostAsJsonAsync("https://pay.example/wide", wide);
                public Task Element(JsonElement raw) => http.PostAsJsonAsync("https://pay.example/raw", raw);
                public Task Word() => http.PostAsJsonAsync("https://pay.example/word", "hello");
                public Task Text(Order order) => http.PostAsync("https://pay.example/text", new StringContent(JsonSerializer.Serialize(order)));
                public async Task Json(Order order)
                {
                    var content = JsonContent.Create(order);
                    await http.PostAsync("https://pay.example/json", content);
                }
                public Task Elsewhere(HttpContent content) => http.PostAsync("https://pay.example/elsewhere", content);
                public Task Form() => http.PostAsync("https://pay.example/form", new FormUrlEncodedContent(new Dictionary<string, string>()));
                public async Task Request(Order order)
                {
                    var request = new HttpRequestMessage(HttpMethod.Post, "https://pay.example/request") { Content = JsonContent.Create(order) };
                    var response = await http.SendAsync(request);
                    var receipt = await response.Content.ReadFromJsonAsync<Receipt>();
                    Console.WriteLine(receipt!.Status);
                }
                public async Task Later(Order order)
                {
                    var request = new HttpRequestMessage(HttpMethod.Put, "https://pay.example/later");
                    request.Content = new StringContent(JsonSerializer.Serialize(order));
                    await http.SendAsync(request);
                }
                public async Task<int> Read()
                {
                    var receipt = await http.GetFromJsonAsync<Receipt>("https://pay.example/receipts/first").ConfigureAwait(false);
                    if (receipt == null) return 0;
                    return receipt.Id + receipt.Status.Length;
                }
                public Task<Receipt?> Whole() => http.GetFromJsonAsync<Receipt>("https://pay.example/receipts/second");
                public async Task<string?> Maybe()
                {
                    var charge = await http.GetFromJsonAsync<Charge>("https://pay.example/charges/last");
                    return charge?.Currency;
                }
                public async Task<int> Handed()
                {
                    var receipt = await http.GetFromJsonAsync<Receipt>("https://pay.example/receipts/third") ?? throw new InvalidOperationException();
                    Console.WriteLine(receipt);
                    return receipt.Id;
                }
                public Task Plain() => http.GetAsync("https://pay.example/plain");
            }
            public class Notifier(MassTransit.IPublishEndpoint bus)
            {
                public Task Placed(int id) => bus.Publish(new OrderPlaced(id, 1m));
            }
            """);
        Write(web, "Api.cs", """
            using Microsoft.AspNetCore.Mvc;
            namespace Shop;
            public static class Handlers { public static Receipt Create(Item item) => new(item.Id, "made"); }
            [ApiController, Route("api/orders")]
            public class OrdersController : ControllerBase
            {
                [HttpGet("{id}")] public ActionResult<Order> Get(int id) => new Order();
                [HttpGet] public IActionResult List() => Ok(new List<Item>());
                [HttpPost]
                public async Task<IActionResult> Create(Order order)
                {
                    if (order.Total < 0) return BadRequest(new { error = "negative" });
                    await Task.Yield();
                    return Ok(new { order.Id, placed = true });
                }
                [HttpDelete("{id}")] public IActionResult Delete(int id) => NoContent();
                [HttpPut("{id}")] public IActionResult Put(int id) => id > 0 ? Ok(new Receipt(id, "ok")) : Build();
                [HttpPatch("{id}")] public IActionResult Patch(int id) => id > 0 ? Ok(new Receipt(id, "ok")) : Accepted(new Item());
                [HttpGet("text")] public string Text() => "plain";
                IActionResult Build() => NotFound();
            }
            """);

        var result = (await Indexer.RunAsync(dir, restore: false, "test", _ => { }))!;
        var facts = result.Facts;
        Edge Door(string member, string rel) => Assert.Single(facts.Edges.Values, e => e.Rel == rel && facts.Entities[e.Src].Name == member);
        Edge Route(string key) => Assert.Single(facts.Edges.Values, e => e.Rel == "serves_http" && facts.Entities[e.Dst].Name == key);
        static List<string>? Names(Edge e, string attr) => e.Attrs.GetValueOrDefault(attr) as List<string>;
        static bool Has(Edge e, string start) => e.Attrs.Keys.Any(k => k == start || k.StartsWith(start + "_", StringComparison.Ordinal));

        Assert.Contains("sends", global::Ctx.Indexer.Records.Split(','));

        // ---- sent: the public instance properties and fields of the type, with its bases; names as declared,
        // with the written ones beside them. A member never serialised, a static one and an internal one are not fields.
        var create = Door("Shop.Client.Create", "calls_http");
        Assert.Equal(["CustomerId", "Id", "Note", "Total"], Names(create, "sends"));
        Assert.Equal("declared", create.Attrs["sends_named"]);
        Assert.Equal(new SortedDictionary<string, string> { ["CustomerId"] = "customer_id" }, create.Attrs["sends_wire"]);
        Assert.Equal("Order", create.Attrs["sends_type"]);
        Assert.False(create.Attrs.ContainsKey("sends_open"));
        Assert.False(Has(create, "reads"));
        // Every name written by an attribute: the names as they go on the wire.
        var pay = Door("Shop.Client.Pay", "calls_http");
        Assert.Equal(["amount_cents", "currency"], Names(pay, "sends"));
        Assert.Equal("wire", pay.Attrs["sends_named"]);
        Assert.False(pay.Attrs.ContainsKey("sends_wire"));
        var anonymous = Door("Shop.Client.Anonymous", "calls_http");
        Assert.Equal(["Kind", "id"], Names(anonymous, "sends"));
        Assert.Equal("declared", anonymous.Attrs["sends_named"]);
        Assert.False(anonymous.Attrs.ContainsKey("sends_type"));
        Assert.False(anonymous.Attrs.ContainsKey("sends_open"));
        // A dictionary and a type from a package: something is sent, and its fields are not in sight.
        var loose = Door("Shop.Client.Loose", "calls_http");
        Assert.Equal([], Names(loose, "sends"));
        Assert.Equal(true, loose.Attrs["sends_open"]);
        Assert.False(loose.Attrs.ContainsKey("sends_named"));
        var raw = Door("Shop.Client.Element", "calls_http");
        Assert.Equal([], Names(raw, "sends"));
        Assert.Equal(true, raw.Attrs["sends_open"]);
        Assert.Equal("JsonElement", raw.Attrs["sends_type"]);
        // A list: the fields of its items, and the type says it is a list.
        var many = Door("Shop.Client.Many", "calls_http");
        Assert.Equal(["Id", "Name"], Names(many, "sends"));
        Assert.Equal("List<Item>", many.Attrs["sends_type"]);
        // An abstract class is sent as whatever derives from it; more than 40 fields are cut at 40.
        var drawn = Door("Shop.Client.Drawn", "calls_http");
        Assert.Equal(["Kind"], Names(drawn, "sends"));
        Assert.Equal(true, drawn.Attrs["sends_open"]);
        var broad = Door("Shop.Client.Broad", "calls_http");
        Assert.Equal(40, Names(broad, "sends")!.Count);
        Assert.Equal(true, broad.Attrs["sends_open"]);
        // A text has no fields, and a form is not built from an object: nothing is said.
        Assert.False(Has(Door("Shop.Client.Word", "calls_http"), "sends"));
        Assert.False(Has(Door("Shop.Client.Form", "calls_http"), "sends"));
        Assert.False(Has(Door("Shop.Client.Plain", "calls_http"), "sends"));
        Assert.False(Has(Door("Shop.Client.Plain", "calls_http"), "reads"));
        // Content made from an object, where it is given, through a local, and on a request made first.
        foreach (var member in new[] { "Text", "Json", "Request", "Later" })
        {
            var sent = Door("Shop.Client." + member, "calls_http");
            Assert.Equal(["CustomerId", "Id", "Note", "Total"], Names(sent, "sends"));
            Assert.Equal("Order", sent.Attrs["sends_type"]);
        }
        var elsewhere = Door("Shop.Client.Elsewhere", "calls_http");
        Assert.Equal([], Names(elsewhere, "sends"));
        Assert.Equal(true, elsewhere.Attrs["sends_open"]);
        // A message: the fields of its type.
        var placed = Door("Shop.Notifier.Placed", "publishes");
        Assert.Equal(["OrderId", "Total"], Names(placed, "sends"));
        Assert.Equal("OrderPlaced", placed.Attrs["sends_type"]);

        // ---- read: the members read of the deserialised answer.
        var read = Door("Shop.Client.Read", "calls_http");
        Assert.Equal(["Id", "Status"], Names(read, "reads"));
        Assert.Equal("Receipt", read.Attrs["reads_type"]);
        Assert.False(read.Attrs.ContainsKey("reads_open"));
        Assert.False(Has(read, "sends"));
        Assert.Equal(["Status"], Names(Door("Shop.Client.Request", "calls_http"), "reads"));
        // Returned whole, or given whole to other code: open.
        var whole = Door("Shop.Client.Whole", "calls_http");
        Assert.Equal([], Names(whole, "reads"));
        Assert.Equal(true, whole.Attrs["reads_open"]);
        var handed = Door("Shop.Client.Handed", "calls_http");
        Assert.Equal(["Id"], Names(handed, "reads"));
        Assert.Equal(true, handed.Attrs["reads_open"]);
        var maybe = Door("Shop.Client.Maybe", "calls_http");
        Assert.Equal(["currency"], Names(maybe, "reads"));
        Assert.Equal("wire", maybe.Attrs["reads_named"]);

        // ---- the name an attribute writes, on the member itself.
        string? Wire(string member) => Assert.Single(facts.Entities.Values, e => e.Name == member).Attrs.GetValueOrDefault("wire_name") as string;
        Assert.Equal("customer_id", Wire("Shop.Order.CustomerId"));
        Assert.Equal("currency", Wire("Shop.Charge.Currency"));
        Assert.Null(Wire("Shop.Order.Total"));

        // ---- answered: the declared type when it is the data, otherwise what is given to Ok(…) and the like.
        var get = Door("Shop.OrdersController.Get", "serves_http");
        Assert.Equal(["CustomerId", "Id", "Note", "Total"], Names(get, "answers"));
        Assert.Equal("declared", get.Attrs["answers_named"]);
        Assert.Equal(new SortedDictionary<string, string> { ["CustomerId"] = "customer_id" }, get.Attrs["answers_wire"]);
        Assert.Equal("Order", get.Attrs["answers_type"]);
        var list = Door("Shop.OrdersController.List", "serves_http");
        Assert.Equal(["Id", "Name"], Names(list, "answers"));
        Assert.Equal("List<Item>", list.Attrs["answers_type"]);
        // The answer when all goes well; an anonymous object's members are as declared.
        var made = Door("Shop.OrdersController.Create", "serves_http");
        Assert.Equal(["Id", "placed"], Names(made, "answers"));
        Assert.Equal("declared", made.Attrs["answers_named"]);
        Assert.False(made.Attrs.ContainsKey("answers_open"));
        Assert.False(Has(Door("Shop.OrdersController.Delete", "serves_http"), "answers"));
        Assert.False(Has(Door("Shop.OrdersController.Text", "serves_http"), "answers"));
        // One return goes through a method of the repository that is not followed: open.
        var put = Door("Shop.OrdersController.Put", "serves_http");
        Assert.Equal(["Id", "Status"], Names(put, "answers"));
        Assert.Equal(true, put.Attrs["answers_open"]);
        Assert.Equal("Receipt", put.Attrs["answers_type"]);
        // Two answers of different shapes: the fields of both, open, and no one type.
        var patch = Door("Shop.OrdersController.Patch", "serves_http");
        Assert.Equal(["Id", "Name", "Status"], Names(patch, "answers"));
        Assert.Equal(true, patch.Attrs["answers_open"]);
        Assert.False(patch.Attrs.ContainsKey("answers_type"));
        // Routes mapped in code: a lambda's own returns, a named method's declared type, a typed result.
        Assert.Equal(["Uptime", "status"], Names(Route("GET /health"), "answers"));
        var item = Route("GET /items/{}");
        Assert.Equal(["Id", "Name"], Names(item, "answers"));
        Assert.Equal("Item", item.Attrs["answers_type"]);
        Assert.False(item.Attrs.ContainsKey("answers_open"));
        Assert.Equal(["Id", "Status"], Names(Route("POST /items"), "answers"));
        Assert.Equal(["Id", "Name"], Names(Route("GET /typed"), "answers"));
    }

    // Which class the body of a request is read into: said only where the code settles it. A handler also takes the
    // services it is handed, values from the route and the header, and makes other classes from the request: none of
    // those is the body, and where two parameters could be, nothing is said.
    [Fact]
    public async Task Says_which_class_the_body_is_read_into_only_when_the_code_settles_it()
    {
        var dir = Path.Combine(_root, "body");
        var web = Path.Combine(dir, "Shop");
        Write(web, "Shop.csproj", WebProject);
        Write(web, "Program.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Shop;
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.MapPost("/orders", Api.Create);
            app.MapPost("/drafts", Api.Draft);
            app.MapPost("/merge", Api.Merge);
            app.MapPost("/marked", Api.Marked);
            app.MapPost("/stock", Api.Stock);
            app.MapPut("/orders/{id}", (int id, CreateOrder order) => order.City);
            app.MapDelete("/orders/{id}", (int id) => id);
            app.Run();
            """);
        Write(web, "Api.cs", """
            using Microsoft.AspNetCore.Mvc;
            namespace Shop;
            public interface ISender { Task Send(object command); }
            public class Services(ISender sender, ILogger<Services> logger) { public ISender Sender { get; } = sender; public ILogger<Services> Logger { get; } = logger; }
            public record Line(int ProductId, int Units);
            public record CreateOrder(string UserId, string City, List<Line> Items);
            public record PlaceOrder(string UserId, List<Line> OrderItems);
            public class Stockroom { public int Count { get; set; } public void Take(int n) => Count -= n; }
            public static class Api
            {
                public static async Task<bool> Create([FromHeader(Name = "x-requestid")] Guid requestId, CreateOrder request, [AsParameters] Services services)
                {
                    services.Logger.LogInformation("{User}", request.UserId);
                    await services.Sender.Send(new PlaceOrder(request.UserId, request.Items));
                    return true;
                }
                public static string Draft(CreateOrder request, [FromServices] ISender sender) => request.City;
                public static string Merge(CreateOrder first, PlaceOrder second) => first.City + second.UserId;
                public static string Marked([FromBody] PlaceOrder order, CreateOrder other) => order.UserId;
                public static int Stock(Stockroom room) => room.Count;
            }
            [ApiController]
            [Route("api/orders")]
            public class OrdersController : ControllerBase
            {
                [HttpPost] public IActionResult Post(CreateOrder order, [FromServices] ISender sender) => Ok(order.City);
                [HttpPut("{id}")] public IActionResult Put(int id, [FromBody] PlaceOrder order) => Ok(order.UserId);
                [HttpGet("{id}")] public IActionResult Get(int id) => Ok(id);
            }
            """);
        var result = (await Indexer.RunAsync(dir, restore: false, "test", _ => { }))!;
        var facts = result.Facts;
        Edge Route(string key) => Assert.Single(facts.Edges.Values, e => e.Rel == "serves_http" && facts.Entities[e.Dst].Name == key);
        string? Body(string key) => Route(key).Attrs.GetValueOrDefault("body_type") is string id ? facts.Entities[id].Name : null;

        // The one parameter with no attribute that is a class of data: not the header value, not the services marked [AsParameters].
        Assert.Equal("Shop.CreateOrder", Body("POST /orders"));
        Assert.Equal("Shop.CreateOrder", Body("POST /drafts"));
        Assert.Equal("Shop.CreateOrder", Body("PUT /orders/{}"));
        Assert.Equal("Shop.CreateOrder", Body("POST /api/orders"));
        // [FromBody] says it, whatever else the handler takes.
        Assert.Equal("Shop.PlaceOrder", Body("POST /marked"));
        Assert.Equal("Shop.PlaceOrder", Body("PUT /api/orders/{}"));
        // Two that could be; a class with methods of its own; nothing but a value from the route: nothing is said.
        Assert.Null(Body("POST /merge"));
        Assert.Null(Body("POST /stock"));
        Assert.Null(Body("DELETE /orders/{}"));
        Assert.Null(Body("GET /api/orders/{}"));
    }

    // The schema of a table: from the schema a migration's operation names, and from the default schema its context
    // sets, not only from SQL that happens to write it. A context that names no default gives none.
    [Fact]
    public async Task A_table_has_the_schema_its_migration_or_its_context_gives_it()
    {
        var dir = Path.Combine(_root, "schemas");
        var web = Path.Combine(dir, "Shop");
        Write(web, "Shop.csproj", WebProject);
        Write(web, "Program.cs", "var app = WebApplication.CreateBuilder(args).Build();\napp.Run();\n");
        Write(web, "Ef.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbSet<T> where T : class { }
                public class ModelBuilder { public ModelBuilder HasDefaultSchema(string schema) => this; }
                public class DbContext { protected virtual void OnModelCreating(ModelBuilder modelBuilder) { } }
            }
            namespace Microsoft.EntityFrameworkCore.Migrations
            {
                public class MigrationBuilder
                {
                    public void CreateIndex(string name, string table, string column, string? schema = null) { }
                    public void AddColumn<T>(string name, string table, string? schema = null) { }
                }
                public abstract class Migration { protected abstract void Up(MigrationBuilder migrationBuilder); }
            }
            """);
        Write(web, "Model.cs", """
            using Microsoft.EntityFrameworkCore;
            using Microsoft.EntityFrameworkCore.Migrations;
            namespace Shop;
            public class Order { public int Id { get; set; } }
            public class Buyer { public int Id { get; set; } }
            public class Note { public int Id { get; set; } }
            public class Audit { public int Id { get; set; } }
            public class OrderingContext : DbContext
            {
                public DbSet<Order> Orders { get; set; } = null!;
                public DbSet<Buyer> Buyers { get; set; } = null!;
                protected override void OnModelCreating(ModelBuilder modelBuilder) { modelBuilder.HasDefaultSchema("ordering"); }
            }
            public class PlainContext : DbContext
            {
                public DbSet<Note> Notes { get; set; } = null!;
                public DbSet<Audit> Audits { get; set; } = null!;
            }
            public class AddThings : Migration
            {
                protected override void Up(MigrationBuilder migrationBuilder)
                {
                    migrationBuilder.CreateIndex(name: "IX_Audits_Id", schema: "logs", table: "Audits", column: "Id");
                    migrationBuilder.AddColumn<int>(name: "Size", table: "Notes");
                    migrationBuilder.AddColumn<int>(name: "Size", table: "Orders", schema: "dbo");
                }
            }
            """);
        var facts = (await Indexer.RunAsync(dir, restore: false, "test", _ => { }))!.Facts;
        string? Schema(string table) => facts.Entities[$"db:table:{table}"].Attrs.GetValueOrDefault("schema") as string;
        // The context's default schema, for the tables of its own sets.
        Assert.Equal("ordering", Schema("orders"));
        Assert.Equal("ordering", Schema("buyers"));
        // The schema a migration's operation names, for a table whose context names none.
        Assert.Equal("logs", Schema("audits"));
        // No schema anywhere: none is said. One name, one table: no table is made twice.
        Assert.Null(Schema("notes"));
        Assert.Equal(4, facts.Entities.Values.Count(e => e.Kind == "db_table"));
        Assert.Contains(facts.Edges.Values, e => e.Rel == "migrates" && e.Dst == "db:table:audits");
        Assert.Contains(facts.Edges.Values, e => e.Rel == "migrates" && e.Dst == "db:table:notes");
    }
}
