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
            return a[0] == "brief" ? BriefText.Flat(output.ToString() + error.ToString()) : System.Text.RegularExpressions.Regex.Replace(output.ToString() + error.ToString(), @"\s+", " ");
        }

        // The convention puts v2 before every attribute route; a delete of a soft-deleted entity only marks it.
        var delete = Ask("brief", "DELETE /v2/api/books/7");
        Assert.StartsWith("http_route DELETE /v2/api/books/{} ", delete);
        Assert.Contains("BooksController.Delete serves_http DELETE /v2/api/books/{} (DELETE /v2/api/books/{id}) Shelf/Books.cs:36", delete);
        // A table no mapping names is named after its class; cited where this work changes it, with the rule that
        // worked it out from the repository method it calls.
        Assert.Contains("Shelf/Books.cs:37 writes_table Book (soft delete; soft ISoftDeletedEntity) [inferred by ef.repository-call: the repository call IRepository<Book>.DeleteAsync (no table mapping found: named after the class Book)]", delete);
        // The mediator hands the request to its handler, which adds a loan.
        var back = Ask("brief", "POST /v2/api/books/7/return");
        Assert.StartsWith("http_route POST /v2/api/books/{}/return ", back);
        Assert.Contains("Shelf/Books.cs:39 ReturnBookHandler.Handle [inferred by mediator.handler] below: 1 writes_table", back);
        Assert.Contains("Shelf/Books.cs:30 writes_table Loan (insert)", back);
        // A POCO controller, an area's conventional route, and a group prefix given to a helper.
        Assert.Contains("PingController.Get serves_http GET /v2/api/ping Shelf/Books.cs:44", Ask("brief", "GET /v2/api/ping"));
        Assert.Contains("ShelfController.Delete serves_http POST /admin/shelf/delete/{} (POST /Admin/Shelf/Delete/{id?}) Shelf/Books.cs:50", Ask("brief", "POST /Admin/Shelf/Delete/3"));
        Assert.DoesNotMatch("(?i)serves_http POST /shelf/delete", Ask("brief", "POST /Shelf/Delete/3"));
        Assert.Contains("Endpoints.MapShelves serves_http DELETE /api/shelves/{} (DELETE /api/shelves/{id}) Shelf/GlobalPrefix.cs:17", Ask("brief", "DELETE /api/shelves/3"));
        // A class that does one thing is told through its Handle.
        var handler = Ask("brief", "ReturnBookHandler");
        Assert.StartsWith("class Shelf.ReturnBookHandler ", handler);
        Assert.Matches(@"ReturnBookHandler\.Handle Shelf/Books\.cs \S+ Shelf/Books\.cs:30 writes_table Loan \(insert\)", handler);
        Assert.Contains("entry points (1) BooksController.Return serves_http POST /v2/api/books/{}/return", handler);
    }
}
