using System.Collections.Concurrent;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Operations;

namespace Ctx;

// The boundary of a repository: what it offers to other services and what it calls outside itself.
//   serves_http / calls_http     member -> http_route      ASP.NET controllers, minimal APIs, Azure Functions;
//                                                          HttpClient, Refit, RestSharp, WebClient
//   consumes / publishes         member -> message type    MassTransit, NServiceBus, Rebus, Wolverine
//   consumes / publishes         member -> queue           Azure Service Bus, RabbitMQ, Kafka, CAP, Functions triggers
//   serves_grpc / calls_grpc     member -> grpc_service    classes and clients generated from .proto files
// These facts are what `contexus link` matches between repositories.

/// <summary>One way in or out of the repository, seen in a method body.</summary>
sealed record Seen(ISymbol Owner, string Rel, string Kind, string Key, ITypeSymbol? Type, Location Location,
                   string Text, string Via, string? Host = null, bool Partial = false, ISymbol? Handler = null, string? Body = null, ISymbol? HandsTo = null, string? Version = null,
                   int HandlerParam = -1, List<string>? Checks = null, Shape? Gives = null, Shape? Reads = null, IMethodSymbol? Lambda = null);

/// <summary>Finds the ways in and out that are written as calls: `http.GetAsync("/orders")`, `app.MapGet(...)`,
/// `bus.Publish(message)`. Runs inside the same pass over the code as the core reader.</summary>
static class BodyDoors
{
    public const string NoAddress = "HTTP call whose address is not in the code";
    /// <summary>An address that is written out and is a host with nothing after it: in the code, with no path a route could be matched by.</summary>
    public const string RootCall = "HTTP call to the root of a host: it has no path to match a route by";
    public const string NoPattern = "HTTP route whose pattern is not in the code";
    public const string NoQueueName = "queue or topic whose name is not in the code";
    public const string NoMessageType = "message whose type is not in the code";

    static readonly string[] Buses = ["MassTransit", "NServiceBus", "Rebus", "Wolverine"];

    /// <summary>The message library a namespace belongs to, or null.</summary>
    public static string? Bus(INamespaceSymbol? ns)
    {
        var name = ns?.ToDisplayString() ?? "";
        return Buses.FirstOrDefault(b => name == b || name.StartsWith(b + ".", StringComparison.Ordinal));
    }

    static readonly string[] Prefixes =
        ["Get", "Post", "Put", "Delete", "Patch", "Download", "Upload", "Create", "Map", "Publish", "Send", "Produce", "Subscribe", "Basic", "QueueBind", "AddGrpcClient", "Routes"];

    static string? VerbOf(string method) =>
        method.StartsWith("Get", StringComparison.Ordinal) ? "GET"
        : method.StartsWith("Post", StringComparison.Ordinal) ? "POST"
        : method.StartsWith("Put", StringComparison.Ordinal) ? "PUT"
        : method.StartsWith("Delete", StringComparison.Ordinal) ? "DELETE"
        : method.StartsWith("Patch", StringComparison.Ordinal) ? "PATCH" : null;

    /// <summary>A client class generated from a .proto file: Greeter.GreeterClient, nested in Greeter.</summary>
    public static INamedTypeSymbol? GrpcClientOf(ITypeSymbol? type)
    {
        if (type is not INamedTypeSymbol { TypeKind: not TypeKind.Error, ContainingType: { } outer } named || named.Name != outer.Name + "Client") return null;
        for (var b = named.BaseType; b != null; b = b.BaseType)
            if (b.Name == "ClientBase") return outer;
        return null;
    }

