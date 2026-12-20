using Microsoft.CodeAnalysis;

namespace Ctx;

/// <summary>
/// Requests that stay inside one process: `mediator.Send(new CreateOrder(...))` runs the class that
/// implements IRequestHandler&lt;CreateOrder&gt;, but no line of code calls that class. The link is worked out here:
/// the method that sends --calls--> the Handle method of the class that handles the type it sent.
/// MediatR is known by its namespace; a team's own mediator by the names such things are given.
/// </summary>
static class Dispatch
{
    public const string Own = "a mediator (recognised by its name)";

    // An event aggregator (Radarr's PublishEvent to IHandle<T>, Caliburn.Micro's) also stays inside the process.
    // A command queue (Radarr's IManageCommandQueue.Push<T> to IExecute<T>) runs the command later, on its own.
    static readonly string[] Senders = ["Mediator", "Dispatcher", "CommandBus", "QueryBus", "CommandSender", "CommandProcessor", "QueryProcessor", "EventAggregator", "CommandQueue", "CommandQueueManager"];
    static readonly HashSet<string> Verbs = new(StringComparer.Ordinal)
        { "Send", "SendAsync", "Publish", "PublishAsync", "Dispatch", "DispatchAsync", "Execute", "ExecuteAsync", "Query", "QueryAsync", "Process", "ProcessAsync", "CreateStream",
          "PublishEvent", "PublishEventAsync", "Push" };

    // MediatR, and Mediator (the source-generated one) that has the same shape.
    internal static bool InMediatR(ISymbol s) => (s.ContainingNamespace?.ToDisplayString() ?? "") is var ns && (ns is "MediatR" or "Mediator" || ns.StartsWith("MediatR.", StringComparison.Ordinal));
    static readonly HashSet<string> HandlerNames = new(StringComparer.Ordinal)
        { "IRequestHandler", "INotificationHandler", "IStreamRequestHandler", "ICommandHandler", "IQueryHandler", "IStreamCommandHandler", "IStreamQueryHandler", "IHandle", "IHandleAsync", "IExecute" };

    /// <summary>The mediator a call hands a request to, or null when the call is something else.</summary>
    public static string? Sender(INamedTypeSymbol container, string method)
    {
        if (!Verbs.Contains(method)) return null;
        if (InMediatR(container)) return "MediatR";
        return Senders.Any(s => container.Name.EndsWith(s, StringComparison.Ordinal)) ? Own : null;
    }

    /// <summary>The mediator an interface belongs to when a class that implements it handles a request:
    /// IRequestHandler&lt;T, R&gt;, INotificationHandler&lt;T&gt;, a team's own ICommandHandler&lt;T&gt;.</summary>
    public static string? Handler(INamedTypeSymbol iface)
    {
        if (iface.TypeArguments.Length == 0 || !iface.Name.EndsWith("Handler", StringComparison.Ordinal) && iface.Name is not ("IHandle" or "IHandleAsync" or "IExecute")) return null;
        if (InMediatR(iface)) return HandlerNames.Contains(iface.Name) ? "MediatR" : null;
        // Handlers of messages from a bus are ways into the service and are recorded as such (consumes).
        if (BodyDoors.HandlerBus(iface) != null || BodyDoors.Bus(iface.ContainingNamespace) != null) return null;
        if (iface.Locations.Any(l => l.IsInSource)) return Own;
        // A mediator package the reader does not know, or one not on this machine: the usual names, for a request written here.
        return HandlerNames.Contains(iface.Name) && iface.TypeArguments[0].Locations.Any(l => l.IsInSource) ? Own : null;
    }
}

public sealed partial class CoreReader
{
    readonly List<(string Key, INamedTypeSymbol Class, IMethodSymbol Handle, ITypeSymbol Request, string Lib, bool Test)> _handlers = [];

    /// <summary>A type written out in full, so the same type seen from two projects compares equal. A type
    /// parameter is "?T" unless the map says what it stands for.</summary>
    static string TypeKey(ITypeSymbol t, IReadOnlyDictionary<string, string>? map = null) => t switch
    {
        ITypeParameterSymbol p => map != null && map.TryGetValue(p.Name, out var known) ? known : "?" + p.Name,
        IArrayTypeSymbol a => TypeKey(a.ElementType, map) + "[]",
        INamedTypeSymbol { IsGenericType: true } n => IdOf(n) + "<" + string.Join(",", n.TypeArguments.Select(x => TypeKey(x, map))) + ">",
        _ => IdOf(t),
    };

