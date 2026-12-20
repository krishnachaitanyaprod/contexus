using Ctx;

namespace Ctx.Tests;

// Reading without the build: what the project files leave out, the last restore may say; and tables of one name.
public class SourceReadTests : IDisposable
{
    readonly string _root = Path.Combine(Path.GetTempPath(), "ctx-src-" + Guid.NewGuid().ToString("N")[..8]);

    public void Dispose() { if (Directory.Exists(_root)) Directory.Delete(_root, recursive: true); }

    void Put(string path, string text)
    {
        var full = Path.Combine(_root, path);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        File.WriteAllText(full, text);
    }

    int LineOf(string path, string text) => Array.FindIndex(File.ReadAllLines(Path.Combine(_root, path)), l => l.Contains(text, StringComparison.Ordinal)) + 1;

    // What restore writes to obj/project.assets.json, as restored in another folder.
    static string Assets(string project, string[] references, string[] packages, string[] aspNetPackages) => $$"""
        {
          "version": 3,
          "targets": { "net8.0": { {{string.Join(", ", aspNetPackages.Select(p => $"\"{p}/1.0.0\": {{ \"type\": \"package\", \"frameworkReferences\": [\"Microsoft.AspNetCore.App\"] }}"))}} } },
          "libraries": {},
          "packageFolders": {},
          "project": {
            "restore": {
              "projectPath": "/elsewhere/repo/{{project}}",
              "frameworks": { "net8.0": { "projectReferences": { {{string.Join(", ", references.Select(r => $"\"/elsewhere/repo/{r}\": {{ \"projectPath\": \"/elsewhere/repo/{r}\" }}"))}} } } }
            },
            "frameworks": { "net8.0": { "dependencies": { {{string.Join(", ", packages.Select(p => $"\"{p}\": {{ \"version\": \"[1.0.0, )\" }}"))}} } } }
          }
        }
        """;