    public static void Inspect(IOperation op, ISymbol owner, ConcurrentBag<Seen> seen, ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> missed, ConcurrentBag<Note> notes)
    {
        // An exception here would switch the whole reader off for the project, so it becomes a gap instead.
        try { Run(op, owner, seen, missed, notes); }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            missed.Add((op.Syntax.GetLocation(), "reader error: a call to another service may be missing here", owner));
        }
    }

    static void Run(IOperation op, ISymbol owner, ConcurrentBag<Seen> seen, ConcurrentBag<(Location Location, string Reason, ISymbol? Owner)> missed, ConcurrentBag<Note> notes)
    {
        var loc = op.Syntax.GetLocation();
        void Miss(string reason) => missed.Add((loc, reason, owner));
        void Add(string rel, string kind, string key, string text, string via, ITypeSymbol? type = null, string? host = null, bool partial = false, ISymbol? handler = null, string? body = null, ISymbol? handsTo = null, string? version = null, int handlerParam = -1, List<string>? checks = null, Shape? gives = null, Shape? reads = null, IMethodSymbol? lambda = null) =>
            seen.Add(new Seen(owner, rel, kind, key, type, loc, text, via, host, partial, handler, body, handsTo, version, handlerParam, checks, gives, reads, lambda));
        void HttpCall(string verb, IOperation? address, string via, Shape? sends = null)
        {
            // Parts that come from configuration are filled in once every project has been read (CoreReader.Finish).
            if (Eval.Text(address) is not { } raw) { Miss(NoAddress); return; }
            Add("calls_http", "http", "", $"{verb} {raw}", via, gives: sends, reads: ContractFields.Reads(op));
        }
        void Queue(string rel, string? name, string via, Shape? sends = null)
        {
            if (string.IsNullOrWhiteSpace(name)) { Miss(NoQueueName); return; }
            Add(rel, "queue", "", name.Trim(), via, gives: sends);
        }

        if (op is IObjectCreationOperation created)
        {
            if (created.Type is not INamedTypeSymbol type) return;
            IOperation? Arg(params string[] names) => created.Arguments
                .FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter != null && names.Contains(a.Parameter.Name))?.Value;
            IOperation? Set(string property) => created.Initializer?.Initializers.OfType<ISimpleAssignmentOperation>()
                .FirstOrDefault(a => a.Target is IPropertyReferenceOperation p && p.Property.Name == property)?.Value;
            switch (type.Name)
            {
                case "HttpRequestMessage" when type.ContainingNamespace?.ToDisplayString() == "System.Net.Http":
                    var method = Eval.Strip(Arg("method") ?? Set("Method"));
                    var verb = method switch
                    {
                        IPropertyReferenceOperation p => p.Property.Name.ToUpperInvariant(),
                        IObjectCreationOperation o => Eval.Constant(o.Arguments.FirstOrDefault()?.Value)?.ToUpperInvariant() ?? "ANY",
                        null => "GET",
                        _ => "ANY",
                    };
                    HttpCall(verb, Arg("requestUri") ?? Set("RequestUri"), "HttpClient", ContractFields.RequestBody(created, Set("Content")));
                    break;
                case "RestRequest" when type.ContainingNamespace?.ToDisplayString() == "RestSharp":
                    var restVerb = Eval.Strip(Arg("method") ?? Set("Method")) is IFieldReferenceOperation f ? f.Field.Name.ToUpperInvariant() : "GET";
                    HttpCall(restVerb, Arg("resource") ?? Set("Resource"), "RestSharp");
                    break;
                default:
                    if (GrpcClientOf(type) is { } service) Add("calls_grpc", "grpc", "", service.Name, "gRPC", service);
                    break;
            }
            return;
        }

        if (op is not IInvocationOperation i) return;
        var target = i.TargetMethod.ReducedFrom ?? i.TargetMethod;
        var name = target.Name;
        if (target.ContainingType is not { } container) return;
        // A guard put on what a mapping helper returns (`orders.MapOrdersApiV1().RequireAuthorization()`), or on the
        // group handed to it (`app.MapGroup("/api").RequireAuthorization().MapTodos()`): every route it maps has it.
        if (target.Locations.Any(l => l.IsInSource) && (Builder(target.ReturnType) || target.Parameters.Any(p => Builder(p.Type))))
        {
            var applied = Guards(i.Parent, 0, upward: true).Concat(Guards(Receiver(i), 0)).Distinct().ToList();
            if (applied.Count > 0) Add("guards", "guard", "", string.Join("\n", applied), "route guard", handler: target);
            // The group it maps on (`group = endpoints.MapGroup("api/v{version:apiVersion}/catalog")...; group.MapDeleteProductEndpoint()`):
            // its prefix and API version go in front of the routes the helper maps on what it is given.
            // A group made on a builder the method is given (IModule.MapEndpoints(endpoints)) keeps its own part, marked partial.
            if (target.Parameters.Any(p => Builder(p.Type)) && Prefix(Receiver(i), 0) is ({ Length: > 0 } groupPrefix, var groupPartial))
                Add("route-prefix", "prefix", "", groupPrefix, "group prefix", handler: target, version: ApiVersion(Receiver(i), 0), partial: groupPartial);
        }
        // A call on a generated gRPC client: `client.GetBasketAsync(request)` is the call GetBasket of that service.
        if (target.MethodKind == MethodKind.Ordinary && name != "NewInstance" && GrpcClientOf(container) is { } called)
        {
            Add("calls_grpc", "grpc", name.EndsWith("Async", StringComparison.Ordinal) && name.Length > 5 ? name[..^5] : name, called.Name, "gRPC", called);
            return;
        }
        if (!Prefixes.Any(p => name.StartsWith(p, StringComparison.Ordinal))) return;
        var ns = container.ContainingNamespace?.ToDisplayString() ?? "";
        IOperation? Argument(params string[] names) => i.Arguments
            .FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter != null && names.Contains(a.Parameter.Name))?.Value;

        // ---- HTTP calls
        if (ns is "System.Net.Http" or "System.Net.Http.Json" && container.Name is "HttpClient" or "HttpClientJsonExtensions" or "HttpClientExtensions")
        {
            // The body given at the call: an object to PostAsJsonAsync, or content made from one.
            if (VerbOf(name) is { } verb && Argument("requestUri") is { } address)
                HttpCall(verb, address, "HttpClient", name.Contains("AsJson", StringComparison.Ordinal) ? ContractFields.Value(Argument("value")) : ContractFields.Content(Argument("content")));
            return;
        }
        if (ns == "System.Net" && container.Name == "WebClient")
        {
            if (name.StartsWith("Download", StringComparison.Ordinal)) HttpCall("GET", Argument("address"), "WebClient");
            else if (name.StartsWith("Upload", StringComparison.Ordinal)) HttpCall("POST", Argument("address"), "WebClient");
            return;
        }
        if (ns == "System.Net" && container.Name is "WebRequest" or "HttpWebRequest" && name is "Create" or "CreateHttp")
        {
            HttpCall("ANY", Argument("requestUriString", "requestUri"), "WebRequest");
            return;
        }

        // ---- HTTP routes mapped in code (minimal APIs)
        if (ns.StartsWith("Microsoft.AspNetCore", StringComparison.Ordinal) &&
            name is "MapGet" or "MapPost" or "MapPut" or "MapDelete" or "MapPatch" or "MapMethods" or "Map")
        {
            if (Argument("pattern") is not { } patternArg) return;
            // Map(RoutePattern, RequestDelegate) and friends take a string in every overload we care about.
            if (patternArg.Type?.SpecialType != SpecialType.System_String && Eval.Strip(patternArg)?.Type?.SpecialType != SpecialType.System_String) return;
            // A pattern a helper is given keeps its parameter, to be filled in from the callers (see Finish).
            var pattern = Eval.Text(patternArg) is not { } route ? null : Eval.Parameter(route) != null ? route : Redact.Value(Eval.Plain(route)!);
            if (pattern == null) { Miss(NoPattern); return; }
            var verbs = name switch
            {
                "Map" => ["ANY"],
                "MapMethods" => Eval.Strip(Argument("httpMethods")) is IArrayCreationOperation { Initializer: { } init }
                    ? init.ElementValues.Select(v => Eval.Constant(v)?.ToUpperInvariant() ?? "ANY").Distinct().ToList() : ["ANY"],
                _ => new List<string> { name[3..].ToUpperInvariant() },
            };
            var (prefix, partial) = Prefix(Receiver(i), 0);
            var template = prefix.TrimEnd('/') + "/" + pattern.TrimStart('/');
            // What answers the route: a method named there (`MapPost("/", CreateOrderAsync)`) is the one that serves
            // it; a lambda is part of the method it is written in, and its lines are kept so its calls can be told
            // from those of the routes mapped next to it.
            var answer = Eval.Strip(Argument("handler", "requestDelegate"));
            var named = answer is IDelegateCreationOperation { Target: IMethodReferenceOperation { Method: { MethodKind: MethodKind.Ordinary } method } } ? method : null;
            // A helper of the application's own (`MapGet(this IEndpointRouteBuilder b, Delegate handler, string pattern)`):
            // its callers name the handler, and the route is worked out at each of them (see Finish).
            var handlerParam = answer is IParameterReferenceOperation { Parameter: { } hp } && SymbolEqualityComparer.Default.Equals(hp.ContainingSymbol, owner) ? hp.Ordinal : -1;
            var lines = named == null && answer != null && answer.Syntax.GetLocation().GetLineSpan() is var span
                ? $"{span.StartLinePosition.Line + 1}-{span.EndLinePosition.Line + 1}" : null;
            // The API version the route belongs to: its group's HasApiVersion(1.0), or MapToApiVersion on the route itself.
            var version = ApiVersion(i.Parent, 0, upward: true) ?? ApiVersion(Receiver(i), 0);
            // What guards it: .RequireAuthorization(), .AllowAnonymous(), rate limits and filters, on the route and on its group.
            var checks = Guards(i.Parent, 0, upward: true).Concat(Guards(Receiver(i), 0)).Distinct().ToList();
            // Written on the lambda itself: MapDelete("/{id}", [Authorize(Roles = "Admin")] async (int id) => …).
            if ((answer is IDelegateCreationOperation { Target: IAnonymousFunctionOperation f } ? f : answer as IAnonymousFunctionOperation) is { Symbol: { } lambda })
                checks.AddRange(lambda.GetAttributes().Where(a => a.AttributeClass is { } c && GuardAttribute(c)).Select(a => $"[{CoreReader.AttributeText(a)}]"));
            // What a lambda answers with is read here; what a named method answers with, once every project is read (see Finish).
            var answers = (answer is IDelegateCreationOperation { Target: IAnonymousFunctionOperation made } ? made : answer as IAnonymousFunctionOperation) is { } written ? ContractFields.Answers(written.Symbol, () => written) : null;
            foreach (var verb in verbs) Add("serves_http", "http", "", $"{verb} {template}", "minimal API", partial: partial, handler: named, body: lines, handsTo: CoreReader.HandsTo(answer), version: version, handlerParam: handlerParam, checks: checks.Count > 0 ? checks : null, gives: answers,
                // A lambda's own parameters are what the request is read into, also when it only hands them to a method.
                lambda: (answer is IDelegateCreationOperation { Target: IAnonymousFunctionOperation own } ? own : answer as IAnonymousFunctionOperation)?.Symbol);
            return;
        }
        // ---- routes a library answers itself: MapHealthChecks("/health"), YARP's MapForwarder("/{**catch-all}", destination).
        // No method of the application handles them, so the route is there with what answers it and no handler.
        if (ns.StartsWith("Microsoft.AspNetCore", StringComparison.Ordinal) && name is "MapHealthChecks" or "MapForwarder")
        {
            if (Argument("pattern") is not { } libraryPattern || Eval.Plain(Eval.Text(libraryPattern)) is not { } libraryRoute) { Miss(NoPattern); return; }
            var (libraryPrefix, libraryPartial) = Prefix(Receiver(i), 0);
            var libraryTemplate = libraryPrefix.TrimEnd('/') + "/" + Redact.Value(libraryRoute).TrimStart('/');
            Add("serves_http", "http", "", $"ANY {libraryTemplate}", name == "MapHealthChecks" ? "health checks" : "YARP forwarder", partial: libraryPartial);
            return;
        }
        // ---- FastEndpoints: Get("/orders/{id}") in an endpoint's Configure(); its HandleAsync answers the route.
        if (ns == "FastEndpoints" && name is "Get" or "Post" or "Put" or "Delete" or "Patch" or "Routes" &&
            owner is IMethodSymbol { Name: "Configure", ContainingType: { } endpoint })
        {
            var patterns = Each(i.Arguments.Select(a => a.Value)).Select(v => Eval.Plain(Eval.Text(v))).ToList();
            if (patterns.Count == 0 || patterns.Any(p => p == null)) { Miss(NoPattern); return; }
            var verbs = name == "Routes" ? FastVerbs(i) : [name.ToUpperInvariant()];
            var (group, partial) = FastGroup(i);
            for (var t = endpoint; t != null && t.ContainingNamespace?.ToDisplayString() != "FastEndpoints"; t = t.BaseType)
                if (t.GetMembers().OfType<IMethodSymbol>().FirstOrDefault(m => m is { Name: "HandleAsync" or "ExecuteAsync", IsOverride: true }) is { } handler)
                {
                    foreach (var pattern in patterns)
                        foreach (var verb in verbs)
                            Add("serves_http", "http", "", $"{verb} {group}/{Redact.Value(pattern!).TrimStart('/')}", "FastEndpoints", partial: partial, handler: handler);
                    return;
                }
            foreach (var pattern in patterns)
                foreach (var verb in verbs)
                    Add("serves_http", "http", "", $"{verb} {group}/{Redact.Value(pattern!).TrimStart('/')}", "FastEndpoints", partial: partial);
            return;
        }
        if (name == "AddGrpcClient" && i.TargetMethod.TypeArguments.Length == 1 && GrpcClientOf(i.TargetMethod.TypeArguments[0]) is { } grpc)
        {
            Add("calls_grpc", "grpc", "", grpc.Name, "gRPC", grpc, host: BodyNotes.GrpcAddress(i.Syntax));
            return;
        }

        // The client is generated during the build and was not there: its name still says which service.
        if (name == "AddGrpcClient" && i.TargetMethod.TypeArguments is [{ TypeKind: TypeKind.Error, Name: { Length: > 6 } unresolved }])
        {
            notes.Add(new Note("grpc-syntax", owner, loc, Text: unresolved, More: BodyNotes.GrpcAddress(i.Syntax) is { } address ? [address] : null));
            return;
        }

        // ---- messages, by type
        if ((Bus(container.ContainingNamespace) ?? OwnBus(container, name)) is { } bus && name is "Publish" or "PublishAsync" or "Send" or "SendAsync")
        {
            // A base class or interface (`Publish(IntegrationEvent e)`) does not say which message it is.
            static bool Real(ITypeSymbol? t) => t is INamedTypeSymbol { IsAnonymousType: false, IsAbstract: false, TypeKind: TypeKind.Class or TypeKind.Struct, SpecialType: not SpecialType.System_Object };
            var message = i.TargetMethod.TypeArguments.FirstOrDefault(Real);
            var argument = i.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter != null &&
                                                           (a.Parameter.Name.Contains("message", StringComparison.OrdinalIgnoreCase) ||
                                                            a.Parameter.Name.Contains("event", StringComparison.OrdinalIgnoreCase) ||
                                                            a.Parameter.Name == "evt"));
            // What the bus is declared to take (IntegrationEvent, say): every message is a class derived from it.
            if (argument?.Parameter?.OriginalDefinition.Type is INamedTypeSymbol { IsSealed: false, SpecialType: SpecialType.None, TypeKind: TypeKind.Class or TypeKind.Interface } taken &&
                taken.Locations.Any(l => l.IsInSource))
                notes.Add(new Note("message-base", owner, loc, taken, Text: bus));
            if (message == null)
            {
                var arg = argument?.Value;
                var value = Eval.Strip(arg);
                // Handed on as the very type the bus takes (`Publish(IntegrationEvent e)` called with such a
                // variable): the real message is a class derived from it, chosen by the caller.
                var passedOn = value is not IObjectCreationOperation && arg is IConversionOperation == false &&
                               i.Arguments.Any(a => a.Value == arg && SymbolEqualityComparer.Default.Equals(a.Parameter?.Type, value?.Type)) &&
                               value?.Type is { IsSealed: false, TypeKind: TypeKind.Class };
                if (!passedOn && Real(value?.Type)) message = value!.Type;
                // The message is a parameter of this method: whoever calls this method says which message it is.
                else if (value is IParameterReferenceOperation { Parameter: { ContainingSymbol: IMethodSymbol { MethodKind: not (MethodKind.AnonymousFunction or MethodKind.LocalFunction) } wrapper } handed })
                {
                    notes.Add(new Note("forward", owner, loc, wrapper.OriginalDefinition, handed, bus, Index: handed.Ordinal));
                    return;
                }
            }
            if (message == null) { Miss(NoMessageType); return; }
            Add("publishes", "message", "", message.Name, bus, message, gives: ContractFields.Of(message));
            return;
        }

        // ---- queues and topics, by name
        if (ns.StartsWith("Azure.Messaging.ServiceBus", StringComparison.Ordinal))
        {
            var rel = name == "CreateSender" ? "publishes" : name is "CreateProcessor" or "CreateReceiver" or "CreateSessionProcessor" ? "consumes" : null;
            if (rel == null) return;
            var first = i.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Type.SpecialType == SpecialType.System_String);
            if (first != null) Queue(rel, Eval.Text(first.Value), "Azure Service Bus");
        }
        else if (ns.StartsWith("RabbitMQ.Client", StringComparison.Ordinal))
        {
            if (name is "BasicPublish" or "BasicPublishAsync")
            {
                var exchange = Eval.Text(Argument("exchange"));
                Queue("publishes", string.IsNullOrEmpty(exchange) ? Eval.Text(Argument("routingKey")) : exchange, "RabbitMQ");
            }
            else if (name is "BasicConsume" or "BasicConsumeAsync") Queue("consumes", Eval.Text(Argument("queue")), "RabbitMQ");
            else if (name is "QueueBind" or "QueueBindAsync") Queue("consumes", Eval.Text(Argument("exchange")), "RabbitMQ");
        }
        else if (ns.StartsWith("Confluent.Kafka", StringComparison.Ordinal))
        {
            if (name is "Produce" or "ProduceAsync")
            {
                if (Argument("topic") is { } topic && Eval.Strip(topic)?.Type?.SpecialType == SpecialType.System_String) Queue("publishes", Eval.Text(topic), "Kafka");
            }
            else if (name == "Subscribe")
            {
                if (Argument("topic") is { } topic) Queue("consumes", Eval.Text(topic), "Kafka");
                else Miss(NoQueueName);
            }
        }
        else if (ns.StartsWith("DotNetCore.CAP", StringComparison.Ordinal) && name.StartsWith("Publish", StringComparison.Ordinal))
            Queue("publishes", Eval.Text(Argument("name")), "CAP", ContractFields.Value(Argument("contentObj")));
    }

    public const string OwnBusLabel = "event bus (recognised by its name)";

    /// <summary>A team's own event bus, which no library list can know: a type named like IEventBus or
    /// IMessageBus with a Publish method. MediatR is left out because it stays inside one process.</summary>
    static string? OwnBus(INamedTypeSymbol container, string method) =>
        method is "Publish" or "PublishAsync" &&
        (container.Name.EndsWith("EventBus", StringComparison.Ordinal) || container.Name.EndsWith("MessageBus", StringComparison.Ordinal) || container.Name.EndsWith("EventPublisher", StringComparison.Ordinal)) &&
        !(container.ContainingNamespace?.ToDisplayString() ?? "").StartsWith("MediatR", StringComparison.Ordinal)
            ? OwnBusLabel : null;

    /// <summary>The same for the receiving side: a class that implements IIntegrationEventHandler&lt;T&gt; and the like.</summary>
    public static string? HandlerBus(INamedTypeSymbol iface) =>
        Bus(iface.ContainingNamespace) is { } bus ? (iface.Name is "IConsumer" or "IHandleMessages" ? bus : null)
        : iface.Name is "IIntegrationEventHandler" or "IEventHandler" or "IMessageHandler" or "IConsumer" or "IDomainEventHandler" &&
          !(iface.ContainingNamespace?.ToDisplayString() ?? "").StartsWith("MediatR", StringComparison.Ordinal) ? OwnBusLabel : null;

    /// <summary>What a call is made on: `app` in `app.MapGet(...)`, also when MapGet is an extension method.</summary>
    internal static IOperation? Receiver(IInvocationOperation i) =>
        i.Instance ?? (i.TargetMethod is { IsExtensionMethod: true, ReducedFrom: null }
            ? i.Arguments.FirstOrDefault(a => a.Parameter?.Ordinal == 0)?.Value : null);

    /// <summary>The route prefix in front of a mapped route: `app.MapGroup("/api").MapGet("/x")`. The second
    /// value says the prefix may be incomplete, because the group came from somewhere this method does not show.</summary>
    /// <summary>The API version a route is mapped under: HasApiVersion or MapToApiVersion on the chain that builds it,
    /// read down from the group it is mapped on or up from the route itself.</summary>
    static string? ApiVersion(IOperation? op, int depth, bool upward = false)
    {
        // Every version named: a group declared with .HasApiVersion(1, 0).HasApiVersion(2, 0) serves both.
        var found = new List<string>();
        if (upward)
        {
            for (var up = op; up != null && depth < 8; up = up.Parent, depth++)
            {
                if (up is IInvocationOperation { TargetMethod.Name: "MapToApiVersion" or "HasApiVersion" } v) { if (VersionText(v) is { } text) found.Add(text); }
                else if (up is not (IInvocationOperation or IArgumentOperation or IConversionOperation)) break;
            }
        }
        else Down(op, depth);
        return found.Count == 0 ? null : string.Join(", ", found.Distinct().OrderBy(VersionKey).ThenBy(v => v, StringComparer.Ordinal));

        void Down(IOperation? at, int level)
        {
            at = Eval.Strip(at);
            if (at == null || level > 8) return;
            switch (at)
            {
                case IInvocationOperation { TargetMethod.Name: "HasApiVersion" or "MapToApiVersion" } v:
                    if (VersionText(v) is { } text) found.Add(text);
                    Down(Receiver(v), level + 1);
                    break;
                // .WithApiVersionSet(versionSet): the versions of that set.
                case IInvocationOperation { TargetMethod.Name: "WithApiVersionSet" } set:
                    Down(set.Arguments.LastOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit)?.Value, level + 1);
                    Down(Receiver(set), level + 1);
                    break;
                case IInvocationOperation chained: Down(Receiver(chained), level + 1); break;
                case ILocalReferenceOperation local: Down(Eval.Initializer(local.Local, at.SemanticModel), level + 1); break;
            }
        }
    }

    /// <summary>An attribute that guards a route: [Authorize], [AllowAnonymous], rate limits, antiforgery, or a filter of the repository's own.</summary>
    static bool GuardAttribute(INamedTypeSymbol c)
    {
        for (var t = c; t != null; t = t.BaseType)
            if (t.Name is "AuthorizeAttribute" or "AllowAnonymousAttribute" or "EnableRateLimitingAttribute" or "DisableRateLimitingAttribute" or "ValidateAntiForgeryTokenAttribute"
                or "RequireAntiforgeryTokenAttribute" or "IgnoreAntiforgeryTokenAttribute" or "RequireHttpsAttribute" or "ServiceFilterAttribute" or "TypeFilterAttribute") return true;
        return c.AllInterfaces.Any(x => x.Name is "IAuthorizeData" or "IAllowAnonymous" or "IAuthorizationFilter" or "IAsyncAuthorizationFilter" or "IActionFilter" or "IAsyncActionFilter" or "IEndpointFilter");
    }

    static bool Builder(ITypeSymbol? t) => t != null && (t.Name is "RouteGroupBuilder" or "IEndpointRouteBuilder" or "IEndpointConventionBuilder" or "RouteHandlerBuilder" ||
                                                         t.AllInterfaces.Any(x => x.Name is "IEndpointConventionBuilder" or "IEndpointRouteBuilder"));

    static readonly HashSet<string> GuardCalls = new(StringComparer.Ordinal)
        { "RequireAuthorization", "AllowAnonymous", "RequireRateLimiting", "DisableRateLimiting", "AddEndpointFilter", "AddEndpointFilterFactory", "RequireHost", "DisableAntiforgery" };

    /// <summary>The calls on a route or its group that guard it, as written: RequireAuthorization("Admin"), AddEndpointFilter&lt;ValidationFilter&gt;.</summary>
    static IEnumerable<string> Guards(IOperation? op, int depth, bool upward = false)
    {
        var found = new List<string>();
        if (upward)
        {
            for (var up = op; up != null && depth < 8; up = up.Parent, depth++)
            {
                if (up is IInvocationOperation g && IsGuard(g)) found.Add(GuardText(g));
                else if (up is not (IInvocationOperation or IArgumentOperation or IConversionOperation)) break;
            }
            return found;
        }
        for (var at = Eval.Strip(op); at != null && depth < 8; depth++)
        {
            switch (at)
            {
                case IInvocationOperation g when IsGuard(g): found.Add(GuardText(g)); at = Eval.Strip(Receiver(g)); break;
                case IInvocationOperation chained: at = Eval.Strip(Receiver(chained)); break;
                case ILocalReferenceOperation local: at = Eval.Strip(Eval.Initializer(local.Local, at.SemanticModel)); break;
                default: at = null; break;
            }
        }
        return found;
    }

    /// <summary>A guard call, or the repository's own helper that puts one on: .RequirePermission(Permissions.Products.Delete).</summary>
    static bool IsGuard(IInvocationOperation g)
    {
        var m = (g.TargetMethod.ReducedFrom ?? g.TargetMethod).OriginalDefinition;
        if (GuardCalls.Contains(m.Name)) return true;
        if (!m.IsExtensionMethod || !m.Name.StartsWith("Require", StringComparison.Ordinal) || m.DeclaringSyntaxReferences.Length == 0 || m.Parameters is not [var on, ..]) return false;
        return Builder(on.Type) || on.Type is ITypeParameterSymbol p && p.ConstraintTypes.Any(Builder);
    }

    static string GuardText(IInvocationOperation g)
    {
        var name = g.TargetMethod.Name + (g.TargetMethod.TypeArguments is [var t, ..] && g.TargetMethod.Name.StartsWith("AddEndpointFilter", StringComparison.Ordinal) ? $"<{t.Name}>" : "");
        // RequireAuthorization("Staff") passes its names through params string[].
        var args = g.Arguments.Where(a => a.ArgumentKind != ArgumentKind.DefaultValue && !(g.TargetMethod.IsExtensionMethod && a.Parameter?.Ordinal == 0))
            .SelectMany(a => a.ArgumentKind == ArgumentKind.Explicit ? [a.Value]
                : Eval.Strip(a.Value) is IArrayCreationOperation { Initializer: { } given } ? given.ElementValues : [])
            .Select(v => Eval.Strip(v) is IDelegateCreationOperation or IAnonymousFunctionOperation ? "…"
                : Eval.Plain(Eval.Text(v)) is { } s ? $"\"{Redact.Value(s)}\"" : Redact.Value(v.Syntax.ToString())).ToList();
        var text = args.Count > 0 ? $"{name}({string.Join(", ", args)})" : name;
        return text.Length > 80 ? text[..80] + "…" : text;
    }

    /// <summary>1.0 before 2.0 before 10.0.</summary>
    static double VersionKey(string version) =>
        double.TryParse(version.Split('-')[0], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var n) ? n : double.MaxValue;

    /// <summary>HasApiVersion(1.0), HasApiVersion(1, 0), HasApiVersion("1.0"), HasApiVersion(new ApiVersion(2, 0)).</summary>
    static string? VersionText(IInvocationOperation v)
    {
        var given = v.Arguments.Where(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Ordinal >= (v.TargetMethod.IsExtensionMethod && v.Instance == null ? 1 : 0)).Select(a => Eval.Strip(a.Value)).ToList();
        if (given.FirstOrDefault() is IObjectCreationOperation created) given = created.Arguments.Select(a => Eval.Strip(a.Value)).ToList();
        var parts = given.Select(g => g?.ConstantValue is { HasValue: true, Value: { } value } ? Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture) : null).TakeWhile(p => p != null).ToList();
        return parts.Count switch
        {
            0 => null,
            1 => parts[0]!.Contains('.') ? parts[0] : parts[0] + ".0",
            _ => string.Join('.', parts.Take(2)),
        };
    }

    /// <summary>The values of a params argument, one by one.</summary>
    static IEnumerable<IOperation> Each(IEnumerable<IOperation> values) =>
        values.SelectMany(v => Eval.Strip(v) is IArrayCreationOperation { Initializer: { } all } ? all.ElementValues : [v]);

    internal static IOperation Root(IOperation op)
    {
        while (op.Parent != null) op = op.Parent;
        return op;
    }

    static bool Fast(IMethodSymbol m) => m.ContainingNamespace?.ToDisplayString() == "FastEndpoints";

    /// <summary>The verbs of `Verbs(Http.GET, Http.POST)` next to `Routes(...)`.</summary>
    static List<string> FastVerbs(IOperation at)
    {
        var verbs = Root(at).Descendants().OfType<IInvocationOperation>().Where(v => v.TargetMethod.Name == "Verbs" && Fast(v.TargetMethod))
            .SelectMany(v => Each(v.Arguments.Select(a => a.Value)))
            .Select(v => Eval.Strip(v) is IFieldReferenceOperation f ? f.Field.Name : Eval.Constant(v))
            .Where(v => v != null).Select(v => v!.ToUpperInvariant()).Distinct().ToList();
        return verbs.Count > 0 ? verbs : ["ANY"];
    }

    /// <summary>The prefix of `Group&lt;Admin&gt;()`: the one Admin's constructor passes to Configure("admin", ...).</summary>
    static (string Prefix, bool Partial) FastGroup(IOperation at)
    {
        var group = Root(at).Descendants().OfType<IInvocationOperation>()
            .FirstOrDefault(g => g.TargetMethod is { Name: "Group", TypeArguments: [INamedTypeSymbol] } && Fast(g.TargetMethod));
        if (group == null) return ("", false);
        var compilation = at.SemanticModel?.Compilation;
        foreach (var ctor in ((INamedTypeSymbol)group.TargetMethod.TypeArguments[0]).InstanceConstructors)
            foreach (var r in ctor.DeclaringSyntaxReferences)
            {
                if (compilation == null || !compilation.ContainsSyntaxTree(r.SyntaxTree)) continue;
                var configure = compilation.GetSemanticModel(r.SyntaxTree).GetOperation(r.GetSyntax())?.Descendants().OfType<IInvocationOperation>()
                    .FirstOrDefault(c => c.TargetMethod.Name == "Configure" && Fast(c.TargetMethod));
                if (Eval.Plain(Eval.Text(configure?.Arguments.FirstOrDefault()?.Value)) is { } prefix) return ("/" + prefix.Trim('/'), false);
            }
        return ("", true);
    }

    static (string Prefix, bool Partial) Prefix(IOperation? receiver, int depth)
    {
        receiver = Eval.Strip(receiver);
        if (receiver == null || depth > 8) return ("", true);
        if (receiver.Type?.Name == "WebApplication") return ("", false);
        switch (receiver)
        {
            case IInvocationOperation { TargetMethod.Name: "MapGroup" } group:
                var text = Eval.Plain(Eval.Text(group.Arguments.FirstOrDefault(a => a.Parameter?.Name == "prefix")?.Value));
                var (before, partial) = Prefix(Receiver(group), depth + 1);
                return text == null ? (before, true) : (before.TrimEnd('/') + "/" + text.Trim('/'), partial);
            case IInvocationOperation chained: // .WithTags(...), .RequireAuthorization() hand the same builder on
                return Prefix(Receiver(chained), depth + 1);
            case ILocalReferenceOperation local:
                return Prefix(Eval.Initializer(local.Local, receiver.SemanticModel), depth + 1);
            default:
                return ("", true);
        }
    }
}