    /// <summary>MediatR's pipeline behaviours: classes that run around every request sent (logging, validation,
    /// a transaction that publishes when it commits). No line calls them; the mediator does.</summary>
    readonly List<(INamedTypeSymbol Class, IMethodSymbol Handle, bool Test)> _behaviours = [];

    void ReadHandlers(INamedTypeSymbol type)
    {
        if (!type.IsAbstract && type.AllInterfaces.Any(i => i.Name == "IPipelineBehavior" && i.TypeArguments.Length == 2 && (Dispatch.InMediatR(i) || i.TypeKind == TypeKind.Error || i.Locations.Any(l => l.IsInSource))) &&
            type.GetMembers("Handle").OfType<IMethodSymbol>().FirstOrDefault(m => m.MethodKind == MethodKind.Ordinary) is { } around && InRepo(around))
            _behaviours.Add((type, around, _inTests));
        // An open generic handler handles whatever it is closed with: nothing to say until then.
        if (type.IsAbstract || type.IsGenericType) return;
        foreach (var iface in type.AllInterfaces)
        {
            if (Dispatch.Handler(iface) is not { } lib) continue;
            var request = iface.TypeArguments[0];
            var key = TypeKey(request);
            if (key.Contains('?')) continue;
            var handle = iface.GetMembers().OfType<IMethodSymbol>().Select(type.FindImplementationForInterfaceMember).OfType<IMethodSymbol>().FirstOrDefault();
            if (handle == null)
                // The interface did not resolve (a package that is not on this machine): the method that takes the request.
                for (var b = type; b != null && handle == null; b = b.BaseType)
                    handle = b.GetMembers().OfType<IMethodSymbol>().FirstOrDefault(m => m.MethodKind == MethodKind.Ordinary && m.Parameters.Length > 0 && TypeKey(m.Parameters[0].Type) == key);
            if (handle != null && InRepo(handle)) _handlers.Add((key, type, handle, request, lib, _inTests));
        }
    }

    static IEnumerable<ITypeSymbol> Bases(ITypeSymbol t)
    {
        for (var b = t.BaseType; b != null; b = b.BaseType) yield return b;
    }

