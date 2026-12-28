namespace Ctx.Tests;

// Three things the code says outright and the reader passed by: a row found by its key on the context itself
// (FindAsync<T>), a MediatR pipeline behaviour registered by name with the order it is registered in, and a column the
// model configuration names (Property(...).HasColumnName(...)). Each is read with the packages there and from the words
// of the code without them, and neither reading says more than the code settles.
public sealed partial class LinkTests
{
    const string Coverage = """
        using System;
        using System.Threading.Tasks;
        using MediatR;
        using Microsoft.EntityFrameworkCore;
        using Microsoft.EntityFrameworkCore.Metadata.Builders;
        using Microsoft.Extensions.DependencyInjection;
        namespace Shop;
        public class ClientRequest { public Guid Id { get; set; } public string Name { get; set; } = ""; }
        public class Address { public string Street { get; set; } = ""; }
        public class Payment
        {
            string _alias = "";
            string _token = "";
            string _secret = "";
            public int Id { get; set; }
            public int? CardId { get; set; }
            public string Holder { get; set; } = "";
            public Address Address { get; set; } = new();
        }
        public class Plain { public int Id { get; set; } public string Title { get; set; } = ""; }
        public class ShopContext : DbContext { }
        public class Locator { public T? Find<T>(int id) where T : class => null; public Task<T?> FindAsync<T>(int id) where T : class => Task.FromResult<T?>(null); }
        public class RequestManager(ShopContext context, Locator locator)
        {
            public async Task<bool> Exists(Guid id) => await context.FindAsync<ClientRequest>(id) != null;
            public bool Known(Guid id) => context.Find<ClientRequest>(id) != null;
            public async Task<bool> Elsewhere(int id) => await locator.FindAsync<ClientRequest>(id) != null && locator.Find<ClientRequest>(id) != null;
        }
        public class ClientRequestConfiguration : IEntityTypeConfiguration<ClientRequest>
        {
            public void Configure(EntityTypeBuilder<ClientRequest> builder) { builder.ToTable("requests"); }
        }
        public class PlainConfiguration : IEntityTypeConfiguration<Plain>
        {
            public void Configure(EntityTypeBuilder<Plain> builder) { builder.ToTable("plains"); }
        }
        public static class Names { public static string Made() => "S" + DateTime.Now.Year; public const string Token = "PaymentToken"; }
        public class Sheet { public Sheet Property(string name) => this; public Sheet HasColumnName(string name) => this; }
        public class PaymentConfiguration : IEntityTypeConfiguration<Payment>
        {
            public void Configure(EntityTypeBuilder<Payment> builder)
            {
                builder.ToTable("payments");
                builder.Property(p => p.Id);
                builder.Property<int>("BuyerId");
                builder.Property("_alias").HasColumnName("Alias").HasMaxLength(200);
                builder.Property("_token").HasColumnName(Names.Token).HasMaxLength(64).IsRequired();
                builder.Property(p => p.CardId).HasColumnName("PaymentMethodId");
                builder.Property("_secret").HasColumnName(Names.Made());
                builder.OwnsOne(p => p.Address).Property("Street").HasColumnName("Road");
                new Sheet().Property("Loose").HasColumnName("Stray");
            }
        }
        public class Logging<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse> { public Task<TResponse> Handle(TRequest request) => throw new NotImplementedException(); }
        public class Validating<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse> { public Task<TResponse> Handle(TRequest request) => throw new NotImplementedException(); }
        public class Transacting<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse> { public Task<TResponse> Handle(TRequest request) => throw new NotImplementedException(); }
        public class Helper<TRequest, TResponse> { }
        public static class Setup
        {
            public static void Add(IServiceCollection services)
            {
                services.AddMediatR(cfg =>
                {
                    cfg.AddOpenBehavior(typeof(Logging<,>));
                    cfg.AddOpenBehavior(typeof(Validating<,>));
                    cfg.AddOpenBehavior(typeof(Transacting<,>), ServiceLifetime.Scoped);
                    cfg.AddOpenBehavior(typeof(Helper<,>));
                });
            }
        }
        """;

