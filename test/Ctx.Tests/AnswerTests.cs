namespace Ctx.Tests;

// What a handler answers besides its work: [Authorize] on a minimal API lambda, an error status returned instead of
// throwing, rules written as guard clauses, the methods of a row that set its values, and a page that stops early.
public sealed partial class LinkTests
{
    [Fact]
    public async Task Reads_lambda_attributes_returned_errors_guard_clauses_and_early_exits()
    {
        var dir = Path.Combine(_root, "shop");
        var web = Path.Combine(dir, "Shop");
        Write(web, "Shop.csproj", WebProject);
        Write(web, "Program.cs", """
            using Microsoft.AspNetCore.Authorization;
            using Shop;
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapPut("/api/items/{id}", [Authorize(Roles = Roles.Admins)] async (int id, ItemInput input, ShopDb db) => await Items.Update(id, input, db));
            app.MapDelete("/api/items/{id}", [Authorize(Roles = Roles.Admins)] (int id, ShopDb db) => Items.Delete(id, db));
            app.MapRazorPages();
            app.Run();
            """);
        Write(web, "Guard.cs", """
            namespace Ardalis.GuardClauses
            {
                public interface IGuardClause { }
                public class Guard : IGuardClause { public static IGuardClause Against { get; } = new Guard(); }
                public static class GuardClauseExtensions
                {
                    public static string NullOrEmpty(this IGuardClause g, string? input, string? name = null) => input ?? throw new ArgumentException(name);
                    public static decimal NegativeOrZero(this IGuardClause g, decimal input, string? name = null) => input;
                    public static T Null<T>(this IGuardClause g, T? input, string? name = null) => input!;
                }
            }
            """);
        Write(web, "Ef.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbContext
                {
                    public DbSet<T> Set<T>() where T : class => new();
                    public Task<int> SaveChangesAsync(CancellationToken ct = default) => Task.FromResult(0);
                }
                public class DbSet<T> : List<T> where T : class { public T? Find(object key) => null; public new void Remove(T row) { } public void Update(T row) { } }
            }
            """);
        Write(web, "Shop.cs", """
            using Ardalis.GuardClauses;
            using Microsoft.EntityFrameworkCore;
            namespace Shop;
            public static class Roles { public const string Admins = "Administrators"; }
            public record ItemInput(string Name, decimal Price);
            public class Item
            {
                public int Id { get; set; }
                public string Name { get; private set; } = "";
                public decimal Price { get; private set; }
                public void Rename(string name) { Guard.Against.NullOrEmpty(name, nameof(name)); Name = name; }
                public void Reprice(decimal price) { Guard.Against.NegativeOrZero(price, nameof(price)); Price = price; }
            }
            public interface IClock { }
            public class ShopDb : DbContext { public DbSet<Item> Items => Set<Item>(); }
            public static class Items
            {
                public static async Task<IResult> Update(int id, ItemInput input, ShopDb db)
                {
                    var item = db.Items.Find(id);
                    if (item == null) return Results.NotFound();
                    try
                    {
                        item.Rename(input.Name);
                        item.Reprice(input.Price);
                        db.Items.Update(item);
                        await db.SaveChangesAsync();
                    }
                    catch (InvalidOperationException) { return Results.Conflict(); }
                    return Results.Ok();
                }
                public static IResult Delete(int id, ShopDb db) => db.Items.Find(id) is { } item ? Remove(item, db) : Results.NotFound("No such item");
                static IResult Remove(Item item, ShopDb db) { db.Items.Remove(item); return Results.NoContent(); }
            }
            """);
        Write(Path.Combine(web, "Pages"), "Basket.cshtml", """
            @page
            @model Shop.Pages.BasketModel
            <form method="post"><button>Add</button></form>
            """);
        Write(Path.Combine(web, "Pages"), "Basket.cshtml.cs", """
            using Ardalis.GuardClauses;
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.AspNetCore.Mvc.RazorPages;
            namespace Shop.Pages;
            public class BasketModel(ShopDb db, IClock clock) : PageModel
            {
                readonly IClock _clock = Guard.Against.Null(clock, nameof(clock));
                public IActionResult OnPost(int id)
                {
                    if (!ModelState.IsValid) return Page();
                    var item = db.Items.Find(id);
                    if (item == null)
                    {
                        return RedirectToPage("/Index");
                    }
                    db.Items.Remove(item);
                    return RedirectToPage();
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        string Ask(params string[] a)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Query.Run(a[0], [.. a.Skip(1), "--in", dir], output, error, null);
            return System.Text.RegularExpressions.Regex.Replace(output.ToString() + error.ToString(), @"\s+", " ");
        }

        var put = Ask("brief", "PUT /api/items/3");
        // [Authorize] on the lambda is the route's own check.
        Assert.Contains("Only a signed-in user may send it, in the role Administrators.", put);
        Assert.Contains("check [Authorize(Roles = \"Administrators\")] Shop/Program.cs:4", put);
        Assert.DoesNotContain("found no [Authorize]", put);
        // An error status returned, with its condition; one returned in a catch is a failure, not a refusal.
        Assert.Contains("It refuses the request with 404 Not Found.", put);
        Assert.Contains("refuses 404 Not Found: Results.NotFound() when item == null Shop/Shop.cs:21", put);
        Assert.DoesNotContain("409", put);
        // Guard clauses in the methods of the row, and the values those methods set.
        Assert.Contains("Guard clauses check its values in Item.Rename (NullOrEmpty(name)) and Item.Reprice (NegativeOrZero(price)).", put);
        Assert.Contains("check Guard.Against.NullOrEmpty(name) in Item.Rename Shop/Shop.cs:11", put);
        Assert.Contains("The row's values are set by Item.Rename (Name) and Item.Reprice (Price).", put);
        Assert.Contains("sets Item.Rename: Name Shop/Shop.cs:11", put);

        // One side of a ?: says what it answers and when.
        var delete = Ask("brief", "DELETE /api/items/3");
        Assert.Contains("It refuses the request with 404 Not Found \"No such item\".", delete);
        Assert.Contains("when not (db.Items.Find(id) is { } item)", delete);
        Assert.DoesNotContain("Guard clauses", delete);

        // A page that stops before its work; the redirect at the end is its answer, not a stop. A null check of a
        // service handed in is not a rule.
        var basket = Ask("brief", "POST /Basket");
        Assert.Contains("It can stop before its work, with a redirect to /Index and the page again.", basket);
        Assert.Contains("stops the page again: Page() when !ModelState.IsValid Shop/Pages/Basket.cshtml.cs:10", basket);
        Assert.Contains("stops a redirect to /Index: RedirectToPage(\"/Index\") when item == null Shop/Pages/Basket.cshtml.cs:14", basket);
        Assert.DoesNotContain("RedirectToPage() when", basket);
        Assert.DoesNotContain("Null(clock)", basket);
    }
}
