namespace Ctx.Tests;

// Where a handler is registered for a message on a bus (bus.AddSubscription<Message, Handler>()): a fact of its own, at the
// line of the call itself, also in a chain that began lines above. Read with the bus's library there and from the words of
// the code without it. A line that only names a message and a handler together is not a registration.
public sealed partial class LinkTests
{
    const string Subscriptions = """
        using System.Threading.Tasks;
        using Microsoft.Extensions.DependencyInjection;
        using Bus;
        using MassTransit;
        namespace Bus
        {
            public interface IIntegrationEventHandler<in T> { Task Handle(T message); }
        }
        namespace MassTransit
        {
            public interface IConsumer<in T> { Task Consume(T message); }
            public interface IRegistrationConfigurator { void AddConsumer<T>(); }
        }
        namespace Shop
        {
            public record OrderPaid(int Id);
            public record OrderShipped(int Id);
            public record StockLow(int Id);
            public record Refunded(int Id);
            public class OrderPaidHandler : IIntegrationEventHandler<OrderPaid> { public Task Handle(OrderPaid message) => Task.CompletedTask; }
            public class OrderShippedHandler : IIntegrationEventHandler<OrderShipped> { public Task Handle(OrderShipped message) => Task.CompletedTask; }
            public class StockLowHandler : IIntegrationEventHandler<StockLow> { public Task Handle(StockLow message) => Task.CompletedTask; }
            public class RefundedHandler : IIntegrationEventHandler<Refunded> { public Task Handle(Refunded message) => Task.CompletedTask; }
            public class PaidConsumer : IConsumer<OrderPaid> { public Task Consume(OrderPaid message) => Task.CompletedTask; }
            public class NotAHandler { }
            public class Mapper { public void Map<TFrom, TTo>() { } }
            public class Pair<TLeft, TRight> { }
            public static class Wiring
            {
                public static void Add(IEventBusBuilder bus, IRegistrationConfigurator transit, bool low)
                {
                    bus
                        .AddSubscription<OrderPaid, OrderPaidHandler>()
                        .AddSubscription<OrderShipped, OrderShippedHandler>();
                    if (low) bus.AddSubscription<StockLow, StockLowHandler>();
                    transit.AddConsumer<PaidConsumer>();
                }
                public static void Elsewhere(IEventBusBuilder bus, Mapper mapper, IServiceCollection services)
                {
                    mapper.Map<Refunded, RefundedHandler>();
                    bus.Unsubscribe<Refunded, RefundedHandler>();
                    bus.AddSubscription<OrderPaid, RefundedHandler>();
                    bus.AddSubscription<Refunded, NotAHandler>();
                    services.AddTransient<IIntegrationEventHandler<Refunded>, RefundedHandler>();
                    var types = (typeof(Refunded), typeof(RefundedHandler));
                    var pair = new Pair<Refunded, RefundedHandler>();
                }
            }
        }
        """;

    // The bus's own library: there in one reading, not loaded in the other.
    const string BusLibrary = """
        namespace Bus
        {
            public interface IEventBusBuilder { }
            public static class EventBusBuilderExtensions
            {
                public static IEventBusBuilder AddSubscription<T, TH>(this IEventBusBuilder bus) where TH : class, IIntegrationEventHandler<T> => bus;
                public static IEventBusBuilder Unsubscribe<T, TH>(this IEventBusBuilder bus) => bus;
            }
        }
        """;

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_handler_registered_for_a_message_is_a_fact_at_the_line_of_the_call(bool library)
    {
        var dir = Path.Combine(_root, library ? "subscribe-bound" : "subscribe-words");
        Write(Path.Combine(dir, "Shop"), "Shop.csproj", WebProject);
        Write(Path.Combine(dir, "Shop"), "Program.cs", "var app = WebApplication.CreateBuilder(args).Build();\napp.Run();\n");
        Write(Path.Combine(dir, "Shop"), "Shop.cs", Subscriptions);
        if (library) Write(Path.Combine(dir, "Shop"), "Bus.cs", BusLibrary);
        var facts = (await Indexer.RunAsync(dir, restore: false, "test", _ => { }))!.Facts;

        var lines = Subscriptions.Split('\n');
        int LineOf(string text) => Array.FindIndex(lines, l => l.Contains(text)) + 1;
        var all = facts.Edges.Values.Where(e => e.Rel == "subscribes").ToList();
        Edge Of(string message, string handler) => Assert.Single(all, e => facts.Entities[e.Dst].Name.EndsWith("." + message) && ((string)e.Attrs["registers"]!).EndsWith("." + handler));

        // Each registration of a chain at its own line, not at the line the statement starts on.
        var paid = Of("OrderPaid", "OrderPaidHandler");
        var shipped = Of("OrderShipped", "OrderShippedHandler");
        Assert.Equal(LineOf(".AddSubscription<OrderPaid, OrderPaidHandler>()"), paid.Line);
        Assert.Equal(LineOf(".AddSubscription<OrderShipped, OrderShippedHandler>()"), shipped.Line);
        Assert.Equal(paid.Line + 1, shipped.Line);
        // Under a condition: registered, with the condition.
        var low = Of("StockLow", "StockLowHandler");
        Assert.Equal("if (low)", low.Attrs["when"]);
        Assert.All(new[] { paid, shipped, low }, e =>
        {
            Assert.EndsWith("Wiring.Add", facts.Entities[e.Src].Name.Split('(')[0]);
            Assert.Equal("AddSubscription", e.Attrs["how"]);
            // Bound by the compiler it is a fact of the code; from the words it is worked out, and says so with its rule.
            Assert.Equal(library ? "parsed" : "inferred", e.Provenance);
            if (!library) Assert.Equal("bus.subscription-registration", e.Attrs["rule"]);
            // The class registered is the one whose method handles the message.
            var handles = Assert.Single(facts.Edges.Values, c => c.Rel == "consumes" && c.Dst == e.Dst && facts.Entities[c.Src].Name.Contains(((string)e.Attrs["registers"]!) + "."));
            Assert.Equal(e.Attrs["subscriber"], facts.Edges.Values.Single(m => m.Rel == "has_member" && m.Dst == handles.Src).Src);
        });
        // A consumer registered by its class alone (MassTransit): for the message it says it consumes.
        var consumer = Of("OrderPaid", "PaidConsumer");
        Assert.Equal(LineOf("transit.AddConsumer<PaidConsumer>()"), consumer.Line);
        Assert.Equal("parsed", consumer.Provenance);

        // Not registrations: a mapping that names the two classes, a subscription taken away, a handler of another message,
        // a class that is no handler, a registration with the container, typeof, a generic class closed over the two.
        Assert.Equal(4, all.Count);
        Assert.DoesNotContain(all, e => facts.Entities[e.Dst].Name.EndsWith(".Refunded"));
        Assert.DoesNotContain(all, e => ((string)e.Attrs["registers"]!).EndsWith("RefundedHandler") || ((string)e.Attrs["registers"]!).EndsWith("NotAHandler"));
        Assert.DoesNotContain(all, e => facts.Entities[e.Src].Name.Contains("Wiring.Elsewhere"));
        // The handler of Refunded is still a handler: what is not known is where it is registered.
        Assert.Contains(facts.Edges.Values, c => c.Rel == "consumes" && facts.Entities[c.Dst].Name.EndsWith(".Refunded"));
    }
}