    // A second application, where the order is not settled: one registration under a condition, one in another method.
    const string Unsettled = """
        using System;
        using System.Threading.Tasks;
        using MediatR;
        using Microsoft.Extensions.DependencyInjection;
        namespace Jobs;
        public class Timing<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse> { public Task<TResponse> Handle(TRequest request) => throw new NotImplementedException(); }
        public class Auditing<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse> { public Task<TResponse> Handle(TRequest request) => throw new NotImplementedException(); }
        public static class Setup
        {
            public static void Add(IServiceCollection services, bool timed)
            {
                services.AddMediatR(cfg => { if (timed) cfg.AddOpenBehavior(typeof(Timing<,>)); });
            }
            public static void More(IServiceCollection services) { services.AddTransient(typeof(IPipelineBehavior<,>), typeof(Auditing<,>)); }
        }
        """;

    const string Packages = """
        namespace Microsoft.EntityFrameworkCore
        {
            using Microsoft.EntityFrameworkCore.Metadata.Builders;
            public class DbContext
            {
                public TEntity? Find<TEntity>(params object?[]? keyValues) where TEntity : class => null;
                public System.Threading.Tasks.ValueTask<TEntity?> FindAsync<TEntity>(params object?[]? keyValues) where TEntity : class => default;
            }
            public interface IEntityTypeConfiguration<T> where T : class { void Configure(EntityTypeBuilder<T> builder); }
        }
        namespace Microsoft.EntityFrameworkCore.Metadata.Builders
        {
            using System;
            using System.Linq.Expressions;
            public class PropertyBuilder
            {
                public PropertyBuilder HasColumnName(string? name) => this;
                public PropertyBuilder HasMaxLength(int maxLength) => this;
                public PropertyBuilder IsRequired(bool required = true) => this;
            }
            public class OwnedNavigationBuilder<TOwner, TOwned> where TOwner : class where TOwned : class { public PropertyBuilder Property(string name) => new(); }
            public class EntityTypeBuilder<T> where T : class
            {
                public EntityTypeBuilder<T> ToTable(string name) => this;
                public PropertyBuilder Property(string name) => new();
                public PropertyBuilder Property<TProperty>(string name) => new();
                public PropertyBuilder Property<TProperty>(Expression<Func<T, TProperty>> property) => new();
                public OwnedNavigationBuilder<T, TOwned> OwnsOne<TOwned>(Expression<Func<T, TOwned?>> owned) where TOwned : class => new();
            }
        }
        namespace MediatR
        {
            public interface IPipelineBehavior<in TRequest, TResponse> { }
        }
        namespace Microsoft.Extensions.DependencyInjection
        {
            using System;
            public class MediatRServiceConfiguration
            {
                public MediatRServiceConfiguration AddOpenBehavior(Type openBehaviorType, ServiceLifetime serviceLifetime = ServiceLifetime.Transient) => this;
            }
            public static class MediatRServiceCollectionExtensions
            {
                public static IServiceCollection AddMediatR(this IServiceCollection services, Action<MediatRServiceConfiguration> configuration) => services;
            }
        }
        """;

