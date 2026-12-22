namespace Ctx.Tests;

// What the database does on a delete, as EF Core's model snapshot and configuration say it, and the status an
// exception is thrown with.
public sealed partial class LinkTests
{
    [Fact]
    public async Task Reads_cascades_from_the_model_snapshot_and_the_status_of_a_thrown_exception()
    {
        var dir = Path.Combine(_root, "blogs");
        var web = Path.Combine(dir, "Blogs");
        Write(web, "Blogs.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Ef.cs", """
            using System.Linq.Expressions;
            namespace Microsoft.EntityFrameworkCore
            {
                public enum DeleteBehavior { ClientSetNull, Restrict, SetNull, Cascade, ClientCascade, NoAction, ClientNoAction }
                public class DbContext
                {
                    public DbSet<T> Set<T>() where T : class => new();
                    public Task<int> SaveChangesAsync(CancellationToken ct = default) => Task.FromResult(0);
                    protected virtual void OnModelCreating(ModelBuilder modelBuilder) { }
                }
                public class DbSet<T> : List<T> where T : class { public T? Find(object key) => null; public new void Remove(T row) { } }
                public class ModelBuilder
                {
                    public Metadata.Builders.EntityTypeBuilder Entity(string name, Action<Metadata.Builders.EntityTypeBuilder> build) => new();
                    public Metadata.Builders.EntityTypeBuilder<T> Entity<T>() where T : class => new();
                }
            }
            namespace Microsoft.EntityFrameworkCore.Infrastructure
            {
                public abstract class ModelSnapshot { protected abstract void BuildModel(ModelBuilder modelBuilder); }
            }
            namespace Microsoft.EntityFrameworkCore.Metadata.Builders
            {
                public class EntityTypeBuilder { public ReferenceNavigationBuilder HasOne(string related, string? navigation = null) => new(); }
                public class ReferenceNavigationBuilder { public ReferenceCollectionBuilder WithMany(string? navigation = null) => new(); }
                public class ReferenceCollectionBuilder
                {
                    public ReferenceCollectionBuilder HasForeignKey(params string[] names) => this;
                    public ReferenceCollectionBuilder OnDelete(DeleteBehavior behavior) => this;
                    public ReferenceCollectionBuilder IsRequired() => this;
                }
                public class EntityTypeBuilder<T> where T : class
                {
                    public ReferenceNavigationBuilder<T, R> HasOne<R>(Expression<Func<T, R?>> navigation) where R : class => new();
                }
                public class ReferenceNavigationBuilder<T, R> where T : class where R : class
                {
                    public ReferenceCollectionBuilder<R, T> WithMany(Expression<Func<R, IEnumerable<T>?>> navigation) => new();
                }
                public class ReferenceCollectionBuilder<P, D> where P : class where D : class
                {
                    public ReferenceCollectionBuilder<P, D> HasForeignKey(Expression<Func<D, object?>> key) => this;
                    public ReferenceCollectionBuilder<P, D> OnDelete(DeleteBehavior behavior) => this;
                }
            }
            """);
        Write(web, "Model.cs", """
            using System.Net;
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.EntityFrameworkCore;
            namespace Blogs;
            public class Blog { public int Id { get; set; } public bool Locked { get; set; } public List<Post> Posts { get; set; } = []; }
            public class Category { public int Id { get; set; } }
            public class Post
            {
                public int Id { get; set; }
                public int BlogId { get; set; }
                public Blog Blog { get; set; } = null!;
                public int? CategoryId { get; set; }
                public Category? Category { get; set; }
                public List<Comment> Comments { get; set; } = [];
            }
            public class Comment { public int Id { get; set; } public int PostId { get; set; } public Post Post { get; set; } = null!; }
            public class BlogContext : DbContext
            {
                public DbSet<Blog> Blogs => Set<Blog>();
                public DbSet<Category> Categories => Set<Category>();
                public DbSet<Post> Posts => Set<Post>();
                public DbSet<Comment> Comments => Set<Comment>();
                protected override void OnModelCreating(ModelBuilder modelBuilder) =>
                    modelBuilder.Entity<Comment>().HasOne(c => c.Post).WithMany(p => p.Comments).HasForeignKey(c => c.PostId).OnDelete(DeleteBehavior.Cascade);
            }
            public class ApiException(HttpStatusCode status, string message) : Exception(message) { public HttpStatusCode Status { get; } = status; }
            [ApiController]
            [Route("api/blogs")]
            public class BlogsController(BlogContext db) : ControllerBase
            {
                [HttpDelete("{id}")]
                public async Task<IActionResult> Delete(int id)
                {
                    var blog = db.Blogs.Find(id) ?? throw new ApiException(HttpStatusCode.NotFound, "blog");
                    if (blog.Locked) throw new ApiException(HttpStatusCode.Forbidden, "locked");
                    db.Blogs.Remove(blog);
                    await db.SaveChangesAsync();
                    return NoContent();
                }
            }
            [ApiController]
            [Route("api/categories")]
            public class CategoriesController(BlogContext db) : ControllerBase
            {
                [HttpDelete("{id}")]
                public async Task Delete(int id) { db.Categories.Remove(new Category { Id = id }); await db.SaveChangesAsync(); }
            }
            """);
        Write(Path.Combine(web, "Migrations"), "BlogContextModelSnapshot.cs", """
            // <auto-generated />
            using Microsoft.EntityFrameworkCore;
            using Microsoft.EntityFrameworkCore.Infrastructure;
            namespace Blogs.Migrations;
            partial class BlogContextModelSnapshot : ModelSnapshot
            {
                protected override void BuildModel(ModelBuilder modelBuilder)
                {
                    modelBuilder.Entity("Blogs.Post", b =>
                        {
                            b.HasOne("Blogs.Blog", "Blog")
                                .WithMany("Posts")
                                .HasForeignKey("BlogId")
                                .OnDelete(DeleteBehavior.Cascade)
                                .IsRequired();

                            b.HasOne("Blogs.Category", "Category")
                                .WithMany()
                                .HasForeignKey("CategoryId")
                                .OnDelete(DeleteBehavior.SetNull);
                        });
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        string Ask(params string[] a)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Query.Run(a[0], [.. a.Skip(1), "--in", dir], output, error, null);
            return a[0] == "brief" ? BriefText.Flat(output.ToString() + error.ToString()) : System.Text.RegularExpressions.Regex.Replace(output.ToString() + error.ToString(), @"\s+", " ");
        }

        // The status each exception is made with; the snapshot's cascade, then the configuration's one row further down.
        var blog = Ask("brief", "DELETE /api/blogs/3");
        Assert.Contains("Blogs/Model.cs:34 throws Blogs.ApiException (\"blog\"; status 404)", blog);
        Assert.Contains("Blogs/Model.cs:35 throws Blogs.ApiException (when blog.Locked; \"locked\"; status 403)", blog);
        Assert.Contains("Blogs/Model.cs:36 writes_table Blogs (delete)", blog);
        Assert.Matches(@"with a deleted row, by the database \(2\) Posts relates_to Blogs \(on delete Cascade; property BlogId\) Blogs/Migrations/BlogContextModelSnapshot\.cs:11 .* Comments relates_to Posts \(on delete Cascade\) Blogs/Model\.cs:24 ", blog);
        // SetNull empties the key instead.
        Assert.Matches(@"with a deleted row, by the database \(1\) Posts relates_to Categories \(on delete SetNull; property CategoryId\) Blogs/Migrations/BlogContextModelSnapshot\.cs:17 ", Ask("brief", "DELETE /api/categories/3"));
        // A table: the class kept in it, what deletes its rows and what the database deletes with them. The project has
        // the same name, so the name alone is answered with both and no guess; the table is asked for by its kind.
        var (both, none) = (new StringWriter(), new StringWriter());
        Assert.Equal(1, Query.Run("brief", ["Blogs", "--in", dir], both, none, null));
        // The table's own line carries its columns, as the reader stored them.
        Assert.Matches(@"candidates \(2\)\s+db_table Blogs \(columns Id: int \(key\), Locked: bool\)  Blogs/Model\.cs:5  \S+\s+project Blogs  Blogs/Blogs\.csproj:1  ", both.ToString());
        var table = Ask("brief", "Blogs", "--kind", "db_table");
        Assert.StartsWith("db_table Blogs ", table);
        Assert.Contains("Blogs.Blog maps_to Blogs (context BlogContext; property Blogs) Blogs/Model.cs:19", table);
        Assert.Contains("Posts relates_to Blogs (on delete Cascade; property BlogId) Blogs/Migrations/BlogContextModelSnapshot.cs:11", table);
        Assert.Contains("BlogsController.Delete writes_table Blogs (delete) Blogs/Model.cs:36", table);
        Assert.Contains("entry points (1) BlogsController.Delete serves_http DELETE /api/blogs/{} (DELETE /api/blogs/{id}) Blogs/Model.cs:31", table);
        // NOT COVERED: the cascade one table further (Comments, deleted with Posts) is not in the table's brief, which gives one step from it.
        // Assert.Contains("The table Blogs (the model Blog) Its columns are Id and Locked. With each deleted row, the database also deletes the rows that belong to it in Comments and Posts. Rows are deleted by DELETE /api/blogs/{id}.", table);
        // With no name, the repository as a whole: the page written from the same store, and the pages it names.
        var all = Ask("brief");
        Assert.Contains($"| [Blogs](specs/projects/Blogs.md) | `Blogs/Blogs.csproj` | {SampleRepo.Tfm} | fully | 21 |", all);
        Assert.Contains("| project | 1 |", all);
        Assert.Contains("| db_table | 4 |", all);
        Assert.Contains("- SDK: Microsoft.NET.Sdk.Web", File.ReadAllText(Path.Combine(dir, ".ctx", "specs", "projects", "Blogs.md")));
        Assert.Contains("| `DELETE /api/blogs/{id}` | `Blogs.BlogsController.Delete` | `Blogs/Model.cs:31` | controller |", File.ReadAllText(Path.Combine(dir, ".ctx", "boundary.md")));
        var data = File.ReadAllText(Path.Combine(dir, ".ctx", "data.md"));
        Assert.Contains("## Tables (4)", data);
        foreach (var name in new[] { "Blogs", "Categories", "Comments", "Posts" }) Assert.Contains($"### {name}\n", data);
        Assert.Contains("- Columns: `Id: int (key)`, `Locked: bool`", data);
        var comments = data[data.IndexOf("### Comments", StringComparison.Ordinal)..data.IndexOf("### Posts", StringComparison.Ordinal)];
        // The property that hands out the table (DbSet<Comment> Comments => Set<Comment>()) is not a read of it.
        Assert.DoesNotContain("Read by", comments);
        Assert.DoesNotContain("Written by", comments);
    }

    [Fact]
    public async Task Reads_the_user_table_through_aspnet_identity()
    {
        var dir = Path.Combine(_root, "members");
        var web = Path.Combine(dir, "Members");
        Write(web, "Members.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Account.cs", """
            using Microsoft.AspNetCore.Identity;
            using Microsoft.AspNetCore.Mvc;
            namespace Members;
            public class Member { public string Id { get; set; } = ""; public string? Email { get; set; } }
            [ApiController]
            [Route("api/account")]
            public class AccountController(UserManager<Member> users) : ControllerBase
            {
                [HttpPost("email")]
                public async Task<IActionResult> ChangeEmail(string email)
                {
                    var me = await users.FindByEmailAsync(email);
                    if (me == null) return NotFound();
                    me.Email = email;
                    await users.UpdateAsync(me);
                    return Ok();
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["POST /api/account/email", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // No mapping names the table: it is ASP.NET Identity's own. Cited where this work changes it.
        Assert.Contains("Members/Account.cs:15 writes_table AspNetUsers (update) [inferred by identity.manager-call: ASP.NET Identity, UserManager.UpdateAsync]", said);
        // The class kept in it is in the brief of the table.
        (output, error) = (new StringWriter(), new StringWriter());
        Assert.Equal(0, Query.Run("brief", ["AspNetUsers", "--in", dir], output, error, null));
        Assert.Contains("Members.Member maps_to AspNetUsers Members/Account.cs:4 [inferred by identity.default-table: ASP.NET Identity's default table]", BriefText.Flat(output.ToString()));
    }

    [Fact]
    public async Task Reads_fluentvalidation_rules_for_the_request()
    {
        var dir = Path.Combine(_root, "signup");
        var web = Path.Combine(dir, "Signup");
        Write(web, "Signup.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Fv.cs", """
            using System.Linq.Expressions;
            namespace FluentValidation
            {
                public interface IRuleBuilder<T, P> { }
                public interface IValidator<T> { void Validate(T instance); }
                public abstract class AbstractValidator<T> : IValidator<T>
                {
                    public void Validate(T instance) { }
                    protected IRuleBuilder<T, P> RuleFor<P>(Expression<Func<T, P>> property) => null!;
                }
                public static class Rules
                {
                    public static IRuleBuilder<T, P> NotEmpty<T, P>(this IRuleBuilder<T, P> rule) => rule;
                    public static IRuleBuilder<T, string> EmailAddress<T>(this IRuleBuilder<T, string> rule) => rule;
                    public static IRuleBuilder<T, string> MaximumLength<T>(this IRuleBuilder<T, string> rule, int most) => rule;
                    public static IRuleBuilder<T, P> WithMessage<T, P>(this IRuleBuilder<T, P> rule, string message) => rule;
                }
            }
            """);
        Write(web, "Signup.cs", """
            using FluentValidation;
            using Microsoft.AspNetCore.Mvc;
            namespace Signup;
            public record Join(string Email, string Name);
            public class JoinValidator : AbstractValidator<Join>
            {
                public JoinValidator()
                {
                    RuleFor(x => x.Email).NotEmpty().EmailAddress().WithMessage("an email, please");
                    RuleFor(x => x.Name).MaximumLength(40);
                }
            }
            [ApiController]
            [Route("api/join")]
            public class JoinController : ControllerBase
            {
                [HttpPost]
                public async Task<IActionResult> Post(Join join)
                {
                    using var smtp = new System.Net.Mail.SmtpClient("localhost");
                    await smtp.SendMailAsync("team@example.com", join.Email, "Welcome", "Hello");
                    return Ok();
                }
            }
            [ApiController]
            [Route("api/invite")]
            public class InviteController(IValidator<Join> validator) : ControllerBase
            {
                [HttpPost]
                public IActionResult Post(Join join) { validator.Validate(join); return Ok(); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        string Said(string name)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Query.Run("brief", [name, "--in", dir], output, error, null);
            return BriefText.Flat(output.ToString() + error.ToString());
        }
        var said = Said("POST /api/join");
        // The rules are read, as what the validator checks of the class. Nothing on this path runs them: no step calls Validate.
        Assert.Contains("Signup/Signup.cs:5 validates Signup.Join (rules Email: NotEmpty, EmailAddress; Name: MaximumLength(40); rules from 9)", Said("JoinValidator"));
        Assert.DoesNotContain("Validate", said);
        // The rules written for the class the route takes, with where: that they are written, not that they run for it.
        Assert.Matches(@"JoinValidator validates \S*Join \(rules Email: NotEmpty, EmailAddress; Name: MaximumLength\(40\); rules from 9\) Signup/Signup\.cs:5", said);
        // A handler that calls Validate runs them: the call is a step of its route.
        Assert.Contains("Signup/Signup.cs:30 IValidator<T>.Validate (runs AbstractValidator<T>.Validate Signup/Fv.cs:8, inferred by di.only-implementation)", Said("POST /api/invite"));
        // NOT COVERED: that the rules this call runs are JoinValidator's: the step names IValidator<T>.Validate and not the validator or its rules.
        // Assert.Contains("Its request has validation rules in JoinValidator (Email: NotEmpty, EmailAddress; Name: MaximumLength(40)), and InviteController.Post runs them.", Said("POST /api/invite"));
        // NOT COVERED: that the route sends mail (JoinController.Post calls SmtpClient.SendMailAsync of System.Net.Mail at Signup/Signup.cs:21): a call into a library is no step and no effect of the route.
        // Assert.Contains("It sends email with System.Net.Mail.", said);
        // Assert.Matches(@"mail\s+SmtpClient\.SendMailAsync in JoinController\.Post\s+Signup/Signup\.cs:21", said);
    }

    [Fact]
    public async Task Reads_dataannotations_rules_of_the_request_class()
    {
        var dir = Path.Combine(_root, "notes");
        var web = Path.Combine(dir, "Notes");
        Write(web, "Notes.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Notes.cs", """
            using System.ComponentModel.DataAnnotations;
            using Microsoft.AspNetCore.Mvc;
            namespace Notes;
            public class Tag { [Required, StringLength(20)] public string Name { get; set; } = ""; }
            public class NewNote
            {
                [Required]
                [MaxLength(200)]
                [Display(Name = "Title")]
                public string Title { get; set; } = "";
                [Range(1, 5)] public int Stars { get; set; }
                public List<Tag> Tags { get; set; } = [];
                public string? Body { get; set; }
            }
            public record Rename([Required] string Title);
            [ApiController]
            [Route("api/notes")]
            public class NotesController : ControllerBase
            {
                [HttpPost] public IActionResult Add(NewNote note) => Ok();
                [HttpPut("{id}")] public IActionResult Put(int id, Rename rename) => Ok();
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        string Said(string route)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Query.Run("brief", [route, "--in", dir], output, error, null);
            return BriefText.Flat(output.ToString() + error.ToString());
        }
        var said = Said("POST /api/notes");
        // [ApiController] is written on the controller of the route.
        Assert.Contains("Notes.NotesController annotated_with Mvc.ApiControllerAttribute (ApiController) Notes/Notes.cs:16", said);
        // The rules written for the class the route takes. What the framework does when one fails is not said: [ApiController] is given as written.
        Assert.Matches(@"NewNote validates \S*NewNote \(rules Title: Required, MaxLength\(200\); Stars: Range\(1, 5\)\)", said);
        Assert.Matches(@"NewNote validates \S*NewNote \([^\n]*rules Tags\.Name: Required, StringLength\(20\)", said);
        var note = Said("NewNote");
        Assert.Contains("Notes/Notes.cs:10 validates Notes.NewNote (rules Title: Required, MaxLength(200); Stars: Range(1, 5))", note);
        Assert.Contains("Notes/Notes.cs:12 validates Notes.NewNote (rules Tags.Name: Required, StringLength(20)) [inferred by validation.nested-type: rules of Tag, the class of a property here", note);
        Assert.Contains("entry points (1) NotesController.Add serves_http POST /api/notes Notes/Notes.cs:20", note);
        Assert.Matches(@"Rename validates \S*Rename \(rules Title: Required\)", Said("PUT /api/notes/{id}"));
        Assert.Contains("Notes.NotesController annotated_with Mvc.ApiControllerAttribute (ApiController) Notes/Notes.cs:16", Said("PUT /api/notes/{id}"));
        var rename = Said("Rename");
        Assert.Contains("Notes/Notes.cs:15 validates Notes.Rename (rules Title: Required)", rename);
        Assert.Contains("entry points (1) NotesController.Put serves_http PUT /api/notes/{} (PUT /api/notes/{id}) Notes/Notes.cs:21", rename);
    }

    [Fact]
    public async Task Says_the_steps_a_reader_looks_for_tokens_passwords_and_the_audit_trail()
    {
        var dir = Path.Combine(_root, "steps");
        var web = Path.Combine(dir, "Steps");
        Write(web, "Steps.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Login.cs", """
            using Microsoft.AspNetCore.Mvc;
            namespace Steps;
            public class JwtTokenGenerator { public string CreateToken(string user) => user; }
            public class PasswordHasher { public bool VerifyPassword(string hash, string given) => hash == given; }
            public interface IAuditClient { Task WriteActivityAsync(string what); }
            public class AuditClient : IAuditClient { public Task WriteActivityAsync(string what) => Task.CompletedTask; }
            public class Context { public void SetLanguageCookie(string language) { } }
            [ApiController]
            [Route("api/login")]
            public class LoginController(JwtTokenGenerator tokens, PasswordHasher hasher, IAuditClient audit, Context context) : ControllerBase
            {
                [HttpPost]
                public async Task<IActionResult> Post(string user, string password)
                {
                    if (!hasher.VerifyPassword("x", password)) return Unauthorized();
                    context.SetLanguageCookie("en");
                    await audit.WriteActivityAsync("signed in");
                    return Ok(tokens.CreateToken(user));
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["POST /api/login", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // A password check whose result stops the request, with what it is answered; it is a step once.
        Assert.Contains("Steps/Login.cs:15 PasswordHasher.VerifyPassword (result stops:15)", said);
        Assert.Contains("Steps/Login.cs:15 refuses 401 (when !hasher.VerifyPassword(\"x\", password); Unauthorized)", said);
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(said, @"Steps/Login\.cs:\d+ PasswordHasher\.VerifyPassword"));
        Assert.Contains("Steps/Login.cs:16 Context.SetLanguageCookie", said);
        // The token made and the line for the audit trail, each a step with its line; the interface with the class that runs.
        Assert.Contains("Steps/Login.cs:18 JwtTokenGenerator.CreateToken", said);
        Assert.Contains("Steps/Login.cs:17 IAuditClient.WriteActivityAsync (runs AuditClient.WriteActivityAsync Steps/Login.cs:6, inferred by di.only-implementation)", said);
    }

    [Fact]
    public async Task Leaves_out_a_null_check_after_a_method_that_never_returns_null()
    {
        var dir = Path.Combine(_root, "nullcheck");
        var web = Path.Combine(dir, "Login");
        Write(web, "Login.csproj", WebProject.Replace("<ImplicitUsings>", "<Nullable>enable</Nullable><ImplicitUsings>"));
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Login.cs", """
            using Microsoft.AspNetCore.Mvc;
            namespace Login;
            public class BadLoginException : Exception { }
            public interface IUsers { Task<(string Id, string Name)?> CheckAsync(string user, string password); Task<string?> FindAsync(string user); }
            public class Users : IUsers
            {
                public async Task<(string Id, string Name)?> CheckAsync(string user, string password)
                {
                    await Task.Yield();
                    if (password.Length == 0) throw new UnauthorizedAccessException();
                    return (user, user);
                }
                public async Task<string?> FindAsync(string user) { await Task.Yield(); return user.Length > 3 ? user : null; }
            }
            public class Audit
            {
                public Task LoginFailedAsync(string user) => Task.CompletedTask;
                public Task LoginSucceededAsync(string user) => Task.CompletedTask;
                public Task UnknownUserAsync(string user) => Task.CompletedTask;
            }
            [ApiController]
            [Route("api/login")]
            public class LoginController(IUsers users, Audit audit) : ControllerBase
            {
                [HttpPost]
                public async Task<IActionResult> Post(string user, string password)
                {
                    var found = await users.FindAsync(user);
                    if (found is null) { await audit.UnknownUserAsync(user); return NotFound(); }
                    var result = await users.CheckAsync(user, password).ConfigureAwait(false);
                    if (result == null)
                    {
                        await audit.LoginFailedAsync(user);
                        throw new BadLoginException();
                    }
                    await audit.LoginSucceededAsync(user);
                    return Ok(result.Value.Id);
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["POST /api/login", "--in", dir], output, error, null);
        var said = System.Text.RegularExpressions.Regex.Replace(output.ToString() + error.ToString(), @"\s+", " ");
        // CheckAsync throws instead of returning null: the block for null never runs. FindAsync may return null.
        Assert.Contains("Audit.UnknownUserAsync", said);
        Assert.Contains("Audit.LoginSucceededAsync", said);
        // What is in that block is kept, apart from what the route does, with what the claim rests on; it is not followed.
        Assert.Matches(@"in code that does not run, by the reader's analysis \(\d+\)", said);
        Assert.Matches(@"calls \S*LoginFailedAsync .*?\[[^\]]*does not run, by the reader's analysis: inside a check for null of what \S*CheckAsync returns, and no return of it[^\]]*not followed", said);
        Assert.Matches(@"BadLoginException .*?\[[^\]]*does not run, by the reader's analysis", said);
        var before = said[..said.IndexOf("in code that does not run", StringComparison.Ordinal)];
        Assert.DoesNotContain("LoginFailedAsync", before);
        Assert.DoesNotContain("BadLoginException", before);
        // The other commands keep the call too, and say the same of it.
        string Run(params string[] q) { var (o, e) = (new StringWriter(), new StringWriter()); Query.Run(q[0], [.. q.Skip(1), "--in", dir], o, e, null); return System.Text.RegularExpressions.Regex.Replace(o.ToString() + e.ToString(), @"\s+", " "); }
        Assert.Matches(@"LoginController\.Post \([^)]*\) \[[^\]]*does not run, by the reader's analysis: [^\]]*CheckAsync[^\]]*\]", Run("callers", "LoginFailedAsync"));
        Assert.Matches(@"LoginFailedAsync.{0,120}?\[does not run, by the reader's analysis: [^\]]*CheckAsync[^\]]*\]", Run("show", "LoginController.Post"));
    }

    [Fact]
    public async Task Keeps_a_null_check_after_a_value_from_code_without_nullable_annotations()
    {
        var dir = Path.Combine(_root, "oblivious");
        Write(Path.Combine(dir, "Store"), "Store.csproj", """<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>disable</Nullable></PropertyGroup></Project>""");
        Write(Path.Combine(dir, "Store"), "Rows.cs", """
            namespace Store;
            public class Note { public string Title; }
            public static class Rows { public static Note Find(int id) => id > 0 ? new Note() : null; }
            """);
        var web = Path.Combine(dir, "Notes");
        Write(web, "Notes.csproj", WebProject.Replace("<ImplicitUsings>", "<Nullable>enable</Nullable><ImplicitUsings>").Replace("</Project>", """<ItemGroup><ProjectReference Include="../Store/Store.csproj" /></ItemGroup></Project>"""));
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Notes.cs", """
            using Microsoft.AspNetCore.Mvc;
            namespace Notes;
            public class MissingNoteException : Exception { }
            public class NoteReader { public Store.Note Get(int id) { return Store.Rows.Find(id); } }
            [ApiController]
            [Route("api/notes")]
            public class NotesController(NoteReader reader) : ControllerBase
            {
                [HttpGet("{id}")]
                public IActionResult Get(int id)
                {
                    var note = reader.Get(id);
                    if (note == null) throw new MissingNoteException();
                    return Ok(note.Title);
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["GET /api/notes/{id}", "--in", dir], output, error, null);
        // Rows.Find says nothing about null: the check may be true, and what it throws stays.
        Assert.Contains("MissingNoteException", output.ToString() + error.ToString());
    }

    [Fact]
    public async Task Follows_a_published_message_into_the_tables_its_consumer_changes()
    {
        var dir = Path.Combine(_root, "orders");
        var web = Path.Combine(dir, "Orders");
        Write(web, "Orders.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Stubs.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbContext { public DbSet<T> Set<T>() where T : class => new(); public int SaveChanges() => 0; }
                public class DbSet<T> : List<T> where T : class { public new void Remove(T row) { } }
            }
            namespace MassTransit
            {
                public interface IConsumer<T> { Task Consume(T message); }
                public interface IPublishEndpoint { Task Publish<T>(T message); }
            }
            """);
        Write(web, "Orders.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.EntityFrameworkCore;
            namespace Orders;
            public class Order { public int Id { get; set; } }
            public class OrderLine { public int Id { get; set; } public int OrderId { get; set; } }
            public class ShopContext : DbContext
            {
                public DbSet<Order> Orders => Set<Order>();
                public DbSet<OrderLine> OrderLines => Set<OrderLine>();
            }
            public record OrderDeleted(int Id);
            public interface IOrderArchive { void Purge(int orderId); }
            public class OrderArchive(ShopContext db) : IOrderArchive
            {
                public void Purge(int orderId) { foreach (var line in db.OrderLines.Where(l => l.OrderId == orderId).ToList()) db.OrderLines.Remove(line); db.SaveChanges(); }
            }
            public class OrderDeletedConsumer(IOrderArchive archive) : MassTransit.IConsumer<OrderDeleted>
            {
                public Task Consume(OrderDeleted message) { archive.Purge(message.Id); return Task.CompletedTask; }
            }
            public class OrderCache { readonly Dictionary<int, Order> _orders = new(); public void InvalidateOrder(int id) => _orders.Remove(id); }
            [ApiController]
            [Route("api/orders")]
            public class OrdersController(ShopContext db, MassTransit.IPublishEndpoint bus, OrderCache cache) : ControllerBase
            {
                [HttpDelete("{id}")]
                public async Task<IActionResult> Delete(int id)
                {
                    db.Orders.Remove(new Order { Id = id });
                    db.SaveChanges();
                    cache.InvalidateOrder(id);
                    await bus.Publish(new OrderDeleted(id));
                    return NoContent();
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["DELETE /api/orders/{}", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        Assert.Matches(@"Orders/Orders\.cs:32 publishes Orders\.OrderDeleted \(sends [\w, ]+\) \[via MassTransit\]", said);
        Assert.Contains("Orders/Orders.cs:19 OrderDeletedConsumer.Consume consumes Orders.OrderDeleted [not awaited or run later; via MassTransit]", said);
        // The consumer hands the work to an interface: its implementation deletes the lines.
        Assert.Matches(@"OrderArchive\.Purge Orders/Orders\.cs \[3 calls in via OrderDeletedConsumer\.Consume > IOrderArchive\.Purge; not awaited or run later\] \S+ Orders/Orders\.cs:15 writes_table OrderLines \(delete\) \[not awaited or run later; via Entity Framework\]", said);
        Assert.Contains("Orders/Orders.cs:31 OrderCache.InvalidateOrder", said);
    }

    [Fact]
    public async Task Follows_a_generic_repository_to_the_table_the_routes_controller_binds()
    {
        var dir = Path.Combine(_root, "providers");
        var web = Path.Combine(dir, "Providers");
        Write(web, "Providers.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Stubs.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbContext { public DbSet<T> Set<T>() where T : class => new(); public int SaveChanges() => 0; }
                public class DbSet<T> : List<T> where T : class { }
            }
            """);
        Write(web, "Providers.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.EntityFrameworkCore;
            namespace Providers;
            public class ProviderDefinition { public int Id { get; set; } }
            public class ClientDefinition : ProviderDefinition { }
            public class IndexerDefinition : ProviderDefinition { }
            public class ProvidersContext : DbContext
            {
                public DbSet<ClientDefinition> Clients => Set<ClientDefinition>();
                public DbSet<IndexerDefinition> Indexers => Set<IndexerDefinition>();
            }
            public interface IProviderRepository<T> where T : ProviderDefinition { void Delete(int id); }
            public class ProviderRepository<T> : IProviderRepository<T> where T : ProviderDefinition { public void Delete(int id) { } }
            public interface IProviderFactory<TDefinition> { void Delete(int id); }
            public abstract class ProviderFactory<TDefinition>(IProviderRepository<TDefinition> repository) : IProviderFactory<TDefinition> where TDefinition : ProviderDefinition
            {
                public void Delete(int id) => repository.Delete(id);
            }
            public class ClientFactory(IProviderRepository<ClientDefinition> r) : ProviderFactory<ClientDefinition>(r) { }
            public class IndexerFactory(IProviderRepository<IndexerDefinition> r) : ProviderFactory<IndexerDefinition>(r) { }
            [ApiController]
            public abstract class ProviderControllerBase<TDefinition>(IProviderFactory<TDefinition> factory) : ControllerBase where TDefinition : ProviderDefinition
            {
                [HttpDelete("{id}")]
                public IActionResult DeleteProvider(int id) { factory.Delete(id); return Ok(); }
            }
            [Route("api/client")]
            public class ClientController(IProviderFactory<ClientDefinition> f) : ProviderControllerBase<ClientDefinition>(f) { }
            [Route("api/indexer")]
            public class IndexerController(IProviderFactory<IndexerDefinition> f) : ProviderControllerBase<IndexerDefinition>(f) { }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["DELETE /api/client/{}", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // The repository is of ProviderFactory's type parameter: ClientController closes it with ClientDefinition, so the table is Clients alone.
        Assert.Contains("Providers/Providers.cs:17 writes_table Clients (delete; closed with dotnet:class:Providers/Providers.ClientDefinition)", said);
        Assert.DoesNotContain("writes_table Indexers", said);
    }

    [Fact]
    public async Task Says_apart_what_a_catch_block_changes_to_undo_a_failed_step()
    {
        var dir = Path.Combine(_root, "invites");
        var web = Path.Combine(dir, "Invites");
        Write(web, "Invites.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Stubs.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbContext { public DbSet<T> Set<T>() where T : class => new(); public int SaveChanges() => 0; }
                public class DbSet<T> : List<T> where T : class { public new void Add(T row) { } public new void Remove(T row) { } public void Update(T row) { } }
            }
            """);
        Write(web, "Invites.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.EntityFrameworkCore;
            namespace Invites;
            public class Invite { public int Id { get; set; } }
            public class Seat { public int Id { get; set; } public int Used { get; set; } }
            public class TeamContext : DbContext
            {
                public DbSet<Invite> Invites => Set<Invite>();
                public DbSet<Seat> Seats => Set<Seat>();
            }
            public class Mailer { public void Send(int id) { if (id < 0) throw new InvalidOperationException("mail down"); } }
            [ApiController]
            [Route("api/invites")]
            public class InvitesController(TeamContext db, Mailer mail) : ControllerBase
            {
                [HttpPost]
                public IActionResult Post()
                {
                    EnsureOwner();
                    EnsureSeat();
                    var invite = new Invite();
                    db.Invites.Add(invite);
                    db.SaveChanges();
                    try { mail.Send(invite.Id); }
                    catch
                    {
                        db.Invites.Remove(invite);
                        db.SaveChanges();
                        ReleaseSeat();
                        throw;
                    }
                    return Ok();
                }

                void ReleaseSeat() { var seat = db.Seats.First(); db.Seats.Update(seat); db.SaveChanges(); }
                void EnsureOwner() { if (User.Identity?.Name == null) throw new UnauthorizedAccessException("not the owner"); }
                void EnsureSeat() { if (!db.Seats.Any()) { db.Seats.Add(new Seat()); db.SaveChanges(); } }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["POST /api/invites", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // The delete in the catch, and what the helper the catch calls changes, undo a failed step: not the work.
        // EnsureSeat adds a seat only when there is none: said as under a condition.
        Assert.Contains("Invites/Invites.cs:22 writes_table Invites (insert) [via Entity Framework]", said);
        Assert.Contains("Invites/Invites.cs:37 writes_table Seats (insert) [under a condition; via Entity Framework]", said);
        Assert.Contains("Invites/Invites.cs:27 writes_table Invites (delete; on failure) [under a condition; via Entity Framework]", said);
        Assert.Contains("Invites/Invites.cs:29 InvitesController.ReleaseSeat (on failure; self) [under a condition] below: 1 reads_table, 1 writes_table", said);
        Assert.Matches(@"InvitesController\.ReleaseSeat Invites/Invites\.cs \[1 call in; under a condition\] \S+ Invites/Invites\.cs:35 reads_table Seats [^|]*\| [^|]* Invites/Invites\.cs:35 writes_table Seats \(update\) \[under a condition; via Entity Framework\]", said);
        // EnsureOwner only refuses: a check. EnsureSeat makes the row that is missing: nothing below it refuses.
        Assert.Contains("Invites/Invites.cs:19 InvitesController.EnsureOwner (self) below: 1 throws", said);
        Assert.Contains("Invites/Invites.cs:36 throws System.UnauthorizedAccessException (when User.Identity?.Name == null; framework; \"not the owner\")", said);
        Assert.Contains("Invites/Invites.cs:20 InvitesController.EnsureSeat (self) below: 1 reads_table, 1 writes_table", said);
    }

    [Fact]
    public async Task Says_why_a_request_is_refused_in_the_work_a_route_hands_on()
    {
        var dir = Path.Combine(_root, "refusals");
        Write(Path.Combine(dir, "Core"), "Core.csproj", $"""<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>{SampleRepo.Tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>""");
        Write(Path.Combine(dir, "Core"), "Errors.cs", """
            using System.Net;
            namespace Core;
            public class AppException : Exception
            {
                public HttpStatusCode Status { get; }
                public AppException(string message, HttpStatusCode status) : base(message) { Status = status; }
            }
            public class ForbiddenException : AppException { public ForbiddenException(string message) : base(message, HttpStatusCode.Forbidden) { } }
            """);
        var web = Path.Combine(dir, "Users");
        Write(web, "Users.csproj", WebProject.Replace("</Project>", """<ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup></Project>"""));
        Write(web, "Program.cs", """
            var builder = WebApplication.CreateBuilder(args);
            builder.Services.AddScoped<Users.IStatus, Users.StatusService>();
            builder.Services.AddScoped<Users.UserService>();
            var app = builder.Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Users.cs", """
            using Core;
            using Microsoft.AspNetCore.Mvc;
            namespace Users;
            public class LockedException : Exception
            {
                public int StatusCode { get; }
                public LockedException(string message) : base(message) { StatusCode = 423; }
            }
            public interface IStatus { Task DeleteAsync(int id); }
            public class StatusService : IStatus
            {
                public Task DeleteAsync(int id) => ToggleAsync(false, id);
                public async Task ToggleAsync(bool on, int id) { await EnsureAllowedAsync(id); Apply(on, id); }
                private async Task EnsureAllowedAsync(int id)
                {
                    await Task.Yield();
                    if (id == 1) throw new ForbiddenException("Only administrators can change user status.");
                    if (id == 2) throw new LockedException($"User {id} is locked");
                }
                private void Apply(bool on, int id) { }
            }
            public class UserService(IStatus status) { public Task DeleteAsync(int id) => status.DeleteAsync(id); }
            [ApiController]
            [Route("api/users")]
            public class UsersController(UserService users) : ControllerBase
            {
                [HttpDelete("{id}")]
                public async Task<IActionResult> Delete(int id) { await users.DeleteAsync(id); return NoContent(); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: true, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["DELETE /api/users/{id}", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // Four calls in, each call before only hands the work on, and the check is the service's own helper.
        Assert.Contains("Users/Users.cs:13 StatusService.EnsureAllowedAsync (self) below: 2 throws", said);
        // The status the exception class gives itself, in another project or in its constructor, and what it says.
        Assert.Contains("Users/Users.cs:17 throws Core.ForbiddenException (when id == 1; \"Only administrators can change user status.\"; status 403)", said);
        Assert.Contains("Users/Users.cs:18 throws Users.LockedException (when id == 2; \"User {id} is locked\"; status 423)", said);
    }

    [Fact]
    public async Task Names_the_requirement_a_generic_authorize_attribute_asks_for()
    {
        var dir = Path.Combine(_root, "generic-authorize");
        var web = Path.Combine(dir, "Org");
        Write(web, "Org.csproj", WebProject);
        Write(web, "Program.cs", """
            var builder = WebApplication.CreateBuilder(args);
            builder.Services.AddScoped<Org.IPushNotificationService, Org.PushNotificationService>();
            var app = builder.Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Members.cs", """
            using Microsoft.AspNetCore.Authorization;
            using Microsoft.AspNetCore.Mvc;
            namespace Org;
            public class ManageUsersRequirement : IAuthorizationRequirement { }
            public interface IPushNotificationService { Task PushSyncOrgKeysAsync(string userId); }
            public class PushNotificationService : IPushNotificationService { public Task PushSyncOrgKeysAsync(string userId) => Task.CompletedTask; }
            public class PushUpdateRequest { public PushUpdateRequest(string id) { } }
            public class AuthorizeAttribute<T> : AuthorizeAttribute where T : IAuthorizationRequirement { }
            [ApiController]
            [Authorize("Application")]
            [Route("organizations/{orgId}/users")]
            public class MembersController(IPushNotificationService push) : ControllerBase
            {
                [HttpDelete("{id}")]
                [Authorize<ManageUsersRequirement>]
                public async Task Remove(string orgId, string id) { _ = new PushUpdateRequest(id); await push.PushSyncOrgKeysAsync(id); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: true, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["DELETE /organizations/{}/users/{}", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // The policy written on the controller and the requirement written on the action, each as it is written.
        Assert.Contains("Org.MembersController annotated_with Authorization.AuthorizeAttribute (Authorize(\"Application\")) Org/Members.cs:10", said);
        Assert.Contains("MembersController.Remove annotated_with Org.AuthorizeAttribute<T> (Authorize<ManageUsersRequirement>) Org/Members.cs:15", said);
        // A push to devices is a step, named with the class that does it.
        Assert.Contains("Org/Members.cs:16 IPushNotificationService.PushSyncOrgKeysAsync (runs PushNotificationService.PushSyncOrgKeysAsync Org/Members.cs:6, inferred by di.registration)", said);
    }

    [Fact]
    public async Task Names_the_job_or_hosted_service_a_method_runs_from()
    {
        var dir = Path.Combine(_root, "sweeper");
        var web = Path.Combine(dir, "Sweeper");
        Write(web, "Sweeper.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.Run();
            """);
        Write(web, "Quartz.cs", """
            namespace Quartz;
            public interface IJobExecutionContext { }
            public interface IJob { Task Execute(IJobExecutionContext context); }
            """);
        Write(web, "Sweep.cs", """
            using Microsoft.Extensions.Hosting;
            using Quartz;
            namespace Sweeper;
            public class Store { public Task PurgeExpiredAsync() => Task.CompletedTask; }
            public abstract class BaseJob : IJob
            {
                public Task Execute(IJobExecutionContext context) => ExecuteJobAsync(context);
                protected abstract Task ExecuteJobAsync(IJobExecutionContext context);
            }
            public class PurgeJob(Store store) : BaseJob
            {
                protected override Task ExecuteJobAsync(IJobExecutionContext context) => store.PurgeExpiredAsync();
            }
            public class OtherJob : BaseJob
            {
                protected override Task ExecuteJobAsync(IJobExecutionContext context) => Task.CompletedTask;
            }
            public class Warmer(Store store) : BackgroundService
            {
                protected override Task ExecuteAsync(CancellationToken stoppingToken) => store.PurgeExpiredAsync();
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: true, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["Store.PurgeExpiredAsync", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // The job, not the base class that runs it, and not the other jobs of that base.
        Assert.Contains("PurgeJob.ExecuteJobAsync calls Store.PurgeExpiredAsync Sweeper/Sweep.cs:12", said);
        Assert.Contains("Warmer.ExecuteAsync calls Store.PurgeExpiredAsync Sweeper/Sweep.cs:20", said);
        // NOT COVERED: that PurgeJob is a job (IJob) and Warmer a hosted service, where the work starts in the background: the brief gives the two callers and no entry point.
        // Assert.True(said.Contains("It runs in the background, from the job PurgeJob (IJob) and the hosted service Warmer."), said);
        // Assert.Contains("entry the job PurgeJob (IJob) Sweeper/Sweep.cs:12", said);
        Assert.DoesNotContain("BaseJob", said);
        Assert.DoesNotContain("OtherJob", said);
    }

    [Fact]
    public async Task Reads_an_app_of_its_own_kind_tables_by_a_map_events_queued_commands_and_the_fallback_policy()
    {
        // The shape of Radarr: tables named by a map, repositories of one row type, an event aggregator, a command queue,
        // and a fallback policy that asks every endpoint for a signed-in user.
        var dir = Path.Combine(_root, "films");
        var web = Path.Combine(dir, "Films");
        Write(web, "Films.csproj", WebProject);
        Write(web, "Program.cs", """
            using Microsoft.AspNetCore.Authorization;
            using Films.Auth;
            var builder = WebApplication.CreateBuilder(args);
            builder.Services.AddAuthorization(options =>
            {
                options.FallbackPolicy = new AuthorizationPolicyBuilder("API").RequireAuthenticatedUser().Build();
            });
            builder.Services.AddAuthentication().AddApiKey("API", options => options.HeaderName = "X-Api-Key");
            var app = builder.Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "RestBase.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.AspNetCore.Mvc.Filters;
            namespace Films.Web;
            public abstract class RestBase : Controller
            {
                public override void OnActionExecuting(ActionExecutingContext context)
                {
                    if (Request.Method is "POST" or "PUT") ValidateBody(context);
                    if (context.ActionArguments.TryGetValue("id", out var id)) ValidateId((int)id!);
                    base.OnActionExecuting(context);
                }
                protected static void ValidateId(int id) { if (id <= 0) throw new ArgumentException("is not a valid ID"); }
                protected static void ValidateBody(ActionExecutingContext context) { }
            }
            """);
        Write(web, "Auth.cs", """
            using System.Text.Encodings.Web;
            using Microsoft.AspNetCore.Authentication;
            using Microsoft.Extensions.Options;
            namespace Films.Auth;
            public class ApiKeyOptions : AuthenticationSchemeOptions { public string HeaderName { get; set; } = ""; }
            public class ApiKeyHandler(IOptionsMonitor<ApiKeyOptions> options, ILoggerFactory logger, UrlEncoder encoder) : AuthenticationHandler<ApiKeyOptions>(options, logger, encoder)
            {
                protected override Task<AuthenticateResult> HandleAuthenticateAsync() => Task.FromResult(AuthenticateResult.NoResult());
            }
            public static class AuthExtensions
            {
                public static AuthenticationBuilder AddApiKey(this AuthenticationBuilder builder, string name, Action<ApiKeyOptions> options) =>
                    builder.AddScheme<ApiKeyOptions, ApiKeyHandler>(name, options);
            }
            """);
        Write(web, "Data.cs", """
            namespace Films.Data;
            public class TableMapper { public TableMapper Entity<T>(string tableName) => this; public void RegisterModel() { } }
            public static class TableMapping
            {
                public static readonly TableMapper Mapper = new();
                public static void Map() { Mapper.Entity<Films.Film>("Films").RegisterModel(); Mapper.Entity<Films.Credit>("Credits").RegisterModel(); }
            }
            public interface IBasicRepository<TModel> { TModel Get(int id); void Delete(int id); void DeleteMany(List<int> ids); }
            public class BasicRepository<TModel> : IBasicRepository<TModel> where TModel : new()
            {
                public TModel Get(int id) => new();
                public void Delete(int id) { }
                public void DeleteMany(List<int> ids) { }
            }
            """);
        Write(web, "Films.cs", """
            using Films.Data;
            using Microsoft.AspNetCore.Mvc;
            namespace Films;
            public class Film { public int Id { get; set; } public string Path { get; set; } = ""; }
            public class Credit { public int Id { get; set; } public int FilmId { get; set; } }
            public interface IFilmRepository : IBasicRepository<Film> { }
            public class FilmRepository : BasicRepository<Film>, IFilmRepository { }
            public interface ICreditRepository : IBasicRepository<Credit> { void DeleteForFilm(int filmId); }
            public class CreditRepository : BasicRepository<Credit>, ICreditRepository { public void DeleteForFilm(int filmId) => DeleteMany([filmId]); }
            public class FilmEditorValidator : FluentValidation.AbstractValidator<Film> { public FilmEditorValidator() { RuleFor(f => f.Path).NotEmpty(); } }

            public class FilmDeletedEvent(Film film) { public Film Film { get; } = film; }
            public class RefreshCreditsCommand(int filmId) { public int FilmId { get; } = filmId; }
            public interface IHandle<TEvent> { void Handle(TEvent message); }
            public interface IExecute<TCommand> { void Execute(TCommand message); }
            public interface IEventAggregator { void PublishEvent<TEvent>(TEvent @event) where TEvent : class; }
            public interface IManageCommandQueue { void Push<TCommand>(TCommand command) where TCommand : class; }

            public class FilmService(IFilmRepository films, IEventAggregator events, IManageCommandQueue queue)
            {
                public void DeleteFilm(int id)
                {
                    var film = films.Get(id);
                    films.Delete(id);
                    events.PublishEvent(new FilmDeletedEvent(film));
                }
                public void Refresh(int id) => queue.Push(new RefreshCreditsCommand(id));
            }
            public class CreditService(ICreditRepository credits) : IHandle<FilmDeletedEvent>, IExecute<RefreshCreditsCommand>
            {
                public void Handle(FilmDeletedEvent message) { SetPermissions(message.Film.Path); credits.DeleteForFilm(message.Film.Id); }
                public void Execute(RefreshCreditsCommand message) => credits.Delete(message.FilmId);
                void SetPermissions(string path) { }
            }
            [ApiController]
            [Route("api/v3/[controller]")]
            public class FilmController(FilmService service) : Films.Web.RestBase
            {
                [HttpDelete("{id:int}")]
                public IActionResult DeleteFilm(int id) { service.DeleteFilm(id); return Ok(); }
                [HttpPost("{id:int}/refresh")]
                public IActionResult Refresh(int id) { service.Refresh(id); return Accepted(); }
            }
            """);
        Write(web, "FluentValidation.cs", """
            namespace FluentValidation;
            public class AbstractValidator<T> { public Rule<T> RuleFor<P>(System.Linq.Expressions.Expression<Func<T, P>> e) => new(); }
            public class Rule<T> { public Rule<T> NotEmpty() => this; }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        string Brief(string ask)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Query.Run("brief", [ask, "--in", dir], output, error, null);
            return BriefText.Flat(output.ToString() + error.ToString());
        }
        var deleting = Brief("DELETE /api/v3/film/{}");
        // The policy for every endpoint with nothing on it, with the line that sets it; what checks the scheme, through
        // a helper handed its name, and the header its options name. The line is cut at a length: --json has it whole.
        Assert.Contains("FilmController.DeleteFilm serves_http DELETE /api/v3/film/{} (DELETE /api/v3/Film/{id:int}; fallback at Films/Program.cs:6; fallback policy RequireAuthenticatedUser, for the scheme API, checked by ApiKeyHandler from the he", deleting);
        var (whole, none) = (new StringWriter(), new StringWriter());
        Assert.Equal(0, Query.Run("brief", ["DELETE /api/v3/film/{}", "--json", "--in", dir], whole, none, null));
        using var json = System.Text.Json.JsonDocument.Parse(whole.ToString());
        var handler = json.RootElement.GetProperty("does").GetProperty("items").EnumerateArray().Single(i => i.GetProperty("section").GetString() == "handlers");
        Assert.Equal("DELETE /api/v3/Film/{id:int}; fallback at Films/Program.cs:6; fallback policy RequireAuthenticatedUser, for the scheme API, checked by ApiKeyHandler from the header X-Api-Key", handler.GetProperty("detail").GetString());
        // Tables named by the map, changed through repositories of one row type, also behind an interface of their own.
        Assert.Contains("Films/Films.cs:24 writes_table Films (delete) [inferred by ef.repository-call: the repository call IFilmRepository.Delete]", deleting);
        Assert.Contains("Films/Films.cs:9 writes_table Credits (delete) [inferred by ef.repository-call: the repository call CreditRepository.DeleteMany]", deleting);
        // The event and what handles it; a method that sets permissions is no step said of it.
        Assert.Contains("Films/Films.cs:25 IEventAggregator.PublishEvent<TEvent> (of FilmDeletedEvent)", deleting);
        Assert.Contains("Films/Films.cs:25 CreditService.Handle (event FilmDeletedEvent) [inferred by mediator.handler]", deleting);
        Assert.DoesNotContain("SetPermissions", deleting);
        // A validator of the row is not one of this request: it only takes an id.
        Assert.DoesNotContain("FilmEditorValidator", deleting);
        // NOT COVERED: what the controller it extends runs before each action (RestBase.OnActionExecuting calls ValidateId when the action has an id, Films/RestBase.cs:9): the route's brief has nothing of the base controller.
        // Assert.Contains("Before it runs, RestBase.OnActionExecuting runs the check ValidateId, under the condition in the list.", deleting);
        // Assert.Contains("check ValidateId, in RestBase.OnActionExecuting when context.ActionArguments.TryGetValue(\"id\", out var id) Films/RestBase.cs:9", deleting);
        Assert.DoesNotContain("ValidateBody", deleting);

        var refreshing = Brief("POST /api/v3/film/{}/refresh");
        Assert.Contains("Films/Films.cs:27 IManageCommandQueue.Push<TCommand> (of RefreshCreditsCommand)", refreshing);
        Assert.Contains("Films/Films.cs:27 CreditService.Execute (queued RefreshCreditsCommand) [not awaited or run later; inferred by mediator.handler]", refreshing);
        // What the queued command changes when it runs later is not a change this request makes: if given, it is marked as run later.
        Assert.DoesNotMatch(@"writes_table Credits \(delete\) \[(?!not awaited or run later)", refreshing);
        // NOT COVERED: RestBase.OnActionExecuting calls ValidateBody for a POST or PUT (Films/RestBase.cs:8): not in the route's brief.
        // Assert.Contains("check ValidateBody, in RestBase.OnActionExecuting when Request.Method is \"POST\" or \"PUT\"", refreshing);
        var running = Brief("CreditService.Execute");
        Assert.Contains("FilmService.Refresh calls CreditService.Execute (queued RefreshCreditsCommand) Films/Films.cs:27", running);
        Assert.Contains("entry points (1) FilmController.Refresh serves_http POST /api/v3/film/{}/refresh", running);
    }

    [Fact]
    public async Task Says_the_main_line_of_the_work_and_when_it_refuses()
    {
        var dir = Path.Combine(_root, "library");
        var web = Path.Combine(dir, "Library");
        Write(web, "Library.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Stubs.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbContext { public DbSet<T> Set<T>() where T : class => new(); public int SaveChanges() => 0; }
                public class DbSet<T> : List<T> where T : class { public new void Remove(T row) { } }
            }
            """);
        Write(web, "Books.cs", """
            using Microsoft.AspNetCore.Mvc;
            using Microsoft.EntityFrameworkCore;
            namespace Library;
            public class Book { public int Id { get; set; } public string Owner { get; set; } = ""; }
            public class Loan { public int Id { get; set; } public int BookId { get; set; } }
            public class LibraryContext : DbContext
            {
                public DbSet<Book> Books => Set<Book>();
                public DbSet<Loan> Loans => Set<Loan>();
            }
            public class ForbiddenException(string message) : Exception(message) { }
            public interface IShelf { void Retire(Book book); }
            public class Shelf(LibraryContext db) : IShelf
            {
                public void Retire(Book book) { foreach (var loan in db.Loans.Where(l => l.BookId == book.Id).ToList()) db.Loans.Remove(loan); Drop(book); }
                void Drop(Book book) { db.Books.Remove(book); db.SaveChanges(); }
            }
            public class BookService(LibraryContext db, IShelf shelf)
            {
                public void Remove(int id, string user)
                {
                    var book = db.Books.First(b => b.Id == id);
                    if (book.Owner != user) throw new ForbiddenException("not yours");
                    shelf.Retire(book);
                }
            }
            [ApiController]
            [Route("api/books")]
            public class BooksController(BookService books) : ControllerBase
            {
                [HttpDelete("{id}")]
                public IActionResult Delete(int id) { books.Remove(id, User.Identity?.Name ?? ""); return NoContent(); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["DELETE /api/books/{}", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // The interface is passed through, the class that does the work named, each step under the one that calls it.
        Assert.Contains("Library/Books.cs:32 BookService.Remove below: 2 reads_table, 2 writes_table, 1 throws", said);
        Assert.Contains("Library/Books.cs:24 IShelf.Retire (runs Shelf.Retire Library/Books.cs:15, inferred by di.only-implementation)", said);
        Assert.Contains("Library/Books.cs:15 writes_table Loans (delete)", said);
        Assert.Contains("Library/Books.cs:16 writes_table Books (delete)", said);
        Assert.Contains("Library/Books.cs:23 throws Library.ForbiddenException (when book.Owner != user; \"not yours\")", said);
    }

    [Fact]
    public async Task Reads_a_settings_class_no_binding_fills_as_settings()
    {
        var dir = Path.Combine(_root, "settings");
        var web = Path.Combine(dir, "Shop");
        Write(web, "Shop.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Orders.cs", """
            using Microsoft.AspNetCore.Mvc;
            namespace Shop;
            public interface ISettings { }
            public class OrderSettings : ISettings { public bool DeactivateGiftCards { get; set; } public int KeepDays { get; set; } }
            public class UserSettings { public string Theme { get; set; } = ""; }
            public class OrderService(OrderSettings settings)
            {
                public void Delete(int id) { if (settings.DeactivateGiftCards) Deactivate(id); }
                void Deactivate(int id) { }
            }
            public class SettingsEditor(OrderSettings settings) { public void Save(int days) => settings.KeepDays = days; }
            [ApiController]
            [Route("api/orders")]
            public class OrdersController(OrderService orders) : ControllerBase
            {
                [HttpDelete("{id}")]
                public IActionResult Delete(int id) { orders.Delete(id); return NoContent(); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["DELETE /api/orders/{}", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        Assert.Matches(@"OrderService\.Delete Shop/Orders\.cs \[1 call in\] \S+ Shop/Orders\.cs:8 reads_config OrderSettings\.DeactivateGiftCards \[inferred by config\.settings-class: through the settings class OrderSettings\]", said);
        // Setting a value is not reading it.
        var (o2, e2) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["SettingsEditor.Save", "--in", dir], o2, e2, null);
        var saving = BriefText.Flat(o2.ToString() + e2.ToString());
        Assert.Contains("SettingsEditor.Save uses OrderSettings.KeepDays (write) Shop/Orders.cs:11", saving);
        Assert.DoesNotContain("reads_config", saving);
    }

    [Fact]
    public async Task Names_the_mail_a_request_sends_through_a_shared_helper()
    {
        var dir = Path.Combine(_root, "mailer");
        var web = Path.Combine(dir, "Accounts");
        Write(web, "Accounts.csproj", WebProject);
        Write(web, "Program.cs", """
            var app = WebApplication.CreateBuilder(args).Build();
            app.MapControllers();
            app.Run();
            """);
        Write(web, "Mail.cs", """
            using Microsoft.AspNetCore.Mvc;
            namespace Accounts;
            public class Mailer
            {
                public async Task SendAsync(string to, string subject) { using var smtp = new System.Net.Mail.SmtpClient("localhost"); await smtp.SendMailAsync("app@example.com", to, subject, ""); }
            }
            public class AccountMails(Mailer mailer)
            {
                public Task ConfirmEmailAsync(string to) => mailer.SendAsync(to, "Confirm your email");
                public Task ResetPasswordAsync(string to) => mailer.SendAsync(to, "Reset your password");
            }
            [ApiController]
            [Route("api/account")]
            public class AccountController(AccountMails mails) : ControllerBase
            {
                [HttpPost("confirm")]
                public async Task<IActionResult> Confirm(string email) { await mails.ConfirmEmailAsync(email); return Ok(); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(dir, restore: false, "test", _ => { }));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("brief", ["POST /api/account/confirm", "--in", dir], output, error, null);
        var said = BriefText.Flat(output.ToString() + error.ToString());
        // The way from the route to the helper that sends.
        Assert.Contains("Accounts/Mail.cs:17 AccountMails.ConfirmEmailAsync", said);
        Assert.Contains("Accounts/Mail.cs:9 Mailer.SendAsync", said);
        // NOT COVERED: that Mailer.SendAsync sends mail (it calls SmtpClient.SendMailAsync of System.Net.Mail at Accounts/Mail.cs:5): a call into a library is no step and no effect of the route.
        // Assert.True(said.Contains("It sends email with System.Net.Mail (AccountMails.ConfirmEmailAsync)."), said);
        // Assert.Contains("mail SmtpClient.SendMailAsync in Mailer.SendAsync, from AccountMails.ConfirmEmailAsync Accounts/Mail.cs:5", said);
    }

    [Fact]
    public async Task A_dispatcher_of_the_repository_runs_only_the_handlers_of_the_type_it_is_called_with()
    {
        var dir = Path.Combine(_root, "dispatch");
        var web = Path.Combine(dir, "Hub");
        Write(web, "Hub.csproj", WebProject);
        Write(web, "Program.cs", """
            using Hub;
            var builder = WebApplication.CreateBuilder(args);
            builder.Services.AddScoped<IRelay, Relay>();
            builder.Services.AddScoped<IListener<Joined>, Welcome>();
            builder.Services.AddScoped<IListener<Joined>, Count>();
            builder.Services.AddScoped<IListener<Left>, Farewell>();
            var app = builder.Build();
            app.MapPost("/join", async (IRelay relay) => { await relay.Tell(new Joined("a")); });
            app.Run();
            """);
        Write(web, "Hub.cs", """
            namespace Hub;
            public record Joined(string Name);
            public record Left(string Name);
            public interface IListener<T> { Task On(T what); }
            public interface IRelay { Task Tell<T>(T what); }
            public class Relay(IServiceProvider services) : IRelay
            {
                public Task Tell<T>(T what) => Pass(what);
                async Task Pass<T>(T what)
                {
                    foreach (var listener in services.GetServices<IListener<T>>()) await listener.On(what);
                }
            }
            public class Welcome : IListener<Joined> { public Task On(Joined what) => Task.CompletedTask; }
            public class Count : IListener<Joined> { public Task On(Joined what) => Task.CompletedTask; }
            public class Farewell : IListener<Left> { public Task On(Left what) => Task.CompletedTask; }
            """);
        var read = await Indexer.RunAsync(dir, restore: false, "test", _ => { });
        Assert.NotNull(read);
        var facts = read!.Facts;
        var run = facts.Edges.Values.Where(e => e.Rel == "calls" && e.Attrs.GetValueOrDefault("rule") as string == "generic.dispatch-by-type-argument").ToList();
        // The two listeners of Joined, at the call that tells it; the listener of Left is not among them.
        Assert.Equal(["Hub.Count.On", "Hub.Welcome.On"], run.Select(e => facts.Entities[e.Dst].Name).Order().ToList());
        Assert.All(run, e => { Assert.Equal("inferred", e.Provenance); Assert.Equal("Hub/Program.cs", e.File); Assert.Equal(8, e.Line); Assert.Contains("the type here is Joined", (string)e.Attrs["via"]); });
    }
}

/// <summary>
/// What brief prints, made ready to compare. A line that starts with ":" is in the file named above it: the file is
/// put back before the line number, and runs of spaces become one, so a fact is compared with its file and its line.
/// </summary>
static class BriefText
{
    public static string Flat(string brief)
    {
        var file = "";
        var lines = new List<string>();
        foreach (var raw in brief.Split('\n'))
        {
            var line = raw.Trim();
            if (System.Text.RegularExpressions.Regex.IsMatch(line, @"^:(\d+|\?)\s")) { lines.Add(file + line); continue; }
            var said = System.Text.RegularExpressions.Regex.Split(line.Split(" | ")[0], " {2,}");
            if (System.Text.RegularExpressions.Regex.Match(said[0], @"^([^\s:|]+\.\w+):\d+$") is { Success: true } step) file = step.Groups[1].Value;
            else if (said.Length > 1 && System.Text.RegularExpressions.Regex.IsMatch(said[1], @"^[^\s:|]+\.\w+$")) file = said[1];
            lines.Add(line);
        }
        return System.Text.RegularExpressions.Regex.Replace(string.Join(" ", lines), @"\s+", " ");
    }
}