public sealed partial class CoreReader
{
    static readonly Dictionary<string, string> HttpVerbAttributes = new(StringComparer.Ordinal)
    {
        ["HttpGet"] = "GET", ["HttpPost"] = "POST", ["HttpPut"] = "PUT", ["HttpDelete"] = "DELETE",
        ["HttpPatch"] = "PATCH", ["HttpHead"] = "HEAD", ["HttpOptions"] = "OPTIONS",
    };

    static readonly Dictionary<string, string> RefitAttributes = new(StringComparer.Ordinal)
    {
        ["Get"] = "GET", ["Post"] = "POST", ["Put"] = "PUT", ["Delete"] = "DELETE",
        ["Patch"] = "PATCH", ["Head"] = "HEAD", ["Options"] = "OPTIONS",
    };

    // Azure Functions bindings: attribute name -> which argument holds the queue or topic name.
    static readonly Dictionary<string, int> Triggers = new(StringComparer.Ordinal)
    {
        ["ServiceBusTrigger"] = 0, ["QueueTrigger"] = 0, ["EventHubTrigger"] = 0, ["RabbitMQTrigger"] = 0, ["KafkaTrigger"] = 1,
    };

    static readonly Dictionary<string, int> Outputs = new(StringComparer.Ordinal)
    {
        ["ServiceBusOutput"] = 0, ["ServiceBus"] = 0, ["QueueOutput"] = 0, ["Queue"] = 0, ["EventHubOutput"] = 0,
        ["EventHub"] = 0, ["RabbitMQOutput"] = 0, ["RabbitMQ"] = 0, ["KafkaOutput"] = 1, ["Kafka"] = 1,
    };