    void Dispatches(List<(Note N, bool Test)> notes)
    {
        if (_handlers.Count == 0 && _behaviours.Count == 0) return;
        var byKey = _handlers.OrderBy(h => IdOf(h.Class), StringComparer.Ordinal).ToLookup(h => h.Key, StringComparer.Ordinal);
        var sends = notes.Where(x => x.N.Kind == "dispatch" && x.N.A is ITypeSymbol).ToList();
        // Sends written in a generic class, of a type only known when the class is closed.
        var open = sends.Where(x => TypeKey((ITypeSymbol)x.N.A!).Contains('?')).ToLookup(x => IdOf(x.N.Owner), StringComparer.Ordinal);
        var reached = new HashSet<string>(StringComparer.Ordinal);

        // `handedIn`: the methods the request went through on the way, each with the line it sends on from ("id\tline", outer first).
        void Link(string src, string file, int line, string key, string through, int depth, bool test, List<string>? handedIn = null, bool published = false, bool queued = false)
        {
            foreach (var h in byKey[key])
            {
                // A test hands its request to a stand-in for the mediator, and a handler written for a test
                // does not answer the application: the two sides have to be on the same side.
                if (h.Test != test) continue;
                if (Target(h.Handle) is not { } dst) continue;
                reached.Add(IdOf(h.Class) + "\n" + key);
                var edge = facts.Edge(src, "calls", dst, file, line, "inferred").Rule("mediator.handler");
                edge.Attrs["via"] = $"{h.Lib}: {h.Class.Name} handles {h.Request.ToDisplayString(Short)}{through}";
                if (handedIn is { Count: > 0 }) edge.Attrs["handed_on_in"] = string.Join("\n", handedIn);
                // An event every handler of it hears, not a request one handler answers.
                if (published) edge.Attrs["event"] = h.Request.ToDisplayString(Short);
                // Queued: the handler runs later, on its own, not inside this call.
                if (queued) edge.Attrs["queued"] = h.Request.ToDisplayString(Short);
                if (depth >= 4 || h.Handle.ContainingType is not { IsGenericType: true } closed) continue;
                // Handle is inherited from a generic class, which sends on something of a type it was closed with.
                var map = closed.OriginalDefinition.TypeParameters.Zip(closed.TypeArguments).ToDictionary(x => x.First.Name, x => TypeKey(x.Second), StringComparer.Ordinal);
                foreach (var (inner, _) in open[IdOf(h.Handle)])
                    if (TypeKey((ITypeSymbol)inner.A!, map) is var next && !next.Contains('?'))
                        Link(src, file, line, next, $", handed on by {closed.Name}.{h.Handle.Name}", depth + 1, test,
                             Site(inner.Owner, inner.Location) is var (_, innerLine, innerSrc) ? [.. handedIn ?? [], $"{innerSrc}\t{innerLine}"] : handedIn, published, queued);
            }
        }

        var projectOf = Graph.Projects(facts);
        var refs = facts.Edges.Values.Where(e => e.Rel == "references_project").ToLookup(e => e.Src, e => e.Dst, StringComparer.Ordinal);
        foreach (var (n, test) in sends)
        {
            var key = TypeKey((ITypeSymbol)n.A!);
            if (key.Contains('?') || Site(n.Owner, n.Location) is not var (file, line, src)) continue;
            Link(src, file, line, key, "", 0, test, published: n.Extra?.StartsWith("Publish", StringComparison.Ordinal) == true, queued: n.Extra == "Push");
            if (!n.Flag || n.Text != "MediatR") continue;
            // The behaviours of the sender's application wrap the request: those of its project and of the projects it references,
            // when the request is of the kind a behaviour is for (where TRequest : ICommand).
            var mine = projectOf.GetValueOrDefault(src);
            foreach (var b in _behaviours.Where(b => b.Test == test).OrderBy(b => b.Class.Name, StringComparer.Ordinal))
            {
                if (Target(b.Handle) is not { } around || projectOf.GetValueOrDefault(around) is not { } theirs || (theirs != mine && (mine == null || !refs[mine].Contains(theirs)))) continue;
                var request = (ITypeSymbol)n.A!;
                var limits = b.Class.TypeParameters.FirstOrDefault()?.ConstraintTypes.Where(c => c.Locations.Any(l => l.IsInSource)).ToList() ?? [];
                // By name: the request was read from the code of a method and the behaviour from the declarations,
                // two compilations whose symbols never compare equal.
                static string Full(ITypeSymbol t) => t.OriginalDefinition.ToDisplayString(SymbolDisplayFormat.FullyQualifiedFormat);
                var kinds = request.AllInterfaces.Concat(Bases(request)).Append(request).Select(Full).ToHashSet(StringComparer.Ordinal);
                if (limits.Any(c => !kinds.Contains(Full(c)))) continue;
                facts.Edge(src, "calls", around, file, line, "inferred").Rule("mediator.pipeline-behaviour").Attrs["via"] =
                    $"MediatR: the pipeline behaviour {b.Class.Name} runs around every request sent, {request.ToDisplayString(Short)} here";
            }
        }

        // A notification is often published as its base type (a loop over the events an entity has collected).
        // Then the place it is created stands for the place it is sent, as for messages kept in an outbox.
        var projects = Graph.Projects(facts);
        var created = facts.Edges.Values.Where(e => e.Rel == "creates").ToLookup(e => e.Dst, StringComparer.Ordinal);
        foreach (var h in _handlers.OrderBy(h => IdOf(h.Class), StringComparer.Ordinal))
        {
            if (reached.Contains(IdOf(h.Class) + "\n" + h.Key) || h.Request is not INamedTypeSymbol { IsGenericType: false } || !InRepo(h.Request)) continue;
            if (Target(h.Request) is not { } request || Target(h.Handle) is not { } dst) continue;
            foreach (var e in created[request].OrderBy(e => e.Id, StringComparer.Ordinal).ToList())
            {
                var test = projects.TryGetValue(e.Src, out var project) && _testProjects.GetValueOrDefault(project);
                if (test != h.Test) continue;
                var made = facts.Edge(e.Src, "calls", dst, e.File, e.Line, "inferred").Rule("mediator.request-created-not-followed");
                made.Attrs["via"] = $"{h.Lib}: {h.Class.Name} handles {h.Request.ToDisplayString(Short)}, which is created here; where it is sent was not followed";
                if (h.Class.AllInterfaces.Any(x => x.TypeArguments.Length == 1 && x.TypeArguments[0].Name == h.Request.Name
                        && (x.Name is "INotificationHandler" or "IHandle" or "IHandleAsync" || x.Name.Contains("Event", StringComparison.Ordinal))))
                    made.Attrs["event"] = h.Request.ToDisplayString(Short);
            }
        }
    }
}
