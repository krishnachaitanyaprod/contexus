namespace Ctx.Tests;

// A small web project of its own: a route prefix set by a convention, MVC areas, a POCO controller, a group prefix
// given through a helper, a mediator, and a repository whose deletes only mark rows.
public sealed partial class LinkTests
{
    [Fact]
    public async Task Reads_conventions_areas_helpers_mediators_and_soft_deletes()
    {
        var dir = Path.Combine(_root, "shelf");
        var web = Path.Combine(dir, "Shelf");
        Write(web, "Shelf.csproj", WebProject);
        Write(web, "Program.cs", """
            var builder = WebApplication.CreateBuilder(args);
            builder.Services.AddControllersWithViews(o => o.Conventions.Insert(0, new Shelf.GlobalPrefix("v2")));
            var app = builder.Build();
            const string AdminArea = "Admin";
            app.MapAreaControllerRoute(name: "areaRoute", areaName: AdminArea, pattern: $"{AdminArea}/{{controller=Home}}/{{action=Index}}/{{id?}}");
            app.MapControllerRoute("default", "{controller=Home}/{action=Index}/{id?}");
            Shelf.Endpoints.MapShelves(app.MapGroup("/api/shelves"));
            app.Run();
            """);
        Write(web, "GlobalPrefix.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.AspNetCore.Mvc.ApplicationModels;
            namespace Shelf;
            public class GlobalPrefix(string prefix) : IApplicationModelConvention
            {
                private readonly AttributeRouteModel _prefix = new(new RouteAttribute(prefix));
                public void Apply(ApplicationModel application)
                {
                    foreach (var selector in application.Controllers.SelectMany(c => c.Selectors))
                        selector.AttributeRouteModel = selector.AttributeRouteModel == null ? _prefix : AttributeRouteModel.CombineAttributeRouteModel(_prefix, selector.AttributeRouteModel);
                }
            }
            public static class Endpoints
            {
                public static RouteGroupBuilder MapShelves(this RouteGroupBuilder group)
                {
                    group.MapDelete("/{id}", (int id) => Results.Ok());
                    return group;
                }
            }
            """);
        Write(web, "Mediator.cs", """
            namespace Mediator
            {
                public interface IRequest<TResponse> { }
                public interface IRequestHandler<TRequest, TResponse> where TRequest : IRequest<TResponse> { ValueTask<TResponse> Handle(TRequest request, CancellationToken ct); }
                public interface IMediator { ValueTask<TResponse> Send<TResponse>(IRequest<TResponse> request, CancellationToken ct = default); }
            }
            """);
        Write(web, "Books.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Mediator;
            namespace Shelf;
            public interface ISoftDeletedEntity { bool Deleted { get; set; } }
            public abstract class BaseEntity { public int Id { get; set; } }
            public class Book : BaseEntity, ISoftDeletedEntity { public bool Deleted { get; set; } }
            public class Loan : BaseEntity { }
            public interface IRepository<T> where T : BaseEntity { Task InsertAsync(T entity); Task DeleteAsync(T entity); }
            public class EntityRepository<T> : IRepository<T> where T : BaseEntity
            {
                public Task InsertAsync(T entity) => Task.CompletedTask;
                public async Task DeleteAsync(T entity)
                {
                    switch (entity)
                    {
                        case ISoftDeletedEntity soft:
                            soft.Deleted = true;
                            await UpdateAsync(entity);
                            break;
                        default:
                            await Task.CompletedTask;
                            break;
                    }
                }
                public Task UpdateAsync(T entity) => Task.CompletedTask;
            }
            public record ReturnBook(int Id) : IRequest<bool>;
            public class ReturnBookHandler(IRepository<Loan> loans) : IRequestHandler<ReturnBook, bool>
            {
                public async ValueTask<bool> Handle(ReturnBook request, CancellationToken ct) { await loans.InsertAsync(new Loan()); return true; }
            }
            [ApiController]
            [Route("api/books")]
            public class BooksController(IRepository<Book> books, IMediator mediator) : ControllerBase
            {
                [HttpDelete("{id}")]
                public async Task Delete(int id) => await books.DeleteAsync(new Book { Id = id });
                [HttpPost("{id}/return")]
                public async Task<bool> Return(int id) => await mediator.Send(new ReturnBook(id));
            }
            [Route("api/ping")]
            public class PingController
            {
                [HttpGet]
                public string Get() => "pong";
            }
            [Area("Admin")]
            public class ShelfController : Controller
            {
                [HttpPost]
                public IActionResult Delete(int id) => Ok();
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        string Ask(params string[] a)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Query.Run(a[0], [.. a.Skip(1), "--in", dir], output, error, null);
            // Sentences wrap at the width of a terminal: one space between words is what is compared.
            return System.Text.RegularExpressions.Regex.Replace(output.ToString() + error.ToString(), @"\s+", " ");
        }

        // The convention puts v2 before every attribute route; a delete of a soft-deleted entity only marks it.
        var delete = Ask("brief", "DELETE /v2/api/books/7");
        Assert.True(delete.StartsWith("Deleting a book", StringComparison.Ordinal), delete);
        Assert.Contains("It marks rows as deleted in the table Book.", delete);
        Assert.Contains("The rows stay in the table Book: a delete only marks them as deleted (ISoftDeletedEntity).", delete);
        // A table no mapping names is named after its class; cited where this work changes it.
        Assert.Equal("Shelf/Books.cs:37", System.Text.RegularExpressions.Regex.Match(delete, @"table\s+Book: marks deleted \(by name\)\s+(\S+)").Groups[1].Value);
        Assert.Contains("That change is worked out from the name of the repository method it calls (DeleteAsync).", delete);
        // The mediator hands the request to its handler, which adds a loan.
        var back = Ask("brief", "POST /v2/api/books/7/return");
        Assert.Contains("ReturnBookHandler.Handle", back);
        Assert.Contains("adds rows to the table Loan", back);
        // A POCO controller, an area's conventional route, and a group prefix given to a helper.
        Assert.Contains("route GET /v2/api/ping Shelf/Books.cs", Ask("brief", "GET /v2/api/ping"));
        Assert.Contains("route POST /Admin/Shelf/Delete/{id?} Shelf/Books.cs", Ask("brief", "POST /Admin/Shelf/Delete/3"));
        Assert.DoesNotContain("route POST /Shelf/Delete", Ask("brief", "POST /Shelf/Delete/3"));
        Assert.Contains("route DELETE /api/shelves/{id} Shelf/GlobalPrefix.cs", Ask("brief", "DELETE /api/shelves/3"));
        Assert.StartsWith("Returning a book", back);
        // A class that does one thing is told through its Handle.
        var handler = Ask("brief", "ReturnBookHandler");
        Assert.StartsWith("ReturnBookHandler.Handle", handler);
        Assert.Contains("adds rows to the table Loan", handler);
    }
}