    sealed record ControllerInfo(string Name, string Style, bool Views, List<string> Prefixes, string? Area = null);

    Dictionary<string, string>? _protoServices;

    // ---------------------------------------------------------------- small helpers

    /// <summary>The compilation each syntax tree belongs to, for attributes declared in another project.</summary>
    readonly Dictionary<SyntaxTree, Compilation> _treeOwners = [];

    /// <summary>
    /// What an attribute of the application's own, built on ASP.NET's routing attributes, says
    /// (`class RestPutById : HttpPutAttribute { RestPutById() : base("{id:int?}") }`): the verb of the
    /// Http*Attribute it derives from, and the template it ends up with, worked out from its constructors.
    /// </summary>
    (string? Verb, string? Template) OwnRouting(AttributeData a)
    {
        if (a.AttributeClass is not { } cls || !InRepo(cls)) return (null, null);
        string? verb = null;
        for (var b = cls.BaseType; b != null && verb == null; b = b.BaseType)
            if (!InRepo(b)) HttpVerbAttributes.TryGetValue(b.Name.EndsWith("Attribute", StringComparison.Ordinal) ? b.Name[..^9] : b.Name, out verb);
        if (verb == null && cls.AllInterfaces.Any(i => i.Name == "IActionHttpMethodProvider"))
            verb = Evaluated(a, "HttpMethods")?.Split('\u0003').FirstOrDefault()?.ToUpperInvariant();
        var routes = verb != null || cls.AllInterfaces.Any(i => i.Name == "IRouteTemplateProvider");
        return (verb, routes ? Evaluated(a, "Template") : null);
    }