    async Task<Facts> ReadCoverage(string name, bool packages)
    {
        var dir = Path.Combine(_root, name);
        Write(Path.Combine(dir, "Shop"), "Shop.csproj", WebProject);
        Write(Path.Combine(dir, "Shop"), "Program.cs", "var app = WebApplication.CreateBuilder(args).Build();\napp.Run();\n");
        Write(Path.Combine(dir, "Shop"), "Shop.cs", Coverage);
        Write(Path.Combine(dir, "Jobs"), "Jobs.csproj", WebProject);
        Write(Path.Combine(dir, "Jobs"), "Program.cs", "var app = WebApplication.CreateBuilder(args).Build();\napp.Run();\n");
        Write(Path.Combine(dir, "Jobs"), "Jobs.cs", Unsettled);
        if (packages) { Write(Path.Combine(dir, "Shop"), "Packages.cs", Packages); Write(Path.Combine(dir, "Jobs"), "Packages.cs", Packages); }
        return (await Indexer.RunAsync(dir, restore: false, "test", _ => { }))!.Facts;
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_row_found_by_its_key_on_the_context_is_a_read_of_its_table(bool packages)
    {
        var facts = await ReadCoverage(packages ? "find-bound" : "find-words", packages);
        var reads = facts.Edges.Values.Where(e => e.Rel == "reads_table" && e.Dst == "db:table:requests").ToList();
        string By(Edge e) => facts.Entities[e.Src].Name;
        var exists = Assert.Single(reads, e => By(e).EndsWith("RequestManager.Exists"));
        var known = Assert.Single(reads, e => By(e).EndsWith("RequestManager.Known"));
        // Bound by the compiler it is a fact of the code; from the words it is worked out, and says so with its rule.
        Assert.All(new[] { exists, known }, e => Assert.Equal(packages ? "parsed" : "inferred", e.Provenance));
        if (!packages)
        {
            Assert.Equal("ef.repository-call", exists.Attrs["rule"]);
            Assert.Equal("Entity Framework, read from the words FindAsync<ClientRequest>", exists.Attrs["via"]);
        }
        // Find<T> on something that is not a context reads no table, and nothing is written.
        Assert.DoesNotContain(reads, e => By(e).EndsWith("RequestManager.Elsewhere"));
        Assert.DoesNotContain(facts.Edges.Values, e => e.Rel == "writes_table" && e.Dst == "db:table:requests");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_pipeline_behaviour_registered_by_name_is_in_the_wiring_with_its_order_when_the_code_settles_it(bool packages)
    {
        var facts = await ReadCoverage(packages ? "behaviour-bound" : "behaviour-words", packages);
        var all = facts.Edges.Values.Where(e => e.Rel == "registered_as" && e.Attrs.ContainsKey("behaviour")).ToList();
        Edge Of(string cls) => Assert.Single(all, e => facts.Entities[e.Src].Name.Contains(cls + "<"));
        // Three in one method, none under a condition: the order they are registered in, and how long each lives.
        Assert.Equal([1, 2, 3], new[] { "Logging", "Validating", "Transacting" }.Select(c => Of(c).Attrs["order"]));
        Assert.Equal(["transient", "transient", "scoped"], new[] { "Logging", "Validating", "Transacting" }.Select(c => Of(c).Attrs["lifetime"]));
        Assert.Contains("2 of 3", (string)Of("Validating").Attrs["how"]!);
        // With MediatR there, asked for by its interface; without it the interface is not there to point at.
        Assert.All(new[] { "Logging", "Validating", "Transacting" }, c =>
        {
            var e = Of(c);
            if (packages) { Assert.Equal("parsed", e.Provenance); Assert.Contains("IPipelineBehavior", facts.Entities[e.Dst].Name); }
            else { Assert.Equal("inferred", e.Provenance); Assert.Equal("mediator.behaviour-registration", e.Attrs["rule"]); Assert.Equal(e.Src, e.Dst); }
        });
        // A class that is not a behaviour is not made one by the call that names it.
        Assert.DoesNotContain(facts.Edges.Values, e => e.Rel == "registered_as" && facts.Entities[e.Src].Name.Contains("Helper"));
        // Under a condition, and in another method: registered, with the condition, and no order is said.
        var timing = Of("Timing");
        var auditing = Of("Auditing");
        Assert.All(new[] { timing, auditing }, e => { Assert.False(e.Attrs.ContainsKey("order")); Assert.Contains("not settled", (string)e.Attrs["how"]!); });
        Assert.Equal("if (timed)", timing.Attrs["when"]);
        Assert.Equal(5, all.Count);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_column_the_model_configuration_names_is_a_column_of_the_table(bool packages)
    {
        var facts = await ReadCoverage(packages ? "column-bound" : "column-words", packages);
        List<string> Columns(string table) => facts.Entities[$"db:table:{table}"].Attrs.GetValueOrDefault("columns") as List<string> ?? [];
        var payments = Columns("payments");
        // A property the class has, as before; one renamed; one the class does not have; two kept in fields.
        Assert.Contains("Id: int (key)", payments);
        Assert.Contains("Holder: string", payments);
        Assert.Contains("PaymentMethodId: int? (property CardId)", payments);
        Assert.Contains("BuyerId: int (not a member of the class)", payments);
        Assert.Contains("Alias: string (field _alias, max 200)", payments);
        Assert.Contains("PaymentToken: string (field _token, max 64, required)", payments);
        Assert.DoesNotContain(payments, c => c.StartsWith("CardId", StringComparison.Ordinal));
        // A name the code works out when it runs is not made up: the column is listed by its field, and says so.
        Assert.Contains("_secret: string (field _secret, column name not read from the code)", payments);
        // A column of an owned class, and a call of the same name on something that is no entity builder, are not columns of this table.
        Assert.DoesNotContain(payments, c => c.Contains("Road") || c.Contains("Street") || c.Contains("Stray") || c.Contains("Loose"));
        Assert.Equal(7, payments.Count);
        // A class whose configuration names no column has the columns its properties give, as before.
        Assert.Equal(["Id: int (key)", "Title: string"], Columns("plains"));
    }
}