    [Fact]
    public async Task A_read_without_the_build_takes_references_test_packages_and_ASP_NET_Core_from_the_last_restore()
    {
        // Directory.Build.targets adds the references by a rule the text reader cannot evaluate; the project files are empty.
        Put("Directory.Build.props", "<Project><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Directory.Build.targets", "<Project><ItemGroup Condition=\"$(MSBuildProjectName.EndsWith('App'))\"><ProjectReference Include=\"..\\Lib\\*.csproj\" /></ItemGroup></Project>");
        Put("Lib/Lib.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\" />");
        Put("Lib/Thing.cs", "namespace Lib; public static class Thing { public static int Make() => 1; }");
        Put("App/App.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\" />");
        Put("App/obj/project.assets.json", Assets("App/App.csproj", ["Lib/Lib.csproj"], ["Serilog.AspNetCore"], ["Serilog.AspNetCore"]));
        Put("App/Use.cs", """
            namespace App;
            public class Use
            {
                public int Go() => Lib.Thing.Make();
                // ASP.NET Core comes with a package (Serilog.AspNetCore), not with the project file.
                public string Path(Microsoft.AspNetCore.Http.HttpContext http) => http.Request.Path.ToString();
            }
            """);
        Put("Checks/Checks.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\" />");
        Put("Checks/obj/project.assets.json", Assets("Checks/Checks.csproj", [], ["xunit", "Microsoft.NET.Test.Sdk"], []));
        Put("Checks/UseChecks.cs", "namespace Checks; public class UseChecks { public void Runs() { } }");

        var result = await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true);
        var f = Assert.IsType<IndexResult>(result).Facts;
        Assert.Contains(f.Edges.Values, e => e.Rel == "calls" && e.Src.EndsWith("App.Use.Go", StringComparison.Ordinal) && e.Dst.EndsWith("Lib.Thing.Make", StringComparison.Ordinal));
        Assert.DoesNotContain(f.Gaps.Values, g => g.Reason.StartsWith("project does not compile", StringComparison.Ordinal) && g.Entity == "dotnet:project:App/App.csproj");
        Assert.Contains(f.Gaps.Values, g => g.Entity == "dotnet:project:App/App.csproj" && (g.Attrs.GetValueOrDefault("detail") as string ?? "").Contains("with ASP.NET Core, ", StringComparison.Ordinal));
        Assert.Equal(true, f.Entities["dotnet:project:Checks/Checks.csproj"].Attrs.GetValueOrDefault("tests"));
        Assert.False(f.Entities["dotnet:project:App/App.csproj"].Attrs.ContainsKey("tests"));
    }

    [Fact]
    public async Task An_event_published_with_its_type_runs_only_the_consumers_of_that_type()
    {
        // Jellyfin's shape: PublishAsync<T> hands T to every IEventConsumer<T> the container holds.
        Put("Events/Events.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Events/Code.cs", """
            namespace Microsoft.Extensions.DependencyInjection
            {
                public interface IServiceCollection { }
                public static class ServiceCollectionServiceExtensions
                {
                    public static IServiceCollection AddScoped<TService, TImplementation>(this IServiceCollection services) where TImplementation : TService => services;
                }
                public static class ServiceProviderServiceExtensions
                {
                    public static System.Collections.Generic.IEnumerable<T> GetServices<T>(this System.IServiceProvider provider) => [];
                }
            }
            namespace Events
            {
                using System.Threading.Tasks;
                using Microsoft.Extensions.DependencyInjection;
                public class PasswordChanged : System.EventArgs { }
                public class LyricsFailed : System.EventArgs { }
                public interface IEventConsumer<T> where T : System.EventArgs { Task OnEvent(T e); }
                public class Audit { public static void Write(string what) { } }
                public class PasswordChangedLogger : IEventConsumer<PasswordChanged> { public Task OnEvent(PasswordChanged e) { Audit.Write("password"); return Task.CompletedTask; } }
                public class LyricsFailedLogger : IEventConsumer<LyricsFailed> { public Task OnEvent(LyricsFailed e) { Audit.Write("lyrics"); return Task.CompletedTask; } }
                public class EventManager(System.IServiceProvider services)
                {
                    public async Task PublishAsync<T>(T e) where T : System.EventArgs => await PublishInternal(e);
                    async Task PublishInternal<T>(T e) where T : System.EventArgs
                    {
                        foreach (var c in services.GetServices<IEventConsumer<T>>()) await c.OnEvent(e);
                    }
                }
                public static class Wiring
                {
                    public static void Add(IServiceCollection s)
                    {
                        s.AddScoped<IEventConsumer<PasswordChanged>, PasswordChangedLogger>();
                        s.AddScoped<IEventConsumer<LyricsFailed>, LyricsFailedLogger>();
                    }
                }
                public class Users(EventManager events) { public Task ChangePassword() => events.PublishAsync(new PasswordChanged()); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        var (output, error) = (new StringWriter(), new StringWriter());
        Query.Run("flow", ["Events.Users.ChangePassword", "--steps", "--in", _root], output, error, null);
        var said = output.ToString();
        Assert.True(said.Contains("PasswordChangedLogger.OnEvent", StringComparison.Ordinal) && !said.Contains("LyricsFailedLogger", StringComparison.Ordinal), said);
    }

    [Fact]
    public async Task A_row_saved_with_its_collections_saves_only_those_the_code_fills()
    {
        // Jellyfin's shape: the row is mapped from a DTO, which fills its images and leaves its user data empty.
        Put("Items/Items.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Items/Code.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbSet<T> { public void Add(T row) { } }
                public class DbContext { public int SaveChanges() => 0; }
            }
            namespace Items
            {
                using System.Collections.Generic;
                using System.Linq;
                using Microsoft.EntityFrameworkCore;
                public class Image { public int Id { get; set; } }
                public class UserData { public int Id { get; set; } }
                public class Item
                {
                    public int Id { get; set; }
                    public List<Image> Images { get; set; } = new();
                    public List<UserData> UserData { get; set; } = new();
                }
                public class ItemDto { public string[] Paths { get; set; } = []; }
                public class Library : DbContext
                {
                    public DbSet<Item> Items { get; set; } = new();
                    public DbSet<Image> Images { get; set; } = new();
                    public DbSet<UserData> UserData { get; set; } = new();
                }
                public static class Mapper
                {
                    public static Item Map(ItemDto dto)
                    {
                        var entity = new Item();
                        entity.Images = dto.Paths.Select(p => new Image()).ToList();
                        return entity;
                    }
                }
                public class Store(Library db)
                {
                    public void Save(ItemDto dto) { var entity = Mapper.Map(dto); db.Items.Add(entity); db.SaveChanges(); }
                    public void SaveWithData(ItemDto dto) { var entity = Mapper.Map(dto); entity.UserData.Add(new UserData()); db.Items.Add(entity); db.SaveChanges(); }
                    public void SaveGiven(Item entity) { db.Items.Add(entity); db.SaveChanges(); }
                }
            }
            """);
        var f = Assert.IsType<IndexResult>(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true)).Facts;
        List<string> Saved(string method) => f.Edges.Values.Where(e => e.Rel == "writes_table" && e.Src.Contains("Items.Store." + method + "(", StringComparison.Ordinal))
            .Select(e => f.Entities[e.Dst].Name).Distinct().Order(StringComparer.Ordinal).ToList();
        Assert.Equal(["Images", "Items"], Saved("Save"));
        Assert.Equal(["Images", "Items", "UserData"], Saved("SaveWithData"));
        // A row from elsewhere may hold anything: every collection, worked out from its class.
        Assert.Equal(["Images", "Items", "UserData"], Saved("SaveGiven"));
    }

    [Fact]
    public async Task Rows_of_a_query_deleted_or_changed_in_the_database_are_a_change_of_its_table_only()
    {
        // Jellyfin's CleanupUserDataTask: the query is built in a local, narrowed, then deleted without loading it.
        Put("Clean/Clean.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Clean/Code.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                using System.Linq;
                public class DbSet<T> { public IQueryable<T> Where(System.Linq.Expressions.Expression<System.Func<T, bool>> p) => null!; }
                public class DbContext { }
                public static class EntityFrameworkQueryableExtensions
                {
                    public static System.Threading.Tasks.Task<int> ExecuteDeleteAsync<T>(this IQueryable<T> rows) => System.Threading.Tasks.Task.FromResult(0);
                    public static System.Threading.Tasks.Task<int> ExecuteUpdateAsync<T>(this IQueryable<T> rows, System.Action<T> set) => System.Threading.Tasks.Task.FromResult(0);
                }
            }
            namespace Clean
            {
                using System.Linq;
                using System.Threading.Tasks;
                using Microsoft.EntityFrameworkCore;
                public class Note { public int Id { get; set; } }
                public class UserData { public int Id { get; set; } public int Age { get; set; } public System.Collections.Generic.List<Note> Notes { get; set; } = new(); }
                public class Library : DbContext { public DbSet<UserData> UserData { get; set; } = new(); public DbSet<Note> Notes { get; set; } = new(); }
                public class CleanupTask(Library db)
                {
                    public async Task Run()
                    {
                        var detached = db.UserData.Where(e => e.Id < 0);
                        detached = detached.Where(e => e.Age > 30);
                        await detached.ExecuteDeleteAsync();
                    }
                    public Task Age() => db.UserData.Where(e => e.Age > 0).ExecuteUpdateAsync(e => e.Age = 0);
                }
            }
            """);
        var f = Assert.IsType<IndexResult>(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true)).Facts;
        Assert.Contains(f.Edges.Values, e => e.Rel == "writes_table" && e.Src.EndsWith("Clean.CleanupTask.Run", StringComparison.Ordinal) && f.Entities[e.Dst].Name == "UserData"
            && e.Attrs.GetValueOrDefault("op") as string == "delete" && e.Line == LineOf("Clean/Code.cs", "await detached.ExecuteDeleteAsync()"));
        // A query changed in the database changes its own table only: its collections are not saved with it.
        Assert.Contains(f.Edges.Values, e => e.Rel == "writes_table" && e.Src.EndsWith("Clean.CleanupTask.Age", StringComparison.Ordinal) && f.Entities[e.Dst].Name == "UserData");
        Assert.DoesNotContain(f.Edges.Values, e => e.Rel == "writes_table" && f.Entities[e.Dst].Name == "Notes");
    }

    [Fact]
    public async Task A_name_that_fits_more_than_one_thing_is_given_back_with_its_candidates()
    {
        // Jellyfin's ChangePassword: the user manager's, and each authentication provider's, each behind an interface.
        Put("Users/Users.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Users/Code.cs", """
            namespace Users
            {
                public interface IUserManager { void ChangePassword(int user, string password); }
                public interface IAuthProvider { void ChangePassword(string user, string password); }
                public class DefaultAuthProvider : IAuthProvider { public void ChangePassword(string user, string password) { } }
                public class UserManager(IAuthProvider auth) : IUserManager { public void ChangePassword(int user, string password) => auth.ChangePassword(user.ToString(), password); }
                public class Apps { public void SaveApp(int id) => SaveApp(id, true); public void SaveApp(int id, bool events) { } }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        var (output, error) = (new StringWriter(), new StringWriter());
        // No guess: the answer is the candidates and nothing else, and the exit code says so.
        Assert.Equal(1, Query.Run("brief", ["ChangePassword", "--json", "--in", _root], output, error, null));
        using var asked = System.Text.Json.JsonDocument.Parse(output.ToString());
        Assert.False(asked.RootElement.TryGetProperty("about", out _));
        Assert.Equal("resolve ChangePassword", asked.RootElement.GetProperty("query").GetString());
        var candidates = asked.RootElement.GetProperty("items").EnumerateArray().Where(c => c.GetProperty("section").GetString() == "candidates").Select(c => $"{c.GetProperty("dst_kind").GetString()} {c.GetProperty("dst").GetString()}").Order(StringComparer.Ordinal).ToList();
        Assert.Equal(["method Users.DefaultAuthProvider.ChangePassword", "method Users.IAuthProvider.ChangePassword", "method Users.IUserManager.ChangePassword", "method Users.UserManager.ChangePassword"], candidates);
        // NOT COVERED: each interface member given through the class that implements it: the four are listed apart, and no candidate says which it implements.
        // Assert.Equal(["Users.DefaultAuthProvider.ChangePassword < Users.IAuthProvider.ChangePassword", "Users.UserManager.ChangePassword < Users.IUserManager.ChangePassword"], candidates);
        (output, error) = (new StringWriter(), new StringWriter());
        Assert.Equal(1, Query.Run("brief", ["ChangePassword", "--in", _root], output, error, null));
        Assert.Contains("candidates (4)", output.ToString(), StringComparison.Ordinal);
        Assert.Matches(@"method Users\.UserManager\.ChangePassword \(void UserManager\.ChangePassword\(int user, string password\)\)  Users/Code\.cs:6  e:", output.ToString());
        Assert.DoesNotContain("WHAT IT DOES", output.ToString(), StringComparison.Ordinal);
        // Two overloads of one name are both given back, each with its signature.
        (output, error) = (new StringWriter(), new StringWriter());
        Assert.Equal(1, Query.Run("brief", ["SaveApp", "--in", _root], output, error, null));
        Assert.Matches(@"match \(2\)\s+method Users\.Apps\.SaveApp \(void Apps\.SaveApp\(int id\)\)  Users/Code\.cs:7  \S+\s+method Users\.Apps\.SaveApp \(void Apps\.SaveApp\(int id, bool events\)\)  Users/Code\.cs:7  ", output.ToString());
        // NOT COVERED: an overload that only hands on to another is that one, not a choice to give back: both are given back and neither is briefed.
        // Assert.Equal(0, Query.Run("brief", ["SaveApp", "--in", _root], output, error, null));
        // Assert.Contains("SaveApp(Int32) only hands on to SaveApp(Int32, Boolean): this is that one.", error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task What_the_code_does_not_say_on_the_path_is_said_as_left_open()
    {
        // The address comes from the caller's settings: where the call goes is not in the code.
        Put("Hooks/Hooks.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Hooks/Code.cs", """
            namespace Hooks
            {
                using System.Net.Http;
                using System.Threading.Tasks;
                public class Sender { public Task<HttpResponseMessage> Post(string url) => new HttpClient().PostAsync(url, null); }
                public class Orders(Sender sender) { public Task Placed(string hook) => sender.Post(hook); }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        var (output, error) = (new StringWriter(), new StringWriter());
        Assert.Equal(0, Query.Run("brief", ["Orders.Placed", "--in", _root], output, error, null));
        var said = BriefText.Flat(output.ToString());
        Assert.Matches(@"WHAT IT DOES .* unresolved \(1\) Orders\.Placed: HTTP call whose address is not in the code Hooks/Code\.cs:6 \S+ WHAT DEPENDS ON IT", said);
    }

    [Fact]
    public async Task A_check_is_one_whose_result_decides_and_work_far_in_is_said_apart_with_how_deep()
    {
        // CanDelete only fills the reply and ValidateFolder neither answers nor throws: neither is a check. The write five
        // calls of work in is said apart, with how deep and by way of what.
        Put("Shop/Shop.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Shop/Code.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbSet<T> { public void Add(T row) { } public void Remove(T row) { } }
                public class DbContext { public int SaveChanges() => 0; }
            }
            namespace Shop
            {
                using System.Threading.Tasks;
                using Microsoft.EntityFrameworkCore;
                public class Item { public int Id { get; set; } }
                public class Log { public int Id { get; set; } }
                public class ShopContext : DbContext { public DbSet<Item> Items { get; set; } = new(); public DbSet<Log> Logs { get; set; } = new(); }
                public class ItemDto { public bool CanDelete { get; set; } }
                public class Rules
                {
                    public bool CanDelete(int user) => user > 0;
                    public bool CanSee(int user) => user > 1;
                    public Task ValidateFolder(int id) => Task.CompletedTask;
                    public void EnsureOwner(int user) { if (user < 0) throw new System.InvalidOperationException(); }
                }
                public class Listing(Rules rules, ShopContext db, Deep1 deep)
                {
                    public ItemDto? List(int user)
                    {
                        if (!rules.CanSee(user)) return null;
                        rules.EnsureOwner(user);
                        rules.ValidateFolder(user);
                        db.Items.Add(new Item());
                        db.SaveChanges();
                        deep.Go(user);
                        return new ItemDto { CanDelete = rules.CanDelete(user) };
                    }
                }
                public class Deep1(Deep2 next) { public static void Note() { } public void Go(int u) { Note(); next.Go(u); } }
                public class Deep2(Deep3 next) { public static void Note() { } public void Go(int u) { Note(); next.Go(u); } }
                public class Deep3(Deep4 next) { public static void Note() { } public void Go(int u) { Note(); next.Go(u); } }
                public class Deep4(Deep5 next) { public static void Note() { } public void Go(int u) { Note(); next.Go(u); } }
                public class Deep5(ShopContext db) { public void Go(int u) { db.Logs.Remove(new Log()); db.SaveChanges(); } }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        var (output, error) = (new StringWriter(), new StringWriter());
        Assert.Equal(0, Query.Run("brief", ["Listing.List", "--in", _root], output, error, null));
        var said = BriefText.Flat(output.ToString());
        // A check is a step whose result stops the work, or one with a throw below it.
        Assert.Contains("Shop/Code.cs:25 Rules.CanSee (result stops:25)", said);
        Assert.Contains("Shop/Code.cs:26 Rules.EnsureOwner below: 1 throws", said);
        Assert.Contains("Shop/Code.cs:19 throws System.InvalidOperationException (when user < 0; framework)", said);
        // The other two are steps and no more: one's result is kept, the other has nothing below it.
        Assert.Contains("Shop/Code.cs:31 Rules.CanDelete (result stored)", said);
        Assert.Matches(@"Shop/Code\.cs:27 Rules\.ValidateFolder e:", said);
        Assert.Contains("Shop/Code.cs:28 writes_table Items (insert) [via Entity Framework]", said);
        Assert.Matches(@"Deep5\.Go Shop/Code\.cs \[5 calls in via Deep1\.Go > \(3 more\)\] \S+ Shop/Code\.cs:38 writes_table Logs \(delete\)", said);
    }

    [Fact]
    public async Task Work_under_a_condition_is_said_as_what_it_can_do_and_work_let_go_is_not_the_callers()
    {
        // GetOrCreate adds a row only when none is found; Refresh's Task.Run and the discarded task run on their own.
        // An awaited Task.Run and a discarded value that is not a task are the caller's own work.
        Put("Shop/Shop.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Shop/Code.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class DbSet<T> { public void Add(T row) { } public void Remove(T row) { } public T? Find(int id) => default; }
                public class DbContext { public int SaveChanges() => 0; }
            }
            namespace Shop
            {
                using System.Threading.Tasks;
                using Microsoft.EntityFrameworkCore;
                public class Genre { public int Id { get; set; } }
                public class Visit { public int Id { get; set; } }
                public class Stale { public int Id { get; set; } }
                public class Mail { public int Id { get; set; } }
                public class Note { public int Id { get; set; } }
                public class ShopContext : DbContext
                {
                    public DbSet<Genre> Genres { get; set; } = new(); public DbSet<Visit> Visits { get; set; } = new();
                    public DbSet<Stale> Stales { get; set; } = new(); public DbSet<Mail> Mails { get; set; } = new(); public DbSet<Note> Notes { get; set; } = new();
                }
                public class Genres(ShopContext db)
                {
                    public async Task<Genre> Get(int id)
                    {
                        db.Visits.Add(new Visit());
                        db.SaveChanges();
                        var found = db.Genres.Find(id) ?? Create(id);
                        await Task.Run(() => Count());
                        Task.Run(Refresh);
                        _ = SendAsync();
                        _ = Total();
                        return found;
                    }
                    Genre Create(int id) { var g = new Genre(); db.Genres.Add(g); db.SaveChanges(); return g; }
                    void Count() { db.Notes.Add(new Note()); db.SaveChanges(); }
                    int Total() { db.Notes.Remove(new Note()); db.SaveChanges(); return 0; }
                    public void Refresh() { db.Stales.Remove(new Stale()); db.SaveChanges(); }
                    public async Task SendAsync() { await Task.Yield(); db.Mails.Add(new Mail()); db.SaveChanges(); }
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        var (output, error) = (new StringWriter(), new StringWriter());
        Assert.Equal(0, Query.Run("brief", ["Genres.Get", "--in", _root], output, error, null));
        var said = BriefText.Flat(output.ToString());
        // Its own work: an awaited Task.Run and a discarded value that is not a task are the caller's.
        Assert.Contains("Shop/Code.cs:24 writes_table Visits (insert) [via Entity Framework]", said);
        Assert.Contains("Shop/Code.cs:34 writes_table Notes (insert) [via Entity Framework]", said);
        Assert.Contains("Shop/Code.cs:35 writes_table Notes (delete) [via Entity Framework]", said);
        Assert.Contains("Shop/Code.cs:33 writes_table Genres (insert) [under a condition; via Entity Framework]", said);
        // Work let go: the step says nothing waits for it, and so does each change below it.
        Assert.Contains("Shop/Code.cs:28 references Genres.Refresh [not awaited or run later]", said);
        Assert.Contains("Shop/Code.cs:29 Genres.SendAsync [not awaited or run later]", said);
        Assert.Contains("Shop/Code.cs:36 writes_table Stales (delete) [not awaited or run later; via Entity Framework]", said);
        Assert.Contains("Shop/Code.cs:37 writes_table Mails (insert) [not awaited or run later; via Entity Framework]", said);
        Assert.DoesNotMatch(@"writes_table (Stales|Mails) \(\w+\) \[(?!not awaited or run later)", said);
        // NOT COVERED: how each is let go (Task.Run for Refresh, _ = for SendAsync): the step says only that it is not awaited or run later.
        // Assert.True(said.Contains("Some work runs in the background, and nothing here waits for it: Genres.Get starts Genres.Refresh and Genres.SendAsync (Task.Run and _ =).", StringComparison.Ordinal), output.ToString());
        // Assert.Matches(@"later\s+Genres\.Refresh, started by Genres\.Get \(Task\.Run\)", output.ToString());
    }

    [Fact]
    public async Task DataAnnotations_rules_are_said_with_what_stops_the_request_when_one_fails()
    {
        // [ApiController] answers 400; a handler that looks at ModelState.IsValid stops where it says; with neither, nothing does.
        Put("Web/Web.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Web/Signups.cs", """
            using System.ComponentModel.DataAnnotations;
            using Microsoft.AspNetCore.Mvc;
            namespace Web;
            public class Signup { [Required] public string? Email { get; set; } }
            [ApiController, Route("api")]
            public class ApiSignups : ControllerBase { [HttpPost("a")] public IActionResult Post(Signup s) => Ok(); }
            public class FormSignups : Controller
            {
                [HttpPost("/b")]
                public IActionResult Post(Signup s)
                {
                    if (!ModelState.IsValid) return View(s);
                    return Redirect("/");
                }
                [HttpPost("/c")]
                public IActionResult Loose(Signup s) => Redirect("/");
                [HttpPost("/d")]
                public IActionResult Valid(Signup t)
                {
                    if (ModelState.IsValid)
                    {
                        return Redirect("/");
                    }
                    return View(t);
                }
            }
            """);
        Assert.NotNull(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true));
        string Said(string name)
        {
            var (output, error) = (new StringWriter(), new StringWriter());
            Assert.Equal(0, Query.Run("brief", [name, "--in", _root], output, error, null));
            return BriefText.Flat(output.ToString());
        }
        // The rules are in the brief of the class, which names every route that takes it.
        var rules = Said("Signup");
        Assert.Contains("Web/Signups.cs:4 validates Web.Signup (rules Email: Required)", rules);
        Assert.Matches(@"entry points \(4\) ApiSignups\.Post serves_http POST /api/a .* FormSignups\.Post serves_http POST /b .* FormSignups\.Loose serves_http POST /c .* FormSignups\.Valid serves_http POST /d ", rules);
        // NOT COVERED: the brief of a handler or its route does not give the rules of the class it takes, nor what the framework does when one fails (400 under [ApiController]).
        // Assert.Contains("Its request has validation rules in Signup (Email: Required), and ASP.NET Core answers 400 when one fails ([ApiController] on ApiSignups).", Said("ApiSignups.Post"));
        // [ApiController] is written on the type of the route's handler.
        Assert.Contains("Web.ApiSignups annotated_with Mvc.ApiControllerAttribute (ApiController) Web/Signups.cs:5", Said("POST /api/a"));
        // A handler that looks at ModelState.IsValid stops where it says.
        var form = Said("FormSignups.Post");
        Assert.Contains($"Web/Signups.cs:12 checks_model_state FormSignups.Post (result stops:{LineOf("Web/Signups.cs", "return View(s)")})", form);
        Assert.Contains("Web/Signups.cs:12 exits FormSignups.Post (View(s); when !ModelState.IsValid; what the page again)", form);
        // With neither, nothing is said to stop it: not on the handler, not on its route.
        foreach (var loose in new[] { Said("FormSignups.Loose"), Said("POST /c") })
        {
            Assert.DoesNotContain("checks_model_state", loose);
            Assert.DoesNotContain("ApiControllerAttribute", loose);
        }
        // The branch that returns is the one taken when it is valid: a failed rule goes on to the next exit.
        Assert.Contains($"Web/Signups.cs:20 checks_model_state FormSignups.Valid (result stops:{LineOf("Web/Signups.cs", "return View(t)")})", Said("FormSignups.Valid"));
    }

    [Fact]
    public async Task Tables_of_one_name_in_two_schemas_are_two_tables_and_one_schema_is_one_table()
    {
        Put("Data/Data.csproj", "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>");
        Put("Data/Ef.cs", """
            namespace Microsoft.EntityFrameworkCore
            {
                public class EntityTypeBuilder<T> { public EntityTypeBuilder<T> ToTable(string name, string schema) => this; }
                public class ModelBuilder { public EntityTypeBuilder<T> Entity<T>() => new(); }
                public class DbSet<T> { public void Add(T row) { } }
                public class DbContext { protected virtual void OnModelCreating(ModelBuilder model) { } public int SaveChanges() => 0; }
            }
            namespace Data
            {
                using Microsoft.EntityFrameworkCore;
                public class AdminMember { public int Id { get; set; } }
                public class MeetingMember { public int Id { get; set; } }
                public class AdminContext : DbContext
                {
                    public DbSet<AdminMember> Members { get; set; } = new();
                    protected override void OnModelCreating(ModelBuilder model) => model.Entity<AdminMember>().ToTable("Members", "administration");
                }
                public class MeetingsContext : DbContext
                {
                    public DbSet<MeetingMember> Members { get; set; } = new();
                    protected override void OnModelCreating(ModelBuilder model) => model.Entity<MeetingMember>().ToTable("Members", "meetings");
                }
                public class Join(MeetingsContext db) { public void Add() { db.Members.Add(new MeetingMember()); db.SaveChanges(); } }
            }
            """);
        Put("Database/schema.sql", """
            CREATE TABLE administration.Members (Id int PRIMARY KEY);
            CREATE TABLE meetings.Members (Id int PRIMARY KEY, Name text);
            CREATE TABLE meetings.Attendees (Id int PRIMARY KEY, MemberId int REFERENCES Members (Id));
            CREATE TABLE ordering.Orders (Id int PRIMARY KEY);
            ALTER TABLE Orders ADD Total decimal;
            CREATE PROCEDURE Orders_Purge AS DELETE FROM Orders;
            CREATE PROCEDURE Members_Count AS SELECT COUNT(*) FROM Members;
            """);

        var f = Assert.IsType<IndexResult>(await Indexer.RunAsync(_root, restore: false, "test", _ => { }, noBuild: true)).Facts;
        string Table(string id) => f.Entities[id].Name;
        Assert.Equal("administration.Members", Table("db:table:administration.members"));
        Assert.Equal("meetings.Members", Table("db:table:meetings.members"));
        // Each mapping is its own table, and a change made through one context goes to its table only.
        Assert.Contains(f.Edges.Values, e => e.Rel == "maps_to" && e.Src.EndsWith("Data.AdminMember", StringComparison.Ordinal) && e.Dst == "db:table:administration.members");
        Assert.Contains(f.Edges.Values, e => e.Rel == "writes_table" && e.Src.Contains("Data.Join.Add", StringComparison.Ordinal) && e.Dst == "db:table:meetings.members");
        Assert.DoesNotContain(f.Edges.Values, e => e.Rel == "writes_table" && e.Dst == "db:table:administration.members");
        // A reference with no schema, from a table in meetings, means the Members of meetings.
        Assert.Contains(f.Edges.Values, e => e.Rel == "relates_to" && e.Src == "db:table:attendees" && e.Dst == "db:table:meetings.members");
        // SQL that names no schema, with Members in two: kept apart and said to be not known.
        Assert.Contains(f.Edges.Values, e => e.Rel == "reads_table" && f.Entities[e.Src].Name == "Members_Count" && e.Dst == "db:table:members");
        Assert.Equal(new List<string> { "administration", "meetings" }, f.Entities["db:table:members"].Attrs["schemas"]);
        Assert.Contains(f.Gaps.Values, g => g.Entity == "db:table:members" && g.Reason.StartsWith("table named without its schema", StringComparison.Ordinal));
        // Orders is in one schema: ordering.Orders and Orders are one table, with the columns of both statements.
        Assert.False(f.Entities.ContainsKey("db:table:ordering.orders"));
        Assert.Equal("ordering", f.Entities["db:table:orders"].Attrs["schema"]);
        Assert.Equal(["Id int primary key", "Total decimal"], (List<string>)f.Entities["db:table:orders"].Attrs["columns"]!);
        Assert.Contains(f.Edges.Values, e => e.Rel == "writes_table" && f.Entities[e.Src].Name == "Orders_Purge" && e.Dst == "db:table:orders");
    }
}