    /// <summary>A property of an attribute as its constructors set it, with the arguments it was given.</summary>
    string? Evaluated(AttributeData a, string property)
    {
        if (a.NamedArguments.FirstOrDefault(n => n.Key == property).Value.Value is string named) return named;
        if (a.AttributeConstructor is not { } ctor || ctor.Parameters.Length != a.ConstructorArguments.Length) return null;
        var bound = new Dictionary<int, string?>();
        for (var i = 0; i < ctor.Parameters.Length; i++)
            bound[i] = a.ConstructorArguments[i] is { Kind: TypedConstantKind.Primitive, Value: { } v } ? Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture) : null;
        return Evaluated(ctor, property, bound, 0);
    }

    string? Evaluated(IMethodSymbol ctor, string property, Dictionary<int, string?> bound, int depth)
    {
        if (depth > 4) return null;
        // A template the framework's own attribute is given: HttpGetAttribute(string template).
        if (!InRepo(ctor))
            return property == "Template" && ctor.Parameters.FirstOrDefault(p => p.Name == "template") is { } t ? bound.GetValueOrDefault(t.Ordinal) : null;
        string? Fill(IOperation? value)
        {
            value = Eval.Strip(value);
            if (value?.ConstantValue is { HasValue: true, Value: { } constant }) return Convert.ToString(constant, System.Globalization.CultureInfo.InvariantCulture);
            if (value is IParameterReferenceOperation given) return bound.GetValueOrDefault(given.Parameter.Ordinal);
            if (value is IInterpolatedStringOperation interpolated)
            {
                var sb = new System.Text.StringBuilder();
                foreach (var part in interpolated.Parts)
                    if ((part is IInterpolationOperation hole ? Fill(hole.Expression) : Fill((part as IInterpolatedStringTextOperation)?.Text)) is { } piece) sb.Append(piece);
                    else return null;
                return sb.ToString();
            }
            if (value is IBinaryOperation { OperatorKind: BinaryOperatorKind.Add } sum)
                return Fill(sum.LeftOperand) is { } left && Fill(sum.RightOperand) is { } right ? left + right : null;
            var text = Eval.Text(value);
            if (text == null) return null;
            while (Eval.Parameter(text) is var (start, length, _, ordinal))
            {
                if (bound.GetValueOrDefault(ordinal) is not { } v) return null;
                text = text[..start] + v + text[(start + length)..];
            }
            return Eval.Plain(text);
        }
        // A getter that says it: `public string Template => "{id:int}"`, `HttpMethods => new[] { "GET" }`.
        for (var t = ctor.ContainingType; t != null && InRepo(t); t = t.BaseType)
            if (t.GetMembers(property).OfType<IPropertySymbol>().FirstOrDefault() is { } prop && Body(prop) is { } getter)
                return getter is IArrayCreationOperation { Initializer: { } items } ? string.Join('\u0003', items.ElementValues.Select(Fill)) : Fill(getter);
        if (Operation(ctor) is not IConstructorBodyOperation body) return null;
        // Set in the constructor: `Template = $"api/v{version}/{resource}"`.
        var set = body.Descendants().OfType<ISimpleAssignmentOperation>()
            .FirstOrDefault(x => x.Target is IPropertyReferenceOperation p && p.Property.Name == property);
        if (set != null) return Fill(set.Value);
        // Handed to the base constructor: `: base(3, resource)`.
        if (body.Initializer?.Descendants().OfType<IInvocationOperation>().FirstOrDefault() is { TargetMethod.MethodKind: MethodKind.Constructor } chained)
        {
            var next = new Dictionary<int, string?>();
            foreach (var arg in chained.Arguments.Where(x => x.Parameter != null)) next[arg.Parameter!.Ordinal] = Fill(arg.Value);
            return Evaluated(chained.TargetMethod, property, next, depth + 1);
        }
        return null;
    }

    IOperation? Operation(ISymbol symbol)
    {
        var r = symbol.DeclaringSyntaxReferences.FirstOrDefault();
        return r != null && _treeOwners.TryGetValue(r.SyntaxTree, out var c) ? c.GetSemanticModel(r.SyntaxTree).GetOperation(r.GetSyntax()) : null;
    }

    /// <summary>What a getter returns when it is one expression.</summary>
    IOperation? Body(IPropertySymbol p)
    {
        var syntax = p.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax();
        if (syntax is not Microsoft.CodeAnalysis.CSharp.Syntax.PropertyDeclarationSyntax decl || !_treeOwners.TryGetValue(decl.SyntaxTree, out var c)) return null;
        var model = c.GetSemanticModel(decl.SyntaxTree);
        var expr = decl.ExpressionBody?.Expression
                   ?? decl.AccessorList?.Accessors.FirstOrDefault(x => x.Keyword.Text == "get")?.ExpressionBody?.Expression
                   ?? (decl.AccessorList?.Accessors.FirstOrDefault(x => x.Keyword.Text == "get")?.Body?.Statements is [Microsoft.CodeAnalysis.CSharp.Syntax.ReturnStatementSyntax { Expression: { } returned }] ? returned : null);
        return expr == null ? null : Eval.Strip(model.GetOperation(expr));
    }

    static string AttrName(AttributeData a)
    {
        var name = a.AttributeClass!.Name;
        return name.EndsWith("Attribute", StringComparison.Ordinal) && name.Length > 9 ? name[..^9] : name;
    }

    /// <summary>A string argument of an attribute. When the attribute's library is not there the compiler has
    /// no values for it, so the literal is read from the source.</summary>
    static string? AttrArg(AttributeData a, int index = 0)
    {
        if (a.ConstructorArguments.Length > index)
            return a.ConstructorArguments[index] is { Kind: TypedConstantKind.Primitive, Value: string s } ? s : null;
        if (a.ConstructorArguments.Length > 0 || a.AttributeClass is not { TypeKind: TypeKind.Error }) return null;
        var literals = a.ApplicationSyntaxReference?.GetSyntax().DescendantTokens().Where(IsStringLiteral).ToList();
        return literals != null && literals.Count > index ? literals[index].ValueText : null;
    }

    /// <summary>A string written out in the source ("x"), as opposed to a name, whose token also holds a string.</summary>
    static bool IsStringLiteral(SyntaxToken t) => t.Value is string && t.Text.Length > 1 && t.Text[0] is '"' or '@' or '$' && t.Text.Contains('"');

    /// <summary>The method a route's lambda hands the request to, when handing it over is all the lambda does:
    /// `(id, repo) => HandleAsync(id, repo)` or `{ return await HandleAsync(...); }`. A lambda that does more
    /// (reads the user, queries a table, then answers) is the handler itself, and the calls in it are its steps.</summary>
    internal static IMethodSymbol? HandsTo(IOperation? answer)
    {
        if (answer is not IDelegateCreationOperation { Target: IAnonymousFunctionOperation fn }) return null;
        var ops = fn.Body.Operations.Where(o => o is not IReturnOperation { ReturnedValue: null, IsImplicit: true }).ToList();
        if (ops is not [var only]) return null;
        var value = only switch { IReturnOperation r => r.ReturnedValue, IExpressionStatementOperation e => e.Operation, _ => null };
        while (value is IAwaitOperation or IConversionOperation)
            value = value is IAwaitOperation a ? a.Operation : ((IConversionOperation)value).Operand;
        // A method with a body: a call through an interface (mediator.Send) is a dispatch, followed as such, not the handler.
        return value is IInvocationOperation { TargetMethod: { MethodKind: MethodKind.Ordinary, IsAbstract: false, ContainingType.TypeKind: not TypeKind.Interface } target } &&
               target.Locations.Any(l => l.IsInSource) ? target.OriginalDefinition : null;
    }

    static IEnumerable<string> Strings(TypedConstant c) =>
        c.Kind == TypedConstantKind.Array ? c.Values.SelectMany(Strings) : c.Value is string s ? [s] : [];

    static bool IsAzure(AttributeData a) =>
        (a.AttributeClass!.ContainingNamespace?.ToDisplayString() ?? "").StartsWith("Microsoft.Azure", StringComparison.Ordinal);

    (string? File, int? Line) At(AttributeData a, Entity fallback)
    {
        var span = a.ApplicationSyntaxReference?.GetSyntax().GetLocation().GetLineSpan();
        return RepoPath(span?.Path) is { } file ? (file, span!.Value.StartLinePosition.Line + 1) : (fallback.File, fallback.LineStart);
    }

    // Test projects call the service they test: true of the code, but not a connection between services.
    static readonly string[] TestPackages = ["Microsoft.NET.Test.Sdk", "xunit", "NUnit", "MSTest", "TUnit"];
    // The same packages as the build hands them over, also when Directory.Build.props adds them (Radarr).
    static readonly string[] TestAssemblies = ["xunit.core", "xunit.v3.core", "nunit.framework", "Microsoft.VisualStudio.TestPlatform.TestFramework", "MSTest.TestFramework", "TUnit.Core"];
    bool _inTests;

    readonly Dictionary<string, bool> _testProjects = new(StringComparer.Ordinal);

    void EnterProject(LoadedProject p)
    {
        var id = _projectIds[p.Path];
        if (!_testProjects.TryGetValue(id, out _inTests))
        {
            var sdk = facts.Entities[id].Attrs.GetValueOrDefault("sdk") as string ?? "";
            _inTests = sdk.StartsWith("MSTest.Sdk", StringComparison.OrdinalIgnoreCase) ||
                       facts.Edges.Values.Any(e => e.Rel == "references_package" && e.Src == id && facts.Entities[e.Dst].Name is { } package &&
                                                   TestPackages.Any(t => package.Equals(t, StringComparison.OrdinalIgnoreCase) ||
                                                                         package.StartsWith(t + ".", StringComparison.OrdinalIgnoreCase))) ||
                       Loader.RestoredPackages(p.Path).Any(package => TestPackages.Any(t => package.Equals(t, StringComparison.OrdinalIgnoreCase) ||
                                                                                       package.StartsWith(t + ".", StringComparison.OrdinalIgnoreCase))) ||
                       // Only from the build: a project read without it borrows the references of the process that reads it.
                       p.Mode == "msbuild" && p.Compilation.ReferencedAssemblyNames.Any(a => TestAssemblies.Contains(a.Name, StringComparer.OrdinalIgnoreCase));
            _testProjects[id] = _inTests;
            if (_inTests) facts.Entities[id].Attrs["tests"] = true;
        }
    }

    void Door(Edge edge, string via)
    {
        edge.Attrs["via"] = via;
        if (_inTests) edge.Attrs["test"] = true;
    }

    string RouteEntity(string key) => facts.Entity($"http:route:{key}", "http_route", key).Id;

    void Serve(string src, string verb, string template, string via, string? file, int? line, bool partial = false, bool inferred = false, string? mappedIn = null, string? body = null, string? handsTo = null, string? version = null, List<string>? checks = null, string? servedBy = null, Shape? answers = null, string? takes = null)
    {
        template = Redact.Value(template);
        // api/v{version:apiVersion}/orders with one version known: the address it is served at (v1 for 1.0).
        if (version != null && !version.Contains(',') && VersionToken().IsMatch(template))
            template = VersionToken().Replace(template, version.EndsWith(".0", StringComparison.Ordinal) ? version[..^2] : version);
        foreach (var key in Routes.ServeKeys(verb, template))
        {
            var edge = facts.Edge(src, "serves_http", RouteEntity(key), file, line, partial || inferred ? "inferred" : "parsed");
            edge.Attrs["text"] = $"{verb} /{template.TrimStart('~', '/')}";
            Door(edge, via);
            if (partial) edge.Attrs["partial"] = true;
            if (mappedIn != null) edge.Attrs["mapped_in"] = mappedIn;
            if (body != null) edge.Attrs["body_lines"] = body;
            if (handsTo != null && handsTo != src) edge.Attrs["handler"] = handsTo;
            if (version != null) edge.Attrs["api_version"] = version;
            if (checks != null) edge.Attrs["checks"] = checks;
            // An action inherited from a base controller: the controller that serves it here.
            if (servedBy != null) edge.Attrs["controller"] = servedBy;
            // The class the body of the request is read into, where the code says which parameter that is.
            if (takes != null) edge.Attrs["body_type"] = takes;
            answers?.Put(edge, "answers");
        }
    }

    void Call(string src, string verb, string raw, string via, string? file, int? line, Shape? sends = null)
    {
        raw = Redact.Value(raw);
        var (host, path) = Routes.CallPath(raw);
        if (path == null)
        {
            if (Routes.RootHost(raw) is { } root) facts.Gap(BodyDoors.RootCall, src, file, line, $"{via}, to {root}");
            else facts.Gap(BodyDoors.NoAddress, src, file, line);
            return;
        }
        var edge = facts.Edge(src, "calls_http", RouteEntity($"{verb} {path}"), file, line);
        edge.Attrs["text"] = $"{verb} {raw}";
        Door(edge, via);
        if (host != null) edge.Attrs["host"] = host;
        sends?.Put(edge, "sends");
    }

    static readonly HashSet<string> BodySources = new(StringComparer.Ordinal) { "FromBody", "FromBodyAttribute" };

    /// <summary>
    /// The class of the repository that the body of a request is read into, or null when the code does not say which
    /// parameter that is. It is the one parameter marked [FromBody]; or, when none is marked, the one parameter that has
    /// no attribute at all and whose type is a class of the repository that only holds data. A parameter with any other
    /// attribute ([FromServices], [AsParameters], [FromRoute], [FromHeader], [FromQuery], [FromForm]) is not the body; nor is
    /// a class with methods of its own or one built on a class from outside (a service, a DbContext). Two that could be:
    /// not told, and nothing is said.
    /// </summary>
    string? BodyType(ISymbol? handler)
    {
        if (handler is not IMethodSymbol m || !InRepo(m)) return null;
        var marked = m.Parameters.Where(p => p.GetAttributes().Any(a => BodySources.Contains(a.AttributeClass?.Name ?? ""))).ToList();
        if (marked.Count > 1) return null;
        IParameterSymbol? body = marked.Count == 1 ? marked[0] : null;
        if (body == null)
        {
            var open = m.Parameters.Where(p => p.GetAttributes().Length == 0 && OnlyData(p.Type)).ToList();
            if (open.Count != 1) return null;
            body = open[0];
        }
        return body.Type is INamedTypeSymbol { TypeKind: TypeKind.Class or TypeKind.Struct } t && InRepo(t) ? DeclareSymbol(t.OriginalDefinition) : null;
    }

    /// <summary>A class or struct of the repository with no methods written in it, built on nothing from outside the repository.</summary>
    bool OnlyData(ITypeSymbol type)
    {
        if (type is not INamedTypeSymbol { TypeKind: TypeKind.Class or TypeKind.Struct, IsAbstract: false, IsStatic: false } t || !InRepo(t)) return false;
        if (t.GetMembers().OfType<IMethodSymbol>().Any(x => x.MethodKind == MethodKind.Ordinary && !x.IsImplicitlyDeclared)) return false;
        if (!t.GetMembers().Any(x => x is IPropertySymbol { IsImplicitlyDeclared: false } or IFieldSymbol { IsImplicitlyDeclared: false })) return false;
        return t.BaseType is null or { SpecialType: SpecialType.System_Object or SpecialType.System_ValueType } || OnlyData(t.BaseType);
    }

    /// <summary>What a method of the repository answers a route with, when its code is there to read.</summary>
    Shape? Answers(ISymbol? handler) => handler is IMethodSymbol m && InRepo(m) ? ContractFields.Answers(m, () => Operation(m)) : null;

    Edge? Queue(string src, string rel, string? name, string via, string? file, int? line, bool inferred = false)
    {
        // A name that looks like a secret is a connection string handed over in its place: not a name to keep.
        if (string.IsNullOrWhiteSpace(name) || name.Contains("{}", StringComparison.Ordinal) || Redact.Value(name) != name)
        {
            facts.Gap(BodyDoors.NoQueueName, src, file, line);
            return null;
        }
        var edge = facts.Edge(src, rel, facts.Entity($"queue:{name.Trim()}", "queue", name.Trim()).Id, file, line, inferred ? "inferred" : "parsed");
        Door(edge, via);
        return edge;
    }

    void Wcf(string src, string rel, string contract, string? file, int? line, string via = "WCF")
    {
        Door(facts.Edge(src, rel, facts.Entity($"wcf:service:{contract}", "wcf_service", contract).Id, file, line), via);
    }

    Edge Grpc(string src, string rel, string service, string? file, int? line)
    {
        // "greet.Greeter" is the service; "greet.Greeter/SayHello" is one call of it.
        var target = service.Contains('/') ? facts.Entity($"grpc:method:{service}", "grpc_method", service) : facts.Entity($"grpc:service:{service}", "grpc_service", service);
        var edge = facts.Edge(src, rel, target.Id, file, line);
        Door(edge, "gRPC");
        return edge;
    }

    // ---------------------------------------------------------------- gRPC names

    [GeneratedRegex(@"^\s*package\s+([\w.]+)\s*;", RegexOptions.Multiline)]
    private static partial Regex ProtoPackage();
    [GeneratedRegex(@"^\s*service\s+(\w+)", RegexOptions.Multiline)]
    private static partial Regex ProtoService();
    [GeneratedRegex(@"\brpc\s+(\w+)\s*\(")]
    private static partial Regex ProtoCall();
    readonly HashSet<string> _protoCalls = new(StringComparer.Ordinal);

    /// <summary>Every call the .proto files declare, as "package.Service/Call".</summary>
    HashSet<string> ProtoCalls() { ProtoServices(); return _protoCalls; }
    [GeneratedRegex(@"\b(\w+)\.\1Base\b")]
    private static partial Regex GrpcBase();
    [GeneratedRegex(@"\b(\w+)\.\1Client\b")]
    private static partial Regex GrpcClient();

    /// <summary>Service name -> "package.Service", from the .proto files in the repository.</summary>
    Dictionary<string, string> ProtoServices()
    {
        if (_protoServices != null) return _protoServices;
        _protoServices = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var proto in Loader.FindFiles(_root, f => f.EndsWith(".proto", StringComparison.OrdinalIgnoreCase)).Order(StringComparer.Ordinal))
        {
            string text;
            try { text = File.ReadAllText(proto); } catch (IOException) { continue; }
            var services = ProtoService().Matches(text);
            if (services.Count == 0) continue;
            AddFile(proto);
            var package = ProtoPackage().Match(text) is { Success: true } m ? m.Groups[1].Value + "." : "";
            foreach (Match s in services)
            {
                _protoServices.TryAdd(s.Groups[1].Value, package + s.Groups[1].Value);
                // The calls of the service: what stands between its braces.
                var open = text.IndexOf('{', s.Index);
                if (open < 0) continue;
                var (depth, close) = (0, open);
                for (; close < text.Length; close++)
                {
                    if (text[close] == '{') depth++;
                    else if (text[close] == '}' && --depth == 0) break;
                }
                foreach (Match call in ProtoCall().Matches(text[open..Math.Min(close, text.Length)])) _protoCalls.Add($"{package}{s.Groups[1].Value}/{call.Groups[1].Value}");
            }
        }
        return _protoServices;
    }

    /// <summary>The name a gRPC service goes by on the wire ("greet.Greeter"), from the generated code when it
    /// is there, otherwise from the .proto file, otherwise the class name.</summary>
    string GrpcName(INamedTypeSymbol outer)
    {
        var field = outer.GetMembers("__ServiceName").OfType<IFieldSymbol>().FirstOrDefault();
        var literal = field?.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax().DescendantTokens().FirstOrDefault(IsStringLiteral).Value as string;
        return literal ?? ProtoServices().GetValueOrDefault(outer.Name) ?? outer.Name;
    }

    // ---------------------------------------------------------------- what the declarations say

    void ReadDoors(INamedTypeSymbol type)
    {
        if (type.TypeKind is not (TypeKind.Class or TypeKind.Interface)) return;
        var isClass = type.TypeKind == TypeKind.Class;
        if (isClass) { Consumers(type); GrpcService(type); ReadHandlers(type); }
        // An abstract or open generic class is not a controller: its actions are served by the classes that derive from it.
        var controller = isClass ? ControllerOf(type) : null;
        if (controller != null && (type.IsAbstract || type.TypeParameters.Length > 0)) controller = controller with { Style = "base" };
        foreach (var m in type.GetMembers().OfType<IMethodSymbol>())
        {
            if (m.IsImplicitlyDeclared || !InRepo(m)) continue;
            if (m.MethodKind == MethodKind.Constructor) GrpcClients(m);
            else if (m.MethodKind == MethodKind.Ordinary) MethodDoors(m, controller is { Style: "base" } ? null : controller);
        }
        // The public actions it inherits from base classes of the repository, under its own route.
        if (controller is { Style: "mvc" or "webapi" })
        {
            var overridden = new HashSet<IMethodSymbol>(SymbolEqualityComparer.Default);
            for (var t = type; t != null && InRepo(t); t = t.BaseType)
                foreach (var m in t.GetMembers().OfType<IMethodSymbol>())
                {
                    if (!SymbolEqualityComparer.Default.Equals(t, type) && m is { MethodKind: MethodKind.Ordinary, DeclaredAccessibility: Accessibility.Public, IsStatic: false, IsAbstract: false, IsImplicitlyDeclared: false } &&
                        !overridden.Contains(m.OriginalDefinition) && InRepo(m))
                        MethodDoors(m.OriginalDefinition, controller, Target(type));
                    for (var o = m.OverriddenMethod; o != null; o = o.OverriddenMethod) overridden.Add(o.OriginalDefinition);
                }
        }
    }

    /// <summary>A class that handles a message: `class X : IConsumer&lt;OrderPlaced&gt;`.</summary>
    void Consumers(INamedTypeSymbol type)
    {
        foreach (var iface in type.AllInterfaces)
        {
            if (iface.TypeArguments.Length != 1 || BodyDoors.HandlerBus(iface) is not { } bus) continue;
            if (iface.TypeArguments[0] is not INamedTypeSymbol { TypeKind: not TypeKind.Error } message) continue;
            var handler = iface.GetMembers().OfType<IMethodSymbol>().Select(type.FindImplementationForInterfaceMember)
                .FirstOrDefault(x => x != null && SymbolEqualityComparer.Default.Equals(x.ContainingType, type) && InRepo(x));
            if (handler == null || Target(message, allowSystem: true) is not { } dst) continue; // inherited: the base class says it
            var e = facts.Entities[DeclareSymbol(handler)];
            Door(facts.Edge(e.Id, "consumes", dst, e.File, e.LineStart, bus == BodyDoors.OwnBusLabel ? "inferred" : "parsed"), bus);
        }
    }

    /// <summary>A class that implements a gRPC service: `class GreeterService : Greeter.GreeterBase`.</summary>
    void GrpcService(INamedTypeSymbol type)
    {
        string? service = null;
        var b = type.BaseType;
        if (b is { TypeKind: not TypeKind.Error, ContainingType: { } outer } && b.Name == outer.Name + "Base" &&
            b.GetAttributes().Any(a => a.AttributeClass?.Name == "BindServiceMethodAttribute"))
            service = GrpcName(outer);
        else if (b is { TypeKind: TypeKind.Error })
        {
            // The generated base class is not there (the project was read without the build): go by the
            // name in the source, and only when a .proto file in the repository declares that service.
            var bases = string.Join(" ", type.DeclaringSyntaxReferences.Select(r => r.GetSyntax().ChildNodes()
                .FirstOrDefault(n => n.GetType().Name == "BaseListSyntax")?.ToString() ?? ""));
            if (GrpcBase().Match(bases) is { Success: true } m && ProtoServices().TryGetValue(m.Groups[1].Value, out var full)) service = full;
        }
        if (service == null) return;
        var e = facts.Entities[DeclareSymbol(type)];
        Grpc(e.Id, "serves_grpc", service, e.File, e.LineStart);
        // Each call of the service is answered by the method that overrides it.
        foreach (var m in type.GetMembers().OfType<IMethodSymbol>().Where(m => m.MethodKind == MethodKind.Ordinary && m.IsOverride && InRepo(m)))
            if (m.OverriddenMethod is { } declared ? SymbolEqualityComparer.Default.Equals(declared.ContainingType.OriginalDefinition, b!.OriginalDefinition) : ProtoCalls().Contains($"{service}/{m.Name}"))
            {
                var answer = facts.Entities[DeclareSymbol(m)];
                Grpc(answer.Id, "serves_grpc", $"{service}/{m.Name}", answer.File, answer.LineStart);
            }
    }

    /// <summary>A gRPC client handed to a constructor: the usual way one arrives through dependency injection.</summary>
    void GrpcClients(IMethodSymbol constructor)
    {
        foreach (var p in constructor.Parameters)
        {
            string? service = null;
            if (BodyDoors.GrpcClientOf(p.Type) is { } outer) service = GrpcName(outer);
            else if (p.Type.TypeKind == TypeKind.Error)
            {
                // The generated client is not there: go by the name in the source and a .proto file that declares it.
                var written = p.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax().ToString() ?? "";
                if (GrpcClient().Match(written) is { Success: true } m && ProtoServices().TryGetValue(m.Groups[1].Value, out var full)) service = full;
                // Written through an alias (`using BasketClient = Shop.Grpc.Basket.BasketClient`): the name the alias stands for.
                else if (p.Type.Name.EndsWith("Client", StringComparison.Ordinal) && p.Type.Name.Length > 6 && ProtoServices().TryGetValue(p.Type.Name[..^6], out var aliased)) service = aliased;
            }
            if (service == null) continue;
            var e = facts.Entities[DeclareSymbol(constructor)];
            Grpc(e.Id, "calls_grpc", service, e.File, e.LineStart);
        }
    }

    /// <summary>How a class takes part in routing: the kind of controller it is and the route prefixes on it
    /// or on the nearest base class that has any.</summary>
    ControllerInfo ControllerOf(INamedTypeSymbol type)
    {
        var style = "none";
        var views = false;
        var prefixes = new List<string>();
        for (var b = type; b != null; b = b.BaseType)
        {
            if (prefixes.Count == 0)
                prefixes.AddRange(b.GetAttributes().Where(a => a.AttributeClass != null && AttrName(a) is "Route" or "RoutePrefix")
                    .Select(a => AttrArg(a)).Where(t => t != null)!);
            // [V3ApiController], an attribute of the application's own that gives the route template
            if (prefixes.Count == 0)
                prefixes.AddRange(b.GetAttributes().Where(a => a.AttributeClass != null && AttrName(a) is not ("Route" or "RoutePrefix"))
                    .Select(OwnRouting).Where(x => x.Verb == null && x.Template != null).Select(x => x.Template!));
            if (style != "none" || InRepo(b)) continue;
            if (b.Name == "ApiController") style = "webapi";
            else if (b.Name == "Controller") { style = "mvc"; views = true; }
            else if (b.Name == "ControllerBase") style = "mvc";
        }
        if (style == "none" && type.GetAttributes().Any(a => a.AttributeClass != null && AttrName(a) is "ApiController" or "Controller")) style = "mvc";
        // A plain class named ...Controller with a route on it is a controller too (ASP.NET Core finds it by its name).
        if (style == "none" && prefixes.Count > 0 && type.Name.EndsWith("Controller", StringComparison.Ordinal) && !type.IsAbstract && type.DeclaredAccessibility == Accessibility.Public) style = "mvc";
        var name = type.Name.EndsWith("Controller", StringComparison.Ordinal) && type.Name.Length > 10 ? type.Name[..^10] : type.Name;
        // [Area("Admin")] on it or a base class: conventional routes with {area} lead to it, those without do not.
        string? area = null;
        for (var b = type; area == null && b != null; b = b.BaseType)
            area = b.GetAttributes().Where(a => a.AttributeClass != null && AttrName(a) == "Area").Select(a => AttrArg(a)).FirstOrDefault(x => x != null);
        return new ControllerInfo(name, style, views, prefixes, area);
    }

    [GeneratedRegex(@"\[(controller|action|area)\]", RegexOptions.IgnoreCase)]
    private static partial Regex RouteToken();

    [GeneratedRegex(@"\{[A-Za-z]+:apiVersion\}")]
    private static partial Regex VersionToken();

    void MethodDoors(IMethodSymbol m, ControllerInfo? controller, string? servedBy = null)
    {
        var attrs = m.GetAttributes().Where(a => a.AttributeClass != null).ToList();
        var parameterAttrs = m.Parameters.SelectMany(p => p.GetAttributes()).Where(a => a.AttributeClass != null).ToList();
        if (attrs.Count == 0 && parameterAttrs.Count == 0 && (controller == null || controller.Style == "none")) return;
        var e = facts.Entities[DeclareSymbol(m)];
        // Read only when the method serves a route.
        var answers = new Lazy<Shape?>(() => Answers(m));

        var http = new List<(string Verb, string? Template, AttributeData At)>();
        var routes = new List<(string Template, AttributeData At)>();
        foreach (var a in attrs)
        {
            var name = AttrName(a);
            var (file, line) = At(a, e);
            if (RefitAttributes.TryGetValue(name, out var refit) && a.AttributeClass!.ContainingNamespace?.ToDisplayString() == "Refit")
            {
                // The parameter marked [Body] is what is sent.
                if (AttrArg(a) is { } path) Call(e.Id, refit, path, "Refit", file, line, ContractFields.Of(m.Parameters.FirstOrDefault(p => p.GetAttributes().Any(b => b.AttributeClass?.Name is "BodyAttribute" or "Body"))?.Type));
            }
            else if (name == "CapSubscribe") Queue(e.Id, "consumes", AttrArg(a), "CAP", file, line);
            else if (HttpVerbAttributes.TryGetValue(name, out var verb)) http.Add((verb, AttrArg(a), a));
            else if (OwnRouting(a) is { Verb: { } ownVerb } own) http.Add((ownVerb, own.Template, a));
            else if (name == "AcceptVerbs")
            {
                var template = a.NamedArguments.FirstOrDefault(n => n.Key == "Route").Value.Value as string;
                foreach (var v in a.ConstructorArguments.SelectMany(Strings)) http.Add((v.ToUpperInvariant(), template, a));
            }
            else if (name == "Route" && AttrArg(a) is { } t) routes.Add((t, a));
        }

        // Azure Functions: the trigger is an attribute on a parameter, outputs can be on the method or its result.
        var function = attrs.FirstOrDefault(a => AttrName(a) is "Function" or "FunctionName");
        foreach (var a in parameterAttrs)
        {
            var name = AttrName(a);
            var (file, line) = At(a, e);
            if (name == "HttpTrigger" && function != null)
            {
                var route = a.NamedArguments.FirstOrDefault(n => n.Key == "Route").Value.Value as string;
                var template = "api/" + (route ?? AttrArg(function) ?? m.Name);
                foreach (var v in a.ConstructorArguments.SelectMany(Strings).DefaultIfEmpty("ANY"))
                    Serve(e.Id, v.ToUpperInvariant(), template, "Azure Functions", file, line, inferred: true, answers: answers.Value);
            }
            else if (Triggers.TryGetValue(name, out var index) && IsAzure(a)) Queue(e.Id, "consumes", AttrArg(a, index), "Azure Functions", file, line);
            else if (Outputs.TryGetValue(name, out index) && IsAzure(a)) Queue(e.Id, "publishes", AttrArg(a, index), "Azure Functions", file, line);
        }
        foreach (var a in attrs.Concat(m.GetReturnTypeAttributes().Where(a => a.AttributeClass != null)))
            if (Outputs.TryGetValue(AttrName(a), out var index) && IsAzure(a))
            {
                var (file, line) = At(a, e);
                Queue(e.Id, "publishes", AttrArg(a, index), "Azure Functions", file, line);
            }

        if (controller == null) return; // an interface: only client attributes apply

        var action = attrs.FirstOrDefault(a => AttrName(a) == "ActionName") is { } named && AttrArg(named) is { } actionName ? actionName
            : m.Name.EndsWith("Async", StringComparison.Ordinal) && m.Name.Length > 5 ? m.Name[..^5] : m.Name;
        string Fill(string template) => RouteToken().Replace(template, t => t.Groups[1].Value.ToLowerInvariant() switch
        {
            "controller" => controller.Name, "action" => action, _ => "{area}",
        });
        static string Combine(string prefix, string? template)
        {
            if (string.IsNullOrEmpty(template)) return prefix;
            if (template.StartsWith('/') || template.StartsWith("~/", StringComparison.Ordinal)) return template.TrimStart('~');
            return prefix.Length > 0 ? prefix.TrimEnd('/') + "/" + template : template;
        }
        // An override of the framework's own (OnActionExecuting, Dispose) is not an action: those are [NonAction] there.
        var root = m;
        while (root.OverriddenMethod is { } up) root = up;
        var isAction = controller.Style != "none" && m.DeclaredAccessibility == Accessibility.Public && !m.IsStatic && !m.IsGenericMethod &&
                       !attrs.Any(a => AttrName(a) == "NonAction") && InRepo(root);

        void Convention(string? verb, AttributeData? at)
        {
            if (!isAction || m.IsOverride) return;
            var (file, line) = at != null ? At(at, e) : (e.File, e.LineStart);
            // The application's own route table, when it wrote one.
            var table = _routeTable.Where(t => t.WebApi == (controller.Style == "webapi")).ToList();
            if (table.Count > 0 && (controller.Style == "webapi" || controller.Views))
            {
                var v = verb ?? (controller.Style == "webapi" ? RefitAttributes.FirstOrDefault(p => m.Name.StartsWith(p.Key, StringComparison.OrdinalIgnoreCase)).Value ?? "POST" : "ANY");
                foreach (var address in table.SelectMany(t => RouteTables.For(t, controller.Name, action, controller.Area).Select(path => (Path: path, Route: $" ({(t.Name != null ? $"route \"{t.Name}\": " : "")}{t.Text})"))).DistinctBy(x => x.Path))
                    Serve(e.Id, v, address.Path, $"{(controller.Style == "webapi" ? "Web API" : "MVC")} controller, address from the route table{address.Route}", file, line, inferred: true, answers: answers.Value, takes: BodyType(m));
                return;
            }
            if (controller.Style == "webapi")
            {
                // ASP.NET Web API: /api/{controller}/{id}, the verb taken from the start of the method name.
                var v = verb ?? RefitAttributes.FirstOrDefault(p => m.Name.StartsWith(p.Key, StringComparison.OrdinalIgnoreCase)).Value ?? "POST";
                var hasId = m.Parameters.Any(p => p.Name.Equals("id", StringComparison.OrdinalIgnoreCase));
                Serve(e.Id, v, $"api/{controller.Name}{(hasId ? "/{id}" : "")}", "Web API controller, route by convention", file, line, inferred: true, answers: answers.Value, takes: BodyType(m));
            }
            else if (controller.Views)
            {
                // ASP.NET MVC: /{controller}/{action}/{id?}.
                Serve(e.Id, verb ?? "ANY", $"{controller.Name}/{action}/{{id?}}", "MVC controller, route by convention", file, line, inferred: true, answers: answers.Value);
                if (action == "Index") Serve(e.Id, verb ?? "ANY", controller.Name, "MVC controller, route by convention", file, line, inferred: true, answers: answers.Value);
            }
        }

        if (http.Count == 0 && routes.Count == 0)
        {
            if (!isAction) return;
            if (controller.Prefixes.Count == 0) { Convention(null, null); return; }
            foreach (var prefix in controller.Prefixes) Serve(e.Id, "ANY", Fill(prefix), "controller", e.File, e.LineStart, answers: answers.Value);
            return;
        }
        // The API versions of the action: its own MapToApiVersion, else its controller's ApiVersion attributes.
        static string? Version(AttributeData a) => a.ConstructorArguments.FirstOrDefault() is { Kind: TypedConstantKind.Primitive, Value: { } v }
            ? v is string s ? s : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture) is { } n && !n.Contains('.') ? n + ".0" : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture)
            : AttrArg(a) ?? a.ApplicationSyntaxReference?.GetSyntax().DescendantTokens().FirstOrDefault(t => t.Value is double or int or float or decimal).Value?.ToString();
        var versions = attrs.Where(a => AttrName(a) == "MapToApiVersion").Select(Version).OfType<string>().ToList();
        for (var t = m.ContainingType; versions.Count == 0 && t != null; t = t.BaseType)
            versions = t.GetAttributes().Where(a => a.AttributeClass != null && AttrName(a) == "ApiVersion").Select(Version).OfType<string>().ToList();
        var version = versions.Count > 0 ? string.Join(", ", versions.Distinct()) : null;
        var entries = new List<(string Verb, string? Template, AttributeData At)>();
        foreach (var h in http)
        {
            if (h.Template != null || routes.Count == 0) entries.Add(h);
            else entries.AddRange(routes.Select(r => (h.Verb, (string?)r.Template, h.At)));
        }
        if (http.Count == 0) entries.AddRange(routes.Select(r => ("ANY", (string?)r.Template, r.At)));
        foreach (var entry in entries)
        {
            if (entry.Template == null && controller.Prefixes.Count == 0) { Convention(entry.Verb, entry.At); continue; }
            var (file, line) = At(entry.At, e);
            foreach (var prefix in controller.Prefixes.DefaultIfEmpty(""))
            {
                // A convention's prefix goes in front of every attribute route that does not start at the root.
                var path = Combine(prefix, entry.Template);
                var absolute = entry.Template is { } w && (w.StartsWith('/') || w.StartsWith("~/", StringComparison.Ordinal)) || prefix.StartsWith('/') || prefix.StartsWith("~/", StringComparison.Ordinal);
                if (_routePrefix != null && controller.Style != "none" && !absolute) path = Combine(_routePrefix, path);
                Serve(e.Id, entry.Verb, Fill(path), controller.Style == "none" ? "endpoint" : "controller", file, line, version: version, servedBy: servedBy, answers: answers.Value, takes: BodyType(m));
            }
        }
    }
}
