using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.Sqlite;

namespace Ctx;

// brief: a route or a method in a few plain sentences, put together from the facts in the index (no model, nothing
// leaves the machine), then the list of the things they come from, each with its place. The same as the JavaScript
// version's (js/src/brief.ts), with what .NET adds: [Authorize] and route guards, stored procedures, messages.
public static partial class Query
{
    sealed record Item(string Label, string Name, string? File, long? Line);
    // What a step does that the main line of the work follows: a change, a message, a call to another service.
    static readonly HashSet<string> Moves = new(StringComparer.Ordinal)
        { "writes the table", "changes the table", "calls the stored procedure", "publishes", "calls over HTTP", "calls the gRPC service", "calls the WCF service" };

    // Called from this many places or more: shared code, named but not followed for checks and settings.
    const int BriefShared = 15;
    // Work this many calls of work from the handler, or more, is said apart as further in.
    const int FarIn = 5;
    // A method called from more places than this outside a route is shared, not another way to the same change.
    const int AlsoMost = 5;
    // What a method does of its own, beside calling: the rest of the store's edges from code.
    static readonly string[] WorkRels = ["writes_table", "reads_table", "reads_config", "reads_cache", "writes_cache", "calls_http", "calls_procedure", "sets", "publishes"];
    // A long list of tables in "Where it happens" ends with how many more there are; other lists are shown whole.
    const int BriefMax = 12;

    // Names that say a method checks something: CanDelete, CheckAccess, HasPermission, Authorize, EnsureOwner.
    // SetPermissions, GrantPermission and GetPermissions change or fetch permissions: they check nothing.
    [GeneratedRegex(@"^(can|check|verify|authori[sz]e|authenticate|ensure|require|assert|guard|validate)([A-Z_]|$)|^has\w*(Permission|Access|Role)|^(?!(set|add|grant|give|update|delete|remove|get|list|load|save|create|copy|revoke|assign|apply|fetch|find|insert|clear|reset|change|edit|sync|map|to|build|seed|import|export|record|log|track|audit|emit|notify|report|cache|invalidate|send|publish)([A-Z_]|$)).*(Permission|Authori[sz])")]
    private static partial Regex BriefCheckName();
    // A type the host runs by itself: a Quartz IJob, an IScheduleTask, an IBackgroundTask, a Coravel IInvocable.
    [GeneratedRegex(@"^I?(\w*Job|\w*Sched\w*Task|\w*BackgroundTask|Invocable)$")]
    private static partial Regex JobType();
    [GeneratedRegex(@"^(Execute|Do|Perform|Run|Invoke|Process)")]
    private static partial Regex JobMethod();

    /// <summary>The job or hosted service a method is the work of, said as "the job DeleteSendsJob (IJob)":
    /// the method the host calls on a type that implements a job interface, or on a BackgroundService.</summary>
    static string? BackgroundOf(Net net, string id)
    {
        if (!net.Nodes.TryGetValue(id, out var n) || n.Kind != "method") return null;
        var type = net.To(id, "has_member").Select(l => l.Src).FirstOrDefault();
        if (type == null || !net.Nodes.TryGetValue(type, out var holder) || holder.Kind is "interface") return null;
        var method = Short(n.Name);
        string? job = null;
        var hosted = false;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var level = new List<string> { type };
        for (var d = 0; d < 6 && level.Count > 0; d++)
        {
            var next = new List<string>();
            foreach (var t in level)
                foreach (var l in net.From(t, "inherits", "implements"))
                {
                    if (!seen.Add(l.Dst)) continue;
                    var name = l.Dst.Split('{', '`', '<')[0];
                    name = name[(Math.Max(name.LastIndexOf('.'), name.LastIndexOf('/')) + 1)..];
                    if (JobType().IsMatch(name)) job = name;
                    if (name is "BackgroundService" or "IHostedService") hosted = true;
                    next.Add(l.Dst);
                }
            level = next;
        }
        var typeName = Short(NoArgs(holder.Name));
        if (job != null && JobMethod().IsMatch(method)) return $"the job {typeName} ({job})";
        return hosted && method is "ExecuteAsync" or "StartAsync" ? $"the hosted service {typeName}" : null;
    }

    [GeneratedRegex("Access|Permission|Authori[sz]|Role|Owner|Admin|Polic|Scope|Allowed|Member|Entitle|Licen[cs]e|Tenant")]
    private static partial Regex AccessWord();
    // Attributes and route calls whose name says they check the request.
    [GeneratedRegex(@"auth|login|session|token|jwt|permission|role|guard|polic|limit|throttle|valid|csrf|antiforgery|signed|verif|protect|require|admin|access|scope|check|ensure|apikey|filter", RegexOptions.IgnoreCase)]
    private static partial Regex BriefGuardName();

    /// <summary>A condition on the request's method that leaves this one out: Request.Method is "POST" or "PUT", for a DELETE.</summary>
    static bool ForOtherMethods(string? when, string? verb)
    {
        if (when == null || verb == null || when.Contains("not (", StringComparison.Ordinal)) return false;
        var m = Regex.Match(when, "\\bRequest\\.Method\\b[^&|]*?((?:\"[A-Z]+\"(?:\\s*(?:or|\\|\\||,|==)\\s*(?:Request\\.Method\\s*==\\s*)?)?)+)");
        if (!m.Success) return false;
        var named = Regex.Matches(m.Groups[1].Value, "\"([A-Z]+)\"").Select(x => x.Groups[1].Value).ToList();
        return named.Count > 0 && !named.Contains(verb, StringComparer.OrdinalIgnoreCase);
    }

    static bool Annotated(SqliteConnection db, string id, string attributeSuffix)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT 1 FROM edges WHERE rel = 'annotated_with' AND src = $id AND dst LIKE $d LIMIT 1";
        cmd.Parameters.AddWithValue("$id", id);
        cmd.Parameters.AddWithValue("$d", "%" + attributeSuffix);
        return cmd.ExecuteScalar() != null;
    }

    internal static bool IsCheckName(string name) { var s = Short(name); return s.Length > 0 && BriefCheckName().IsMatch(char.ToLowerInvariant(s[0]) + s[1..]); }

    static int Brief(SqliteConnection db, Row target, string folder, bool json, TextWriter output, TextWriter error)
    {
        var net = Net.Load(db);
        var walker = new Walker(net);
        var items = new List<Item>();
        var text = new List<string>();
        void UpTo<T>(IEnumerable<T> xs, string label, Func<T, Item> item)
        {
            var all = xs.ToList();
            var max = label is "table" or "cascade" or "handled" ? BriefMax : int.MaxValue;
            items.AddRange(all.Take(max).Select(item));
            if (all.Count > max) items.Add(new Item(label, $"+ {all.Count - max} more", null, null));
        }
        string Show(string id)
        {
            var serve = net.From(id, "serves_http").FirstOrDefault();
            return serve != null ? serve.Attr("text") ?? net.Name(serve.Dst) : net.Name(id);
        }
        string Where(string id) => net.Project(id) is var p && p != "(no project)" ? $"{Show(id)} in {p}" : Show(id);
        int CallerCount(string id) => net.Callers(id).Select(c => c.Call.Src).Distinct().Count();

        // A table, and an entity class stored in one table, are told about as the table.
        if (target.Kind is "db_table" or "db_view") return TableBrief(db, folder, net, target, json, output);
        if (target.Kind is "class" or "record" && net.From(target.Id, "maps_to").Select(l => l.Dst).Distinct().ToList() is [var stored] && net.Nodes.TryGetValue(stored, out var storedRow))
            return TableBrief(db, folder, net, storedRow, json, output);
        // A class that does one thing (a use case, a command handler): what its Execute or Handle, or its only method, does.
        if (target.Kind is "class" or "record")
        {
            var methods = net.From(target.Id, "has_member").Select(l => net.Nodes.GetValueOrDefault(l.Dst)).OfType<Row>().Where(m => m.Kind == "method").ToList();
            var main = methods.Where(m => MainMethod().IsMatch(Short(Bare(m.Name)))).ToList();
            if (main.Count == 1 || methods.Count == 1) target = main.Count == 1 ? main[0] : methods[0];
        }
        var runs = target.Kind is "method" or "constructor" or "property";
        var route = target.Kind == "http_route" ? target : null;
        if (route == null && runs)
        {
            var serves = net.From(target.Id, "serves_http").Concat(net.Handles[target.Id]).Where(l => l.Attr("test") == null).Select(l => l.Dst).Distinct().ToList();
            if (serves.Count == 1 && net.Nodes.TryGetValue(serves[0], out var r)) route = r;
        }
        if (route == null && !runs)
        {
            error.WriteLine($"contexus: brief tells about a route or a method; {target.Name} is a {target.Kind.Replace('_', ' ')} (try: contexus show {target.Name})");
            return 1;
        }

        string title;
        var starts = new List<string>();
        var stages = new List<Stage>();
        var changeWord = true;
        var skip = new HashSet<string>(StringComparer.Ordinal);
        var serving = new List<Link>();
        if (route != null)
        {
            title = route.Name;
            changeWord = !route.Name.StartsWith("GET ", StringComparison.Ordinal) && !route.Name.StartsWith("HEAD ", StringComparison.Ordinal);
            var every = net.To(route.Id, "serves_http").Where(l => l.Attr("test") == null && !net.InTests(l.Src) && (_project == null || net.Nodes.TryGetValue(l.Src, out var by) && InProject(by))).ToList();
            var own = route != target ? every.Where(l => l.Src == target.Id || Net.Handler(l) == target.Id).ToList() : [];
            serving = (own.Count > 0 ? own : every).DistinctBy(l => (l.Src, Net.Handler(l))).ToList();
            // The address as the code writes it keeps the word breaks the stored key lowercases away: BillingAddress.
            title = TitleOf(serving.Select(l => l.Attr("text")).FirstOrDefault(t => SameRoute(t, route.Name)) ?? route.Name);
            // Who sends it: code in this repository that calls the address, in any of its projects.
            var senders = net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "calls_http"))
                .Where(l => l.Attr("test") == null && !net.InTests(l.Src) && (l.Dst == route.Id || every.Any(s => Routes.Match(net.Nodes[l.Dst].Name, route.Name, s.Attr("partial") == "True") >= 0)))
                .DistinctBy(l => l.Src).OrderBy(l => Aside().IsMatch(l.File ?? "") ? 1 : 0).ThenBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
            if (senders.Count == 1) text.Add($"{Where(senders[0].Src)} sends this request.");
            else if (senders.Count > 1) text.Add($"{senders.Count} places send this request{(senders.Count == 2 ? ":" : ", among them")} {List(senders.Take(2).Select(l => Where(l.Src)))}.");
            UpTo(senders, "from", l => new Item("from", Where(l.Src), l.File, l.Line));
            // An API client's method is used by the screens people see: the client method, then the code that calls it.
            if (senders.Count is > 0 and <= 3)
            {
                List<Link> CallersOf(string id) => net.To(id, "calls").Where(l => l.Attr("test") == null && !net.InTests(l.Src) && l.Src != id).DistinctBy(l => l.Src).ToList();
                var first = senders.SelectMany(l => CallersOf(l.Src)).DistinctBy(l => l.Src).ToList();
                var second = first.Count is > 0 and <= 4 ? first.SelectMany(f => CallersOf(f.Src)).Where(l => first.All(f => f.Src != l.Src)).DistinctBy(l => l.Src).ToList() : [];
                if (first.Count is > 0 and <= 4)
                {
                    var names = first.Select(l => Where(l.Src)).Distinct().ToList();
                    text.Add($"{List(names)} {(names.Count == 1 ? "calls" : "call")} it{(second.Count is > 0 and <= 4 ? $", from {List(second.Select(l => Where(l.Src)).Distinct())}" : "")}.");
                    UpTo(first.Concat(second.Count <= 4 ? second : []).ToList(), "from", l => new Item("from", Where(l.Src), l.File, l.Line));
                }
            }
            if (serving.Count == 0)
            {
                text.Add("Nothing in this repository answers it: the service that does is elsewhere (contexus link finds it).");
                return PrintBrief(db, folder, target, title, text, items, json, output);
            }
            // Forms and links in the views that point at the handler: `<form asp-page="Checkout" method="post">`, `asp-action`.
            var posting = !route.Name.StartsWith("GET ", StringComparison.Ordinal);
            var forms = serving.Select(l => l.Src).Distinct().SelectMany(h => net.To(h, "links_to"))
                .Where(l => (l.Attr("via") ?? "").StartsWith(posting ? "posts to" : "links to", StringComparison.Ordinal) && !net.InTests(l.Src))
                .DistinctBy(l => l.Src).OrderBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
            if (forms.Count > 0)
                text.Add(forms.Count == 1 ? $"The {(posting ? "form" : "link")} in {Where(forms[0].Src)} sends it." : $"{(posting ? "Forms" : "Links")} in {Some(forms.Select(l => Where(l.Src)), 3)} send it.");
            UpTo(forms, "from", l => new Item("from", $"{Where(l.Src)} ({(posting ? "form" : "link")})", l.File, l.Line));
            if (senders.Count == 0 && forms.Count == 0) text.Add("The reader found no code in this repository that sends it.");
            foreach (var s in serving)
            {
                var handler = Net.Handler(s);
                items.Add(new Item("route", s.Attr("text") ?? route.Name, s.File, s.Line));
                if (handler != s.Src) items.Add(new Item("handler", net.Name(handler), net.Nodes.GetValueOrDefault(handler)?.File, net.Nodes.GetValueOrDefault(handler)?.Line));
                starts.Add(s.Src);
                stages.Add(walker.Walk(route.Name, [(s.Src, Lines(s.Attr("body_lines")))], 0, handler));
            }
            Guarded(db, net, serving, changeWord, text, items);
        }
        else
        {
            // ReturnBookHandler.Handle: the method with its type, as the JavaScript version says it.
            var parts = Bare(target.Name).Split('.');
            title = $"{string.Join('.', parts.TakeLast(target.Kind is "method" or "constructor" or "property" ? 2 : 1))} ({target.Kind})";
            starts.Add(target.Id);
            stages.Add(walker.Walk(target.Name, [(target.Id, null)], 0, target.Id));
            // The ways in that lead here: routes and messages, found by walking up the callers.
            var doors = new List<string>();
            var doorLinks = new List<Link>();
            var seen = new HashSet<string>(StringComparer.Ordinal) { target.Id };
            var level = new List<string> { target.Id };
            // A job or a hosted service is a way in the host starts by itself; what runs it (BaseJob.Execute) is not another.
            var background = new List<(string Said, string Id)>();
            var underJob = new HashSet<string>(StringComparer.Ordinal);
            for (var d = 0; d < 8 && level.Count > 0 && seen.Count < 400; d++)
            {
                var next = new List<string>();
                foreach (var id in level)
                {
                    doors.AddRange(net.Serves(id));
                    doorLinks.AddRange(net.From(id, "serves_http").Where(l => l.Attr("test") == null));
                    var job = underJob.Contains(id) ? null : BackgroundOf(net, id);
                    if (job != null) background.Add((job, id));
                    // A command queued for it runs it later: said apart, not a way in.
                    foreach (var (call, _) in net.Callers(id))
                        if (!net.InTests(call.Src) && call.Attr("queued") == null && seen.Add(call.Src))
                        {
                            next.Add(call.Src);
                            if (job != null || underJob.Contains(id)) underJob.Add(call.Src);
                        }
                }
                level = next;
            }
            doors = doors.Distinct().ToList();
            // Routes are called; a message arrives, an event is raised.
            var called = doors.Where(x => !x.StartsWith("message ", StringComparison.Ordinal) && !x.StartsWith("the event ", StringComparison.Ordinal)).ToList();
            var arriving = doors.Where(x => x.StartsWith("message ", StringComparison.Ordinal)).Select(x => x["message ".Length..]).ToList();
            var raised = doors.Where(x => x.StartsWith("the event ", StringComparison.Ordinal)).Select(x => x["the event ".Length..]).ToList();
            var when = new List<string>();
            if (called.Count > 0) when.Add($"{List([.. called.Take(3), .. called.Count > 3 ? [$"{called.Count - 3} more"] : Array.Empty<string>()])} {(called.Count == 1 ? "is" : "are")} called");
            if (arriving.Count > 0) when.Add($"the message{(arriving.Count == 1 ? "" : "s")} {Some(arriving, 3)} {(arriving.Count == 1 ? "arrives" : "arrive")}");
            if (raised.Count > 0) when.Add($"the event{(raised.Count == 1 ? "" : "s")} {Some(raised, 3)} {(raised.Count == 1 ? "is" : "are")} raised");
            if (when.Count > 0) text.Add($"It runs when {string.Join(", and when ", when)}.");
            // Every route that leads here, not only those the sentence names.
            foreach (var d in called) items.Add(new Item("route", d, null, null));
            // The code here that sends those requests: what people use to start this work.
            var doorRoutes = doorLinks.Where(l => net.Nodes.ContainsKey(l.Dst)).DistinctBy(l => l.Dst).ToList();
            var sentFrom = doorRoutes.Count == 0 ? [] : net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "calls_http"))
                .Where(l => l.Attr("test") == null && !net.InTests(l.Src) && doorRoutes.Any(r => l.Dst == r.Dst || Routes.Match(net.Nodes[l.Dst].Name, net.Nodes[r.Dst].Name, r.Attr("partial") == "True") >= 0))
                .DistinctBy(l => l.Src).OrderBy(l => Aside().IsMatch(l.File ?? "") ? 1 : 0).ThenBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
            if (sentFrom.Count > 0)
            {
                text.Add($"In this repository, {Some(sentFrom.Select(l => Where(l.Src)).Distinct(), 3)} {(sentFrom.Count == 1 ? "sends" : "send")} {(doors.Count == 1 ? "that request" : "those requests")}.");
                UpTo(sentFrom, "sender", l => new Item("sender", Where(l.Src), l.File, l.Line));
            }
            // The forms in the views that post to those handlers: <form asp-page-handler="Update" method="post">.
            var postedBy = doorLinks.Select(Net.Handler).Distinct().SelectMany(h => net.To(h, "links_to"))
                .Where(l => (l.Attr("via") ?? "").StartsWith("posts to", StringComparison.Ordinal) && !net.InTests(l.Src)).DistinctBy(l => l.Src).OrderBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
            if (postedBy.Count > 0)
            {
                text.Add(postedBy.Count == 1 ? $"The form in {Where(postedBy[0].Src)} posts to it." : $"Forms in {Some(postedBy.Select(l => Where(l.Src)), 3)} post to it.");
                UpTo(postedBy, "sender", l => new Item("sender", $"{Where(l.Src)} (form)", l.File, l.Line));
            }
            var jobs = background.DistinctBy(b => b.Said).OrderBy(b => b.Said.StartsWith("the job ", StringComparison.Ordinal) ? 0 : 1).ThenBy(b => b.Said, StringComparer.Ordinal).ToList();
            if (jobs.Count > 0)
            {
                text.Add($"It runs in the background, from {List([.. jobs.Take(3).Select(b => b.Said), .. jobs.Count > 3 ? [$"{jobs.Count - 3} more"] : Array.Empty<string>()])}.");
                foreach (var (said, id) in jobs) items.Add(new Item("entry", said, net.Nodes[id].File, net.Nodes[id].Line));
            }
            // Queued as a command: who queues it.
            var queuers = net.Callers(target.Id).Where(c => c.Call.Attr("queued") != null && !net.InTests(c.Call.Src)).DistinctBy(c => c.Call.Src)
                .OrderBy(c => net.Name(c.Call.Src), StringComparer.Ordinal).ToList();
            if (queuers.Count > 0)
                text.Add($"It runs later, when {Some(queuers.Select(c => Show(c.Call.Src)), 3)} {(queuers.Count == 1 ? "queues" : "queue")} the command {Some(queuers.Select(c => c.Call.Attr("queued")!).Distinct(), 2)}.");
            var direct = net.Callers(target.Id).Where(c => !net.InTests(c.Call.Src)).DistinctBy(c => c.Call.Src).ToList();
            // A caller that serves a route is named with it: CheckoutModel.OnPost (POST /Basket/Checkout).
            string CalledFrom(string id) => net.From(id, "serves_http").FirstOrDefault() is { } r ? $"{Said(net, id)} ({r.Attr("text") ?? net.Name(r.Dst)})" : Show(id);
            UpTo(direct, "from", c => new Item("from", CalledFrom(c.Call.Src), c.Call.File, c.Call.Line));
            if (doorLinks.Count > 0) Guarded(db, net, doorLinks.DistinctBy(l => (l.Src, l.Dst)).ToList(), true, text, items, quiet: true);
        }

        // Every method the walk reached, with the fewest calls it took.
        var depth = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var st in stages)
            foreach (var (d, id, _) in st.Steps)
                if (!depth.TryGetValue(id, out var was) || d < was) depth[id] = d;
        var ids = depth.Keys.ToList();
        // How far into the work: a method that only hands the work to one other, and a class's own private
        // helpers, add no call (DeleteAsync => ToggleStatusAsync, which runs ValidateTogglePermissionsAsync).
        var workDepth = new Dictionary<string, int>(StringComparer.Ordinal);
        // Code that runs because of an event the work emits (MoviesDeletedEvent's handlers) comes after the request is taken:
        // a check there refuses nothing.
        var beforeEvents = new HashSet<string>(StringComparer.Ordinal);
        // Code called only from a catch block undoes a failed step: what it changes is not the work.
        var mainWork = new HashSet<string>(StringComparer.Ordinal);
        // Reached with no condition on the way (no if, ?: or ?. around a call): what it does, the work does.
        var sure = new HashSet<string>(StringComparer.Ordinal);
        foreach (var st in stages)
        {
            var chain = new List<string>();
            var lateIn = new List<bool>();
            var undoIn = new List<bool>();
            var condIn = new List<bool>();
            for (var k = 0; k < st.Steps.Count; k++)
            {
                var (d, id, _) = st.Steps[k];
                if (chain.Count > d) { chain.RemoveRange(d, chain.Count - d); lateIn.RemoveRange(d, lateIn.Count - d); undoIn.RemoveRange(d, undoIn.Count - d); condIn.RemoveRange(d, condIn.Count - d); }
                var n = d;
                var late = false;
                var undo = false;
                var cond = false;
                if (d > 0 && chain.Count == d && chain[d - 1] is var parent)
                {
                    n = workDepth.GetValueOrDefault(parent, d - 1) + (OnlyHandsOn(st, k, d) || OwnHelper(parent, id) ? 0 : 1);
                    late = lateIn[d - 1] || net.From(parent, "calls").Any(l => l.Dst == id && l.Attr("event") != null);
                    var toIt = net.From(parent, "calls").Where(l => l.Dst == id).ToList();
                    undo = undoIn[d - 1] || toIt.Count > 0 && toIt.All(l => l.Attr("on_failure") != null);
                    // The calls from the step before that lead here, through an interface or base member too.
                    var leading = net.Callers(id).Select(c => c.Call).Where(l => l.Src == parent && l.Rel is "calls" or "references" or "creates").ToList();
                    cond = condIn[d - 1] || leading.Count > 0 && leading.All(l => l.Attr("cond") != null);
                }
                if (!workDepth.TryGetValue(id, out var was) || n < was) workDepth[id] = n;
                if (!late) beforeEvents.Add(id);
                if (!undo) mainWork.Add(id);
                if (!cond) sure.Add(id);
                chain.Add(id);
                lateIn.Add(late);
                undoIn.Add(undo);
                condIn.Add(cond);
            }
        }
        bool OnlyHandsOn(Stage st, int k, int d)
        {
            var parent = st.Steps.Take(k).Last(s => s.Depth == d - 1).Id;
            if (st.Does.Any(x => x.Id == parent)) return false;
            var start = st.Steps.FindLastIndex(k, s => s.Depth == d - 1);
            var calls = 0;
            for (var j = start + 1; j < st.Steps.Count && st.Steps[j].Depth >= d; j++)
                if (st.Steps[j].Depth == d && net.Nodes.TryGetValue(st.Steps[j].Id, out var c) && c.Kind != "constructor") calls++;
            return calls == 1;
        }
        bool OwnHelper(string parent, string id) => net.Nodes.TryGetValue(id, out var n) && (n.Attrs?.Contains("\"accessibility\":\"private\"", StringComparison.Ordinal) ?? false)
            && net.To(id, "has_member").Select(l => l.Src).FirstOrDefault() is { } type && net.To(parent, "has_member").Any(l => l.Src == type);
        int Near(string id) => workDepth.TryGetValue(id, out var n) ? n : depth[id];
        // The handler's own call that the shortest walked path to id starts with.
        string? Via(string id)
        {
            foreach (var st in stages)
            {
                var at = st.Steps.FindIndex(x => x.Id == id && x.Depth == depth[id]);
                if (at < 0) continue;
                for (var k = at; k >= 0; k--)
                    if (st.Steps[k].Depth == 1) return net.Name(st.Steps[k].Id);
            }
            return null;
        }

        // Checks: those the handler calls itself, then those one call further in. A check most of the code calls says little
        // there (EnsureMaximumLength), unless it is about access (RequireAccess, CheckPermission) or nothing nearer checks anything.
        List<string> ChecksAt(int d, bool wide) => ids.Where(id => (d == 1 ? Near(id) <= 1 && !starts.Contains(id) : Near(id) == d) && beforeEvents.Contains(id)
            && (wide || depth[id] == 1 || CallerCount(id) < BriefShared || AccessWord().IsMatch(Short(net.Name(id))))
            && !skip.Contains(id) && IsCheckName(net.Name(id)) && !Makes(id) && !OnlyKept(id) && (GivesBack(id) || CanStop(id, 1))).ToList();
        // A check that returns nothing stops the work by throwing, itself or through a check it calls, or with a guard
        // clause; else its name says more than it does (Folder.ValidateChildren scans a folder).
        bool GivesBack(string id) => !net.Nodes.TryGetValue(id, out var n) || n.Attrs == null || !Regex.IsMatch(n.Attrs, "\"returns\":\"(void|Task|ValueTask)\"");
        bool CanStop(string id, int more) => net.Nodes.TryGetValue(id, out var n) && (n.Attrs?.Contains("\"throws\":true", StringComparison.Ordinal) ?? false)
            || net.From(id, "guards").Any() || more > 0 && net.From(id, "calls").Any(l => IsCheckName(net.Name(l.Dst)) && CanStop(l.Dst, more - 1));
        // A check whose result is only kept (dto.CanDelete = item.CanDelete(user)) or dropped decides nothing here; nor
        // does one whose result is handed back to such a check (CanDelete(user) returns CanDelete()), or called through
        // the base or interface member such a call names (Playlist.CanDelete).
        var keptOnly = new Dictionary<string, bool>(StringComparer.Ordinal);
        bool OnlyKept(string id)
        {
            if (keptOnly.TryGetValue(id, out var known)) return known;
            keptOnly[id] = false;
            var calls = net.Callers(id).Select(c => c.Call).Where(l => l.Rel == "calls" && depth.ContainsKey(l.Src)).ToList();
            return keptOnly[id] = calls.Count > 0 && calls.All(l => l.Attr("result") is "stored" or "unused" || l.Attr("result") == "returned" && IsCheckName(net.Name(l.Src)) && OnlyKept(l.Src));
        }
        // EnsureChannel makes what is missing (sends a POST, writes a table): it is not a check.
        bool Makes(string id) => Short(net.Name(id)).StartsWith("Ensure", StringComparison.OrdinalIgnoreCase)
            && (net.From(id, "writes_table").Any() || net.From(id, "calls_http").Any(l => Regex.IsMatch(l.Attr("text") ?? net.Name(l.Dst), @"^(POST|PUT|PATCH)\b")));
        var nearChecks = ChecksAt(1, false);
        List<string> checks = [.. nearChecks, .. ChecksAt(2, nearChecks.Count == 0)];
        // The helper that put a guard on the route is that guard, already said.
        static string Called(string name) => name.Split('<')[0].Split('.')[^1];
        foreach (var id in ids) if (items.Any(it => it.Label == "check" && Called(it.Name.Split('(')[0]) == Called(net.Name(id)))) skip.Add(id);
        checks = checks.Where(id => !skip.Contains(id)).ToList();
        if (checks.Count > 0) text.Add($"It runs the check{(checks.Count == 1 ? "" : "s")} {Some(checks.Select(id => net.Name(id)), 4)}.");
        UpTo(checks, "check", id => new Item("check", net.Name(id), net.Nodes[id].File, net.Nodes[id].Line));

        // What the controller runs before each action (OnActionExecuting, in it or a controller it extends): its checks, each with the
        // condition it is under; one only for other methods (Request.Method is "POST" or "PUT") is left out.
        var verb = route?.Name.Split(' ')[0];
        var before = new List<(string Holder, Link Call)>();
        foreach (var action in serving.Select(l => l.Src).Distinct())
        {
            var seen = new HashSet<string>(StringComparer.Ordinal);
            for (var t = net.To(action, "has_member").Select(l => l.Src).FirstOrDefault(); t != null && seen.Add(t) && before.Count == 0;
                 t = net.From(t, "inherits").Select(l => l.Dst).FirstOrDefault(net.Nodes.ContainsKey))
                foreach (var m in net.From(t, "has_member").Select(l => l.Dst).Where(m => Short(net.Name(m)) is "OnActionExecuting" or "OnActionExecutionAsync"))
                    before.AddRange(net.From(m, "calls").Where(l => IsCheckName(net.Name(l.Dst)) && !net.InTests(l.Dst) && !ForOtherMethods(l.Attr("when"), verb))
                        .Select(l => (Regex.Replace(net.Name(m), "<[^<>]*>", ""), l)));
        }
        before = before.DistinctBy(x => x.Call.Dst).ToList();
        if (before.Count > 0)
        {
            var holder = before[0].Holder;
            var conditional = before.Any(x => x.Call.Attr("when") != null) ? $", {(before.Count == 1 ? "under the condition" : "each under the condition")} in the list" : "";
            text.Add($"Before it runs, {holder} runs the check{(before.Count == 1 ? "" : "s")} {Some(before.Select(x => Short(net.Name(x.Call.Dst))), 4)}{conditional}.");
            UpTo(before, "check", x => new Item("check", $"{Short(net.Name(x.Call.Dst))}, in {x.Holder}{(x.Call.Attr("when") is { } w ? $" when {w}" : "")}", x.Call.File, x.Call.Line));
        }

        // The rules a validator of the repository has for what the work takes in or sends on (FluentValidation),
        // and those of a validator one of them hands a property to: SetValidator(new ArticleDataValidator()).
        var taken = new HashSet<string>(StringComparer.Ordinal);
        foreach (var id in starts.Concat(ids.Where(id => depth[id] <= 1)).Distinct())
        {
            foreach (var l in net.From(id, "creates")) taken.Add(l.Dst);
            foreach (var t in TypesUsed(db, id)) taken.Add(t);
        }
        // A class with DataAnnotations checks itself: only when the handler takes it in.
        var takenIn = starts.SelectMany(s => TypesUsed(db, s)).ToHashSet(StringComparer.Ordinal);
        // A validator of a row the database keeps (AddMovieValidator for Movie) runs where the row is handed in, not where a
        // repository of it is used.
        var handedIn = starts.Concat(ids.Where(id => depth[id] <= 1)).Distinct().SelectMany(id => SignatureTypes(db, id)).ToHashSet(StringComparer.Ordinal);
        // Handed on as a row (AddMovie(Movie)), it is checked by the validators the work calls: IAddMovieValidator.Validate, not MovieEditorValidator.
        var calledTypes = ids.SelectMany(id => net.To(id, "has_member")).Select(l => l.Src).ToHashSet(StringComparer.Ordinal);
        bool CalledHere(string validator) => calledTypes.Contains(validator) || net.From(validator, "implements").Any(l => calledTypes.Contains(l.Dst));
        var validators = taken.SelectMany(t => net.To(t, "validates")).Where(l => !net.InTests(l.Src) && (l.Src != l.Dst || takenIn.Contains(l.Dst))
                && (!net.From(l.Dst, "maps_to").Any() || takenIn.Contains(l.Dst) || handedIn.Contains(l.Dst) && CalledHere(l.Src)))
            // The store keeps a class's own rules and those of its properties' classes as two facts: said here as one list, own rules first.
            .GroupBy(l => l.Src, StringComparer.Ordinal).Select(g => g.OrderBy(l => l.Provenance == "parsed" ? 0 : 1).ToList())
            .Select(g => g.Count == 1 || g.Any(l => l.Src != l.Dst) ? g[0] : g[0] with
            {
                Attrs = JsonSerializer.Serialize(new Dictionary<string, string?> { ["rules"] = string.Join("; ", g.Select(l => l.Attr("rules")).Where(r => !string.IsNullOrEmpty(r))) }),
            })
            // The store cites a validator's fact at its declaration and keeps where the rules start beside it: this page points at the rules, as before.
            .Select(l => long.TryParse(l.Attr("rules_from"), out var from) ? l with { Line = from } : l)
            .OrderBy(l => net.Name(l.Src), StringComparer.Ordinal).ToList();
        for (var k = 0; k < validators.Count && k < 8; k++)
            foreach (Match handed in Regex.Matches(validators[k].Attr("rules") ?? "", @"SetValidator\((\w+)\)"))
                foreach (var more in net.Nodes.Values.Where(n => n.Kind == "class" && Short(n.Name) == handed.Groups[1].Value).SelectMany(n => net.From(n.Id, "validates")))
                    if (!validators.Any(v => v.Src == more.Src)) validators.Add(more);
        string RulesOf(Link v, int most)
        {
            var rules = (v.Attr("rules") ?? "").Split("; ");
            return string.Join("; ", rules.Take(most)) + (rules.Length > most ? $"; {rules.Length - most} more" : "");
        }
        // Whether FluentValidation's rules run for it, as read: code on this path that calls Validate (a pipeline behavior, the
        // handler), or ASP.NET Core's automatic validation set up in the repository. Otherwise said as not worked out.
        static bool Runs(string dst) => Regex.IsMatch(dst, @"^dotnet:method:[^/]*/FluentValidation\.[\w.`<>]*\.Validate(Async|AndThrow|AndThrowAsync)?(`\d+)?\(");
        var runBy = ids.Where(id => !net.InTests(id)).OrderBy(id => depth[id]).FirstOrDefault(id => net.From(id, "calls").Any(l => Runs(l.Dst)));
        var auto = runBy == null ? net.Out.SelectMany(g => g).FirstOrDefault(l => l.Rel == "calls" && l.Dst.Contains(".AddFluentValidationAutoValidation(", StringComparison.Ordinal) && !net.InTests(l.Src)) : null;
        // DataAnnotations stop a request only where ASP.NET Core is told to: [ApiController] on the controller answers 400,
        // or the handler looks at ModelState.IsValid. Neither found is said so.
        string? apiOn = null;
        Link? modelCheck = null;
        if (validators.Any(v => v.Src == v.Dst))
        {
            foreach (var st in starts)
            {
                var seenTypes = new HashSet<string>(StringComparer.Ordinal);
                for (var t = net.To(st, "has_member").Select(l => l.Src).FirstOrDefault(); t != null && apiOn == null && seenTypes.Add(t); t = net.From(t, "inherits").Select(l => l.Dst).FirstOrDefault(net.Nodes.ContainsKey))
                    if (Annotated(db, t, ".ApiControllerAttribute")) apiOn = net.Name(t);
            }
            modelCheck = starts.SelectMany(st => net.From(st, "checks_model_state")).OrderBy(l => l.Line).FirstOrDefault();
        }
        string? StopsAt(Link l) => l.Attr("result") is { } r && r.StartsWith("stops:", StringComparison.Ordinal) ? r[6..] : null;
        string Annotations(bool item) => apiOn != null ? (item ? ", answered with 400 when one fails ([ApiController])" : $", and ASP.NET Core answers 400 when one fails ([ApiController] on {apiOn}).")
            : modelCheck != null && StopsAt(modelCheck) is { } line ? (item ? $", stops at line {line} when one fails (ModelState.IsValid)" : $", and {net.Name(modelCheck.Src)} stops at line {line} when one fails (ModelState.IsValid).")
            : modelCheck != null ? (item ? ", ModelState.IsValid read" : $", and {net.Name(modelCheck.Src)} reads ModelState.IsValid; what it does when one fails was not worked out.")
            : item ? ", what stops the request when one fails not found" : "; what stops the request when one fails was not found ([ApiController], or a ModelState.IsValid check).";
        string RunNote(Link v) => v.Src == v.Dst ? Annotations(true) : runBy != null ? $", run by {net.Name(runBy)}" : auto != null ? ", run for each request by automatic validation" : ", whether they run for it not worked out";
        if (validators.Count > 0)
        {
            var fluent = validators.Any(v => v.Src != v.Dst);
            text.Add($"Its request has validation rules in {List(validators.Take(3).Select(v => $"{net.Name(v.Src)} ({RulesOf(v, 3)})"))}{(validators.Count > 3 ? $" and {validators.Count - 3} more" : "")}"
                + (!fluent ? Annotations(false) : runBy != null ? $", and {net.Name(runBy)} runs them." : auto != null ? $", and automatic validation runs them for each request (set up in {net.Name(auto.Src)})."
                    : "; whether they run for this request was not worked out."));
        }
        UpTo(validators, "check", v => new Item("check", $"{net.Name(v.Src)}: {v.Attr("rules")}{RunNote(v)}", v.File, v.Line));
        // Rules written as guard clauses in the work: Guard.Against.NullOrEmpty(details.Name) in CatalogItem.UpdateDetails.
        var guards = ids.Where(id => depth[id] <= 3 && CallerCount(id) < BriefShared && !net.InTests(id)).OrderBy(id => depth[id]).ThenBy(id => net.Name(id), StringComparer.Ordinal)
            .SelectMany(id => net.From(id, "guards").OrderBy(l => l.Line)).Where(l => l.Attr("text") != null).ToList();
        if (guards.Count > 0)
        {
            static string Rule(string t) => Regex.Replace(t, @"^(Guard\.Against|Argument\w*Exception|ObjectDisposedException)\.(ThrowIf)?", "");
            var byMethod = guards.GroupBy(l => l.Src).Select(g => $"{net.Name(g.Key)} ({Some(g.Select(l => Rule(l.Attr("text")!)).Distinct(), 3)})").ToList();
            text.Add($"Guard clauses check its values in {Some(byMethod, 3)}.");
        }
        UpTo(guards, "check", l => new Item("check", $"{l.Attr("text")} in {net.Name(l.Src)}", l.File, l.Line));

        // Where it stops: exceptions thrown by the handler and what it calls, one call further, and what becomes of them.
        var thrown = stages.SelectMany(s => s.Does).Where(d => d.Label == "throws" && depth.ContainsKey(d.Id) && Near(d.Id) <= 2 && CallerCount(d.Id) < BriefShared)
            .DistinctBy(d => (d.What, Caught(d) ? null : Says(d))).ToList();
        if (thrown.Count > 0)
        {
            // One caught on the way out does not end the work: it stays in the list below. What it says comes with it when
            // every throw of it says the same; the list below has each.
            var (refusals, shared) = SharedTurn(OneEach(thrown.Select(d => d.What).Distinct()).Where(w => !CaughtOnTheWay(w)).ToList());
            refusals = refusals.Select(r => thrown.Where(d => d.What.Split(" (")[0] == r.Split(" (")[0]).Select(Says).Distinct().ToList() is [{ } says]
                ? r.Split(" (")[0] + $": \"{(says.Length > 70 ? says[..67].TrimEnd() + "..." : says)}\"" + r[r.Split(" (")[0].Length..] : r).ToList();
            if (refusals.Count > 0) text.Add($"{(route != null ? "It refuses the request" : "It stops")} with {Some(refusals, 3)}{shared}.");
        }
        // Answers with an error status given instead of the work: return NotFound(), Results.BadRequest("…").
        var answers = stages.SelectMany(s => s.Does).Where(d => d.Label == "answers with" && depth.ContainsKey(d.Id) && Near(d.Id) <= 2 && CallerCount(d.Id) < BriefShared)
            .DistinctBy(d => (d.File, d.Line)).OrderBy(d => d.File, StringComparer.Ordinal).ThenBy(d => d.Line).ToList();
        var answerTexts = answers.Select(d => d.What).Distinct().ToList();
        if (answerTexts.Count > 0)
            text.Add(thrown.Count > 0 && text.Count > 0 && text[^1].StartsWith("It refuses", StringComparison.Ordinal) ? $"It also answers {Some(answerTexts, 3)}."
                : $"{(route != null ? "It refuses the request with" : "It answers")} {Some(answerTexts, 3)}.");
        UpTo(answers, "refuses", d => net.From(d.Id, "refuses").FirstOrDefault(l => l.File == d.File && l.Line == d.Line) is { } l
            ? new Item("refuses", $"{Refusal(l)}: {l.Attr("error")}(){(l.Attr("when") is { } when ? $" when {when}" : "")}", d.File, d.Line)
            : new Item("refuses", d.What, d.File, d.Line));
        // Where the handler stops before its work under a condition: a redirect, the page again, or nothing.
        // Only before the work: a stop after the call that changes the tables is the end of the work, not a stop.
        var leads = ids.Where(id => net.From(id, "writes_table").Any()).ToHashSet(StringComparer.Ordinal);
        for (var grew = true; grew;)
        {
            grew = false;
            foreach (var id in ids) if (!leads.Contains(id) && net.From(id, "calls").Any(l => leads.Contains(l.Dst))) grew = leads.Add(id) || grew;
        }
        long? WorkAt(string s) => net.From(s, "calls", "writes_table").Where(l => l.Rel == "writes_table" || leads.Contains(l.Dst)).Select(l => l.Line).Min();
        var exits = starts.SelectMany(id => net.From(id, "exits").Where(l => WorkAt(id) is not { } w || l.Line < w)).DistinctBy(l => (l.File, l.Line)).OrderBy(l => l.File, StringComparer.Ordinal).ThenBy(l => l.Line).ToList();
        var exitWhats = exits.Select(l => l.Attr("what") == "nothing" ? "an empty answer" : l.Attr("what")!).Distinct().ToList();
        if (exitWhats.Count > 0) text.Add($"It can stop before its work, with {Some(ExitWays(exitWhats), 3)}.");
        UpTo(exits, "stops", l => new Item("stops", l.Attr("what") == "nothing" ? $"return when {l.Attr("when")}" : $"{l.Attr("what")}: {l.Attr("text")} when {l.Attr("when")}", l.File, l.Line));
        // What a thrown exception says, as written; one that is caught on the way is not a refusal, and is said once.
        string? Says((string Label, string What, string By, string? File, long? Line, string Id) d) => Caught(d) ? null :
            net.From(d.Id, "throws").FirstOrDefault(l => l.File == d.File && l.Line == d.Line)?.Attr("says");
        static bool Caught((string Label, string What, string By, string? File, long? Line, string Id) d) => CaughtOnTheWay(d.What);
        UpTo(thrown, "throws", d => new Item("throws", d.What.Split(" (")[0] + (Regex.Match(d.What, @"[(;] ?caught(?:, after .*? throws it again,)? in ([^,]+),") is { Success: true } caught ? $": caught in {caught.Groups[1].Value}" :Regex.Match(d.What, @"^[^(]*\((\d{3}(?:[^;)]*?(?:, | or )\d{3})*)") is { Success: true } given ? $": {Regex.Replace(given.Groups[1].Value, @" [A-Z][A-Za-z ]*?(?=,| or |$)", "")}"
            : Regex.Match(d.What, @", (\d{3})[;)]") is { Success: true } status ? $": {status.Groups[1].Value}" : "") + (Says(d) is { } says ? $" \"{says}\"" : "") + (!Caught(d) && When(d) is { } when ? $" when {when}" : ""), d.File, d.Line));
        string? When((string Label, string What, string By, string? File, long? Line, string Id) d) =>
            net.From(d.Id, "throws").FirstOrDefault(l => l.File == d.File && l.Line == d.Line)?.Attr("when");

        // Stored procedures it calls, and the ones they call: their tables are its tables.
        var procs = new Dictionary<string, int>(StringComparer.Ordinal);
        var procLevel = ids.SelectMany(id => net.From(id, "calls_procedure")).Select(l => l.Dst).Distinct().ToList();
        for (var d = 0; d < 4 && procLevel.Count > 0; d++)
        {
            foreach (var p in procLevel) procs.TryAdd(p, d);
            procLevel = procLevel.SelectMany(p => net.From(p, "calls_procedure")).Select(l => l.Dst).Where(p => !procs.ContainsKey(p)).Distinct().ToList();
        }
        UpTo(procs.Keys.Where(p => net.Nodes.ContainsKey(p)).OrderBy(p => procs[p]).ThenBy(p => net.Name(p), StringComparer.Ordinal), "procedure",
             p => new Item("procedure", net.Name(p), net.Nodes[p].File, net.Nodes[p].Line));
        var users = ids.Concat(procs.Keys).ToList();

        // The main line of the work: from the start, the call under which most of what it changes happens, while one call
        // has more than half of it. Shared code and the place the work splits end it.
        // Said where it changes a table; where none is known, what the handler hands the work to is said instead.
        if (ids.Concat(procs.Keys).Any(id => net.From(id, "writes_table").Any()) && stages.FirstOrDefault(st => st.Steps.Count > 0) is { } mainStage)
        {
            var walked = mainStage.Steps;
            // Code only a catch reaches undoes a failed step: it is not on the main line.
            var own = walked.Select(st => !mainWork.Contains(st.Id) ? 0 : mainStage.Does.Where(x => x.Id == st.Id && Moves.Contains(x.Label)).Select(x => (x.Label, x.What)).Distinct().Count()).ToArray();
            var under = new int[walked.Count];
            for (var k = walked.Count - 1; k >= 0; k--)
            {
                under[k] = own[k];
                for (var j = k + 1; j < walked.Count && walked[j].Depth > walked[k].Depth; j++)
                    if (walked[j].Depth == walked[k].Depth + 1) under[k] += under[j];
            }
            var line = new List<string>();
            for (int at = 0, guard = 0; guard < 10; guard++)
            {
                var best = -1;
                for (var j = at + 1; j < walked.Count && walked[j].Depth > walked[at].Depth; j++)
                    if (walked[j].Depth == walked[at].Depth + 1 && (best < 0 || under[j] > under[best])) best = j;
                if (best < 0 || under[best] == 0 || under[best] * 2 <= under[at]) break;
                at = best;
                var id = walked[at].Id;
                if (!net.Nodes.TryGetValue(id, out var n) || n.Kind != "method") continue;
                if (CallerCount(id) >= BriefShared) break;
                // An interface's member is passed through: the class that does it is named.
                if (net.To(id, "has_member").Any(l => net.Nodes.TryGetValue(l.Src, out var holder) && holder.Kind == "interface")) continue;
                line.Add(id);
            }
            // A handler nested in its feature's class is named with it: Create.Handler.Handle, not one more Handler.Handle.
            string Named(string id) =>
                net.To(id, "has_member").Select(l => l.Src).FirstOrDefault() is { } type && net.To(type, "has_member").Select(l => l.Src).FirstOrDefault() is { } outer &&
                net.Nodes.TryGetValue(outer, out var o) && o.Kind is "class" or "record" or "struct" && Show(id) is var shown && !shown.Contains(' ')
                    ? Short(NoArgs(o.Name)) + "." + shown : Show(id);
            var names = line.Select(Named).Distinct().ToList();
            if (names.Count > 0)
            {
                text.Add($"The work runs through {string.Join(", then ", names.Take(4))}{(names.Count > 4 ? $", and {names.Count - 4} more" : "")}.");
                foreach (var id in line.DistinctBy(Named).Take(4)) items.Add(new Item("through", Named(id), net.Nodes[id].File, net.Nodes[id].Line));
            }
        }

        // The types the route's controller closes its generic bases with (DownloadClientController : ProviderControllerBase<…, DownloadClientDefinition>):
        // a table reached through a repository of a type parameter counts only for the type they bind.
        var bound = new HashSet<string>(StringComparer.Ordinal);
        foreach (var by in serving.Select(l => l.Attr("controller")).OfType<string>().Distinct())
            for (var (at, k) = ((string?)by, 0); at != null && k < 6; k++)
            {
                var up = net.From(at, "inherits").FirstOrDefault();
                if (up?.Attr("type_argument_ids") is { } closedBy) foreach (var x in JsonSerializer.Deserialize<List<string>>(closedBy) ?? []) if (x.Length > 0) bound.Add(x);
                at = up?.Dst;
            }
        bool Bound(Link l) => l.Attr("closed_with") is not { } with || bound.Contains(with);

        // What it changes in the database, and what it only reads.
        // A change made in a catch, or by code only a catch calls, undoes a failed step (deletes the rows it just added): said apart.
        var allWrites = users.SelectMany(id => net.From(id, "writes_table")).Where(Bound).ToList();
        var writes = allWrites.Where(w => w.Attr("on_failure") == null && (mainWork.Contains(w.Src) || !depth.ContainsKey(w.Src))).ToList();
        var undoWrites = allWrites.Except(writes).ToList();
        var reads = users.SelectMany(id => net.From(id, "reads_table")).Where(l => Bound(l) && !allWrites.Any(w => w.Dst == l.Dst)).ToList();
        // Work far in (five or more calls of work from the handler) is said apart, with how deep and by way of what:
        // GET /items/suggestions creates channel items twelve calls in, through DtoService.GetBaseItemDtos.
        bool Far(string id) => depth.ContainsKey(id) && Near(id) >= FarIn;
        var farWrites = writes.Where(w => Far(w.Src)).ToList();
        Dictionary<string, SortedSet<string>> ByOp(IEnumerable<Link> ws)
        {
            var map = new Dictionary<string, SortedSet<string>>(StringComparer.Ordinal);
            foreach (var w in ws) { var word = OpWord(w.Attr("op")); if (!map.TryGetValue(word, out var set)) map[word] = set = new(StringComparer.Ordinal); set.Add(net.Name(w.Dst)); }
            return map;
        }
        List<string> Phrases(Dictionary<string, SortedSet<string>> map, bool can) => new[] { "deletes rows from", "marks rows as deleted in", "adds rows to", "changes rows in", "writes to" }.Where(map.ContainsKey)
            .Select(w => $"{(can ? w[..w.IndexOf(' ')].TrimEnd('s') + w[w.IndexOf(' ')..] : w)} {Tables(map[w])}").ToList();
        var byOp = ByOp(writes.Except(farWrites));
        // Said as done only when nothing on the way is a condition; the rest it can do.
        var maybeWrites = writes.Except(farWrites).Where(w => w.Attr("cond") != null || depth.ContainsKey(w.Src) && !sure.Contains(w.Src)).ToList();
        var surely = ByOp(writes.Except(farWrites).Except(maybeWrites));
        var phrases = Phrases(surely, false);
        if (title.StartsWith("Changing ", StringComparison.Ordinal) && byOp.Count == 1 && (byOp.ContainsKey("deletes rows from") || byOp.ContainsKey("marks rows as deleted in"))) title = "Deleting " + title["Changing ".Length..];
        // Soft deletes said as such: the rows stay, marked deleted.
        var softly = writes.Where(w => w.Attr("soft") is not null).Select(w => (Table: net.Name(w.Dst), By: w.Attr("soft"))).Distinct().ToList();
        static string Join(List<string> ps) => ps.Count <= 2 ? string.Join(", and ", ps) : string.Join(", ", ps.Take(ps.Count - 1)) + ", and " + ps[^1];
        if (phrases.Count > 0) text.Add($"It {Join(phrases)}.");
        else if (reads.Count > 0) text.Add($"It reads {Tables(reads.Select(l => net.Name(l.Dst)).Distinct())}{(changeWord && farWrites.Count == 0 && maybeWrites.Count == 0 ? ", and the reader found no table it changes" : "")}.");
        var maybe = ByOp(maybeWrites);
        foreach (var (op, set) in surely) if (maybe.TryGetValue(op, out var too)) { too.ExceptWith(set); if (too.Count == 0) maybe.Remove(op); }
        if (maybe.Count > 0) text.Add($"Depending on conditions in the code (an if, ?: or ?. on the way), it can {(phrases.Count > 0 ? "also " : "")}{Join(Phrases(maybe, true))}.");
        if (farWrites.Count > 0)
        {
            // What the sentence before says already is not said again.
            var farOnly = ByOp(farWrites);
            foreach (var (op, set) in byOp) if (farOnly.TryGetValue(op, out var also)) { also.ExceptWith(set); if (also.Count == 0) farOnly.Remove(op); }
            var said = farWrites.Where(w => farOnly.TryGetValue(OpWord(w.Attr("op")), out var set) && set.Contains(net.Name(w.Dst))).ToList();
            var deep = said.Select(w => depth[w.Src]).Distinct().Order().ToList();
            var via = said.Select(w => Via(w.Src)).OfType<string>().Distinct().Order(StringComparer.Ordinal).ToList();
            if (farOnly.Count > 0)
                text.Add($"Further in, {(deep.Count == 1 ? $"{deep[0]}" : $"{deep[0]} to {deep[^1]}")} calls deep, it can also {Join(Phrases(farOnly, true))}{(via.Count > 0 ? $" (by way of {Some(via, 2)})" : "")}.");
        }
        // A change told only by a repository method's name (DeleteAsync deletes) is said as worked out; a read so known is marked on the table's line.
        var guessed = writes.Where(w => !writes.Any(o => o.Dst == w.Dst && ByName(o) == null)).ToList();
        if (guessed.Count > 0)
        {
            var methods = guessed.Select(w => ByName(w)!).Distinct().OrderBy(m => m, StringComparer.Ordinal).ToList();
            var ts = guessed.Select(w => net.Name(w.Dst)).Distinct().ToList();
            var whole = ts.Count == writes.Select(w => w.Dst).Distinct().Count();
            text.Add($"{(whole ? (ts.Count == 1 && byOp.Count == 1 ? "That change is" : "Those changes are") : $"The {(ts.Count == 1 ? "change" : "changes")} to {Tables(ts)} {(ts.Count == 1 ? "is" : "are")}")} worked out from the {(methods.Count == 1 ? "name of the repository method" : "names of the repository methods")} it calls ({Some(methods, 3)}).");
        }
        if (undoWrites.Count > 0)
        {
            var undoOps = new Dictionary<string, SortedSet<string>>(StringComparer.Ordinal);
            foreach (var w in undoWrites) { var word = OpWord(w.Attr("op")); if (!undoOps.TryGetValue(word, out var set)) undoOps[word] = set = new(StringComparer.Ordinal); set.Add(net.Name(w.Dst)); }
            text.Add($"If a step fails, it {List(undoOps.Select(x => $"{x.Key} {Tables(x.Value)}"))}.");
        }
        // Methods of a changed row's class that set its values, as the work calls them: CatalogItem.UpdateDetails (Name, Description, Price).
        var rowTypes = writes.Where(w => OpWord(w.Attr("op")) is "changes rows in" or "adds rows to").SelectMany(w => net.To(w.Dst, "maps_to")).Select(l => l.Src).ToHashSet(StringComparer.Ordinal);
        var setters = ids.Where(id => depth[id] <= 3 && net.Nodes[id].Kind == "method" && net.To(id, "has_member").Any(l => rowTypes.Contains(l.Src)))
            .Select(id => (Id: id, Fields: FieldsSet(db, id).Where(f => net.To(f, "has_member").Any(l => rowTypes.Contains(l.Src))).Select(f => Short(net.Name(f))).Distinct().ToList()))
            .Where(x => x.Fields.Count > 0).OrderBy(x => net.Nodes[x.Id].File, StringComparer.Ordinal).ThenBy(x => net.Nodes[x.Id].Line).ToList();
        if (setters.Count > 0)
            text.Add($"The row's values are set by {Some(setters.Select(x => $"{net.Name(x.Id)} ({Some(x.Fields, 3)})"), 3)}.");
        UpTo(setters, "sets", x => new Item("sets", $"{net.Name(x.Id)}: {string.Join(", ", x.Fields)}", net.Nodes[x.Id].File, net.Nodes[x.Id].Line));
        if (softly.Count > 0) text.Add($"The rows stay in {Tables(softly.Select(x => x.Table))}: a delete only marks them as deleted ({List(softly.Select(x => x.By!).Distinct().Order(StringComparer.Ordinal))}).");
        var sendsOut = users.SelectMany(id => net.From(id, "calls_http", "publishes", "calls_grpc")).Any();
        if (phrases.Count == 0 && reads.Count == 0 && changeWord && !sendsOut)
            text.Add(net.Nodes.Values.Any(n => n.Kind == "db_table") ? "The reader found no table it reads or changes."
                : "The reader found no tables in this repository (it reads Entity Framework, SQL written in the code and .sql files), so what it stores is not known here.");
        // Steps a reader looks for, up to 4 calls in (6 in code few places call), in this repository or a library: sign-in, tokens, passwords, the audit trail, transactions.
        var steps = new List<(string Kind, string Name, string? File, long? Line)>();
        foreach (var id in ids.Where(id => (depth[id] <= 4 || depth[id] <= 6 && CallerCount(id) <= 2) && !net.InTests(id) && !skip.Contains(id)).OrderBy(id => depth[id]).ThenBy(id => net.Name(id), StringComparer.Ordinal))
        {
            // A check is said as a check, the handler is the action itself; what they call in a library is still a step.
            if (!checks.Contains(id) && !starts.Contains(id) && Step(net.Name(id)) is { } kind) { steps.Add((kind, net.Name(id), net.Nodes[id].File, net.Nodes[id].Line)); continue; }
            // A library's method, unless the method that calls it is a step itself (PasswordHasher.Hash wraps HashPassword).
            foreach (var l in net.From(id, "calls").Where(l => !net.Nodes.ContainsKey(l.Dst)).OrderBy(l => l.Line))
                if (Step(ExternalName(l.Dst)) is { } outer) steps.Add((outer, $"{ExternalName(l.Dst)} in {net.Name(id)}", l.File, l.Line));
        }
        // Where no table is known, the methods the handler hands the work to (a step above is said there).
        if (writes.Count == 0)
        {
            var work = ids.Where(id => depth[id] == 1 && !checks.Contains(id) && !skip.Contains(id) && net.Nodes[id].Kind != "constructor" && !Short(net.Name(id)).EndsWith("Exception", StringComparison.Ordinal)
                && !steps.Any(x => x.Name == net.Name(id))).ToList();
            if (work.Count > 0) text.Add($"It hands the work to {Some(work.Select(id => net.Name(id)), 3)}.");
            UpTo(work, "does", id => new Item("does", net.Name(id), net.Nodes[id].File, net.Nodes[id].Line));
        }
        var writers = writes.Select(w => w.Src).Distinct().OrderBy(w => depth.TryGetValue(w, out var d) ? d : 100 + procs.GetValueOrDefault(w)).ThenBy(w => net.Name(w), StringComparer.Ordinal).ToList();
        UpTo(writers.Where(w => !starts.Contains(w) && !procs.ContainsKey(w)), "changes", w =>
        {
            var ops = writes.Where(x => x.Src == w).Select(x => OpWord(x.Attr("op"))).Distinct().ToList();
            return new Item(ops.Count == 1 && ops[0] != "marks rows as deleted in" ? OpShort(ops[0]) : "changes", net.Name(w) + (Far(w) ? $", {depth[w]} calls in" : ""), net.Nodes[w].File, net.Nodes[w].Line);
        });
        // Each table on its own line.
        var tableOps = new SortedDictionary<string, SortedSet<string>>(StringComparer.Ordinal);
        foreach (var w in writes) { if (!tableOps.TryGetValue(w.Dst, out var set)) tableOps[w.Dst] = set = new(StringComparer.Ordinal); set.Add(OpShort(OpWord(w.Attr("op")))); }
        foreach (var w in undoWrites) { if (!tableOps.TryGetValue(w.Dst, out var set)) tableOps[w.Dst] = set = new(StringComparer.Ordinal); set.Add($"{OpShort(OpWord(w.Attr("op")))} if a step fails"); }
        foreach (var r in reads) if (!tableOps.ContainsKey(r.Dst)) tableOps[r.Dst] = new(StringComparer.Ordinal) { "reads" };
        // The class the code names it by, when not the table's own name: AspNetUsers (ApplicationUser).
        string Mapped(string t)
        {
            static HashSet<string> Forms(string x)
            {
                var b = Regex.Replace(x.ToLowerInvariant(), "[^a-z0-9]", "");
                return [b, Regex.Replace(b, "s$", ""), Regex.Replace(b, "es$", ""), Regex.Replace(b, "ies$", "y")];
            }
            var classes = net.To(t, "maps_to").Select(l => Short(net.Name(l.Src))).Where(c => !Forms(c).Overlaps(Forms(net.Name(t)))).Distinct().Order(StringComparer.Ordinal).ToList();
            return classes.Count is > 0 and <= 2 ? $" ({List(classes)})" : "";
        }
        // A table it only reads: by what, nearest the handler first (Users: reads in UserRepository.GetByEmailAsync).
        string ReadBy(string t)
        {
            var by = reads.Where(l => l.Dst == t && !starts.Contains(l.Src) && depth.ContainsKey(l.Src)).OrderBy(l => depth[l.Src]).ThenBy(l => net.Name(l.Src), StringComparer.Ordinal).Select(l => net.Name(l.Src)).Distinct().ToList();
            return by.Count == 0 ? "" : $" in {List([.. by.Take(2), .. by.Count > 2 ? [$"{by.Count - 2} more"] : Array.Empty<string>()])}";
        }
        // An operation known only from a repository method's name is marked so: deletes (by name).
        string Marked(string t, string op)
        {
            var of = op == "reads" ? reads.Where(l => l.Dst == t).ToList() : writes.Where(w => w.Dst == t && OpShort(OpWord(w.Attr("op"))) == op).ToList();
            return of.Count > 0 && of.All(l => ByName(l) != null) ? " (by name)" : "";
        }
        // Cited where this work does it: the change nearest the handler, else the nearest read. Where the table is
        // declared is what `brief <table>` cites.
        (string? File, long? Line) Cite(string t)
        {
            Link? Near(IEnumerable<Link> ls) => ls.Where(l => l.Dst == t && l.File != null)
                .OrderBy(l => depth.TryGetValue(l.Src, out var d) ? d : 99).ThenBy(l => l.File, StringComparer.Ordinal).ThenBy(l => l.Line).FirstOrDefault();
            var at = Near(writes) ?? Near(undoWrites) ?? Near(reads);
            return at != null ? (at.File, at.Line) : (net.Nodes.GetValueOrDefault(t)?.File, net.Nodes.GetValueOrDefault(t)?.Line);
        }
        UpTo(tableOps.Keys.OrderBy(t => net.Name(t), StringComparer.Ordinal), "table", t => { var (file, line) = Cite(t); return new Item("table", $"{net.Name(t)}{Mapped(t)}: {string.Join(", ", tableOps[t].Select(op => op + Marked(t, op)))}{(tableOps[t].Count == 1 && tableOps[t].Contains("reads") ? ReadBy(t) : "")}", file, line); });

        // Rows the database deletes with a deleted row (ON DELETE CASCADE), followed down, and links it empties.
        // The table the action is about first (Deleting an order: Orders), then those deleted nearest the handler: their rows come first in a cut list.
        static string[] Forms(string x) { var b = Regex.Replace(x.ToLowerInvariant(), "[^a-z0-9]", ""); return [b, Regex.Replace(b, "s$", ""), Regex.Replace(b, "es$", ""), Regex.Replace(b, "ies$", "y")]; }
        var subject = Forms(Regex.Match(title, @"^\w+ing (?:an? |the )?(.+)$").Groups[1].Value);
        int About(string t) => Forms(Short(net.Name(t))).Any(subject.Contains) ? 0 : 1;
        int Nearest(string t) => writes.Where(w => w.Dst == t && depth.ContainsKey(w.Src)).Select(w => depth[w.Src]).DefaultIfEmpty(99).Min();
        var deleted = tableOps.Where(t => t.Value.Contains("deletes")).Select(t => t.Key).OrderBy(About).ThenBy(Nearest).ThenBy(t => net.Name(t), StringComparer.Ordinal).ToList();
        var cascade = new List<(Link E, string Parent)>();
        var gone = new HashSet<string>(deleted, StringComparer.Ordinal);
        var cascadeLevel = deleted;
        for (var d = 0; d < 3 && cascadeLevel.Count > 0; d++)
        {
            var next = new List<string>();
            foreach (var t in cascadeLevel)
                foreach (var e in net.To(t, "relates_to").OrderBy(e => net.Name(e.Src), StringComparer.Ordinal))
                {
                    var how = e.Attr("on_delete");
                    if (how is not ("Cascade" or "SetNull") || !gone.Add(e.Src)) continue;
                    cascade.Add((e, t));
                    if (how == "Cascade") next.Add(e.Src);
                }
            cascadeLevel = next;
        }
        var removed = cascade.Where(x => x.E.Attr("on_delete") == "Cascade").ToList();
        var emptied = cascade.Where(x => x.E.Attr("on_delete") == "SetNull").ToList();
        if (removed.Count > 0)
            text.Add($"With {(deleted.Count == 1 ? "each deleted row" : "the deleted rows")}, the database also deletes the rows that belong to {(deleted.Count == 1 ? "it" : "them")} in {Tables(removed.Select(x => net.Name(x.E.Src)))}" +
                     (emptied.Count > 0 ? $", and empties the link to {(deleted.Count == 1 ? "it" : "them")} in {Tables(emptied.Select(x => net.Name(x.E.Src))).Replace("the table ", "")}" : "") + ".");
        else if (emptied.Count > 0) text.Add($"The database empties the link to the deleted {(deleted.Count == 1 ? "row" : "rows")} in {Tables(emptied.Select(x => net.Name(x.E.Src)))}.");
        UpTo(cascade, "cascade", x => new Item(x.E.Attr("on_delete") == "Cascade" ? "cascade" : "set null",
            $"{net.Name(x.E.Src)}{(x.E.Attr("on_delete") == "Cascade" ? ": deleted with" : $".{x.E.Attr("property")}: emptied when deleting")} {net.Name(x.Parent)}", x.E.File, x.E.Line));

        // Triggers on a changed table: the database runs them with the change, and they change tables of their own.
        var changed = new Dictionary<string, SortedSet<string>>(tableOps, StringComparer.Ordinal);
        foreach (var x in removed) changed.TryAdd(x.E.Src, new(StringComparer.Ordinal) { "deletes" });
        var fired = new List<(string Trigger, string On, List<Link> Writes, Link W)>();
        foreach (var (t, ops) in changed)
        {
            if (ops.Count == 1 && ops.Contains("reads")) continue;
            foreach (var w in net.To(t, "watches_table"))
            {
                var events = w.Attr("events") is { } ev ? JsonSerializer.Deserialize<List<string>>(ev) ?? [] : [];
                if (events.Count > 0 && !ops.Any(o => o == "writes" || events.Contains(o switch { "adds" => "insert", "deletes" => "delete", _ => "update" }))) continue;
                var did = new[] { w.Src }.Concat(net.From(w.Src, "calls_procedure").Select(l => l.Dst)).SelectMany(id => net.From(id, "writes_table")).Where(Bound).ToList();
                fired.Add((w.Src, t, did, w));
            }
        }
        if (fired.Count > 0)
        {
            var also = fired.SelectMany(f => f.Writes.Select(e => net.Name(e.Dst))).Distinct().ToList();
            var names = fired.Select(f => net.Name(f.Trigger)).Distinct().ToList();
            text.Add($"The database also runs {(names.Count == 1 ? $"the trigger {names[0]}" : $"the triggers {Some(names, 3)}")} on {Tables(fired.Select(f => net.Name(f.On)).Distinct())}{(also.Count > 0 ? $", which change{(names.Count == 1 ? "s" : "")} {Tables(also)}" : "")}.");
        }
        UpTo(fired, "trigger", f => new Item("trigger", $"{net.Name(f.Trigger)}: runs with changes to {net.Name(f.On)}{(f.Writes.Count > 0 ? ", " + string.Join(", ", f.Writes.Select(e => $"{OpWord(e.Attr("op")).Split(' ')[0]} {net.Name(e.Dst)}").Distinct()) : "")}",
            net.Nodes.GetValueOrDefault(f.Trigger)?.File, net.Nodes.GetValueOrDefault(f.Trigger)?.Line));

        // Settings read where the work is done: by the handler, what it calls, one call further, and what changes tables.
        bool FewSettings(string id) => net.From(id, "reads_config", "binds_config").Select(l => l.Dst).Distinct().Count() <= 2;
        var near = starts.Concat(ids.Where(id => depth[id] == 1 || depth[id] == 2 && (CallerCount(id) < BriefShared || FewSettings(id)))).Concat(writers).Distinct().ToList();
        var settings = near.SelectMany(id => net.From(id, "reads_config", "binds_config").Select(e => (Who: id, E: e))).DistinctBy(s => s.E.Dst).ToList();
        if (settings.Count > 0)
        {
            var who = settings.Select(s => s.Who).Distinct().ToList();
            text.Add($"{(who.Count == 1 && !starts.Contains(who[0]) ? net.Name(who[0]) : "It")} also reads the setting{(settings.Count == 1 ? "" : "s")} {Some(settings.Select(s => net.Name(s.E.Dst)), 4)}.");
        }
        UpTo(settings, "setting", s => new Item("setting", net.Name(s.E.Dst), s.E.File, s.E.Line));

        // Messages it publishes near the work (not shared code every request runs), and what in the repository handles them.
        // Deeper code counts when little else calls it: the handler of a domain event this work raises.
        var publishers = starts.Concat(ids.Where(id => depth[id] <= 2 && CallerCount(id) < BriefShared || depth[id] <= 4 && CallerCount(id) <= 2)).Concat(writers).ToHashSet(StringComparer.Ordinal);
        var sent = users.Where(publishers.Contains).ToList();
        bool Generic(string message) => net.Name(message).Contains('<');
        // A generic message (EntityDeletedEvent<T>) counts from shared code too: it is said only for the rows this work changes.
        var published = sent.SelectMany(id => net.From(id, "publishes")).Where(l => !(net.Nodes.TryGetValue(l.Dst, out var q) && q.Kind == "queue" && sent.SelectMany(u => net.From(u, "publishes")).Any(o => o.Dst != l.Dst)))
            .Concat(users.Where(u => !publishers.Contains(u)).SelectMany(id => net.From(id, "publishes")).Where(l => Generic(l.Dst)))
            .DistinctBy(l => l.Dst).OrderBy(l => net.Name(l.Dst), StringComparer.Ordinal).ToList();
        // A message of generic code (EntityDeletedEvent<T>) is said for the rows this work changes in that way:
        // EntityDeletedEvent<Customer>, with the handlers of that one. Nothing is said of handlers it may have through generic code.
        // The main rows: those changed nearest the handler.
        var nearest = writes.Where(w => depth.ContainsKey(w.Src)).Select(w => depth[w.Src]).DefaultIfEmpty(0).Min();
        var mainTables = writes.Where(w => depth.TryGetValue(w.Src, out var d) && d == nearest).Select(w => w.Dst).ToHashSet(StringComparer.Ordinal);
        List<string> RowsChanged(string stem)
        {
            // EntityDeletedEvent, EntityInsertedEvent, EntityUpdatedEvent: a message about rows; EntityTokensAddedEvent is not.
            var how = Regex.IsMatch(stem, "(Delet|Remov)ed") ? "delet" : Regex.IsMatch(stem, "(Insert|Creat|Add)ed") && !stem.Contains("Token", StringComparison.Ordinal) ? "adds" : Regex.IsMatch(stem, "(Updat|Chang|Modifi)ed") ? "changes" : null;
            if (how == null) return [];
            return tableOps.Where(t => mainTables.Contains(t.Key) && t.Value.Any(op => op != "reads" && (op.Contains(how, StringComparison.Ordinal) || how == "delet" && op.Contains("deleted", StringComparison.Ordinal))))
                .SelectMany(t => net.To(t.Key, "maps_to").Select(l => Short(net.Name(l.Src))).DefaultIfEmpty(net.Name(t.Key))).Distinct().OrderBy(r => r, StringComparer.Ordinal).ToList();
        }
        List<string> HandlersOf(string message, string? said = null)
        {
            var copies = net.Nodes.TryGetValue(message, out var m) ? net.Nodes.Values.Where(n => n.Id == message || n.Kind == m.Kind && Short(n.Name) == Short(m.Name)).Select(n => n.Id).ToList() : [message];
            var all = copies.SelectMany(c => net.To(c, "consumes", "handles_event")).Select(l => l.Src).Where(s => !net.InTests(s)).Distinct().OrderBy(s => net.Name(s), StringComparer.Ordinal).ToList();
            return said == null ? all : all.Where(h => net.Name(h).Contains(said, StringComparison.Ordinal)).ToList();
        }
        var messages = published.SelectMany(p => Generic(p.Dst)
            ? RowsChanged(Short(net.Name(p.Dst)).Split('<')[0]).Select(r => (Link: p, Name: $"{Short(net.Name(p.Dst)).Split('<')[0]}<{r}>", Handlers: HandlersOf(p.Dst, $"{Short(net.Name(p.Dst)).Split('<')[0]}<{r}>"), Sure: false))
            : [(Link: p, Name: Short(net.Name(p.Dst)), Handlers: HandlersOf(p.Dst), Sure: true)]).ToList();
        if (messages.Count > 0)
        {
            var names = messages.Select(x => x.Name).ToList();
            var handlers = messages.SelectMany(x => x.Handlers).Distinct().ToList();
            var what = names.Count == 1 ? "the message" : "the messages";
            text.Add(handlers.Count > 0 ? $"It publishes {what} {Some(names, 3)}, which {List(handlers.Take(3).Select(h => $"{net.Name(h)} in {net.Project(h)}"))}{(handlers.Count > 3 ? $" and {handlers.Count - 3} more" : "")} handle{(handlers.Count == 1 ? "s" : "")}."
                : messages.All(x => x.Sure) ? $"It publishes {what} {Some(names, 3)}; nothing in this repository handles {(names.Count == 1 ? "it" : "them")}."
                : $"It publishes {what} {Some(names, 3)}.");
        }
        foreach (var x in messages)
        {
            items.Add(new Item("publishes", x.Name, x.Link.File, x.Link.Line));
            UpTo(x.Handlers, "handled", h => new Item("handled", $"{net.Name(h)} in {net.Project(h)}", net.Nodes[h].File, net.Nodes[h].Line));
        }
        // Events the work emits inside the process (a MediatR notification, an event aggregator's PublishEvent), and what handles them.
        var emitted = ids.Where(id => publishers.Contains(id) && beforeEvents.Contains(id))
            .SelectMany(id => net.From(id, "calls").Where(l => l.Attr("event") != null && !net.InTests(l.Dst)))
            .GroupBy(l => l.Attr("event")!).OrderBy(g => g.Key, StringComparer.Ordinal).ToList();
        if (emitted.Count > 0)
        {
            // HistoryService.Handle(MoviesDeletedEvent): the event is said already.
            string Heard(string h) => emitted.Aggregate(net.Name(h), (name, g) => name.Replace($"({g.Key})", "", StringComparison.Ordinal));
            var heard = emitted.SelectMany(g => g.Select(l => l.Dst)).Distinct().OrderBy(Heard, StringComparer.Ordinal).ToList();
            text.Add($"It emits the event{(emitted.Count == 1 ? "" : "s")} {Some(emitted.Select(g => g.Key), 3)}, which {Some(heard.Select(Heard), 3)} handle{(heard.Count == 1 ? "s" : "")}.");
            foreach (var g in emitted)
            {
                items.Add(new Item("emits", g.Key, g.First().File, g.First().Line));
                UpTo(g.Select(l => l.Dst).Distinct().OrderBy(Heard, StringComparer.Ordinal).ToList(), "handled", h => new Item("handled", Heard(h), net.Nodes[h].File, net.Nodes[h].Line));
            }
        }
        // Commands it queues (Radarr's Push<RefreshMovieCommand>): what runs them later.
        var queuedHere = ids.Where(id => publishers.Contains(id) && beforeEvents.Contains(id))
            .SelectMany(id => net.From(id, "calls").Where(l => l.Attr("queued") != null && !net.InTests(l.Dst)))
            .GroupBy(l => l.Attr("queued")!).OrderBy(g => g.Key, StringComparer.Ordinal).ToList();
        if (queuedHere.Count > 0)
        {
            var runners = queuedHere.SelectMany(g => g.Select(l => l.Dst)).Distinct().OrderBy(h => net.Name(h), StringComparer.Ordinal).ToList();
            text.Add($"It queues the command{(queuedHere.Count == 1 ? "" : "s")} {Some(queuedHere.Select(g => g.Key), 3)}, which {Some(runners.Select(h => net.Name(h)), 3)} {(runners.Count == 1 ? "runs" : "run")} later.");
            foreach (var g in queuedHere)
            {
                items.Add(new Item("job", g.Key, g.First().File, g.First().Line));
                UpTo(g.Select(l => l.Dst).Distinct().ToList(), "runs", h => new Item("runs", net.Name(h), net.Nodes[h].File, net.Nodes[h].Line));
            }
        }
        // Work started and not waited for (Task.Run(StartProcessingRefreshQueue)): not this work's, said apart.
        var letGo = ids.Where(beforeEvents.Contains).OrderBy(id => depth[id])
            .SelectMany(id => net.From(id, "calls").Concat(net.From(id, "references")).Concat(net.From(id, "creates")))
            .Where(l => l.Attr("background") != null && !net.InTests(l.Dst) && net.Nodes.TryGetValue(l.Dst, out var n) && n.Kind != "external")
            .OrderBy(l => depth[l.Src]).ThenBy(l => l.File, StringComparer.Ordinal).ThenBy(l => l.Line).DistinctBy(l => l.Dst).ToList();
        if (letGo.Count > 0)
        {
            var starters = letGo.GroupBy(l => l.Src).Select(g => $"{net.Name(g.Key)} starts {Some(g.Select(l => net.Name(l.Dst)), 2)} ({Some(g.Select(l => l.Attr("background")!).Distinct(), 2)})").ToList();
            text.Add($"Some work runs in the background, and nothing here waits for it: {Some(starters, 2)}. What that changes is not in this answer (contexus brief {net.Name(letGo[0].Dst)} gives it).");
            UpTo(letGo, "later", l => new Item("later", $"{net.Name(l.Dst)}, started by {net.Name(l.Src)} ({l.Attr("background")})", l.File, l.Line));
        }
        // What the handlers change in turn: their tables, through what they call (an interface's implementations too).
        var after = messages.SelectMany(x => x.Handlers.Where(h => !ids.Contains(h)).SelectMany(h => HandlerWrites(h).Select(w => (H: h, Message: x.Name, W: w)))).DistinctBy(x => (x.H, x.W.Dst, OpWord(x.W.Attr("op")))).ToList();
        var byHandler = after.Select(x => x.H).Distinct().ToList();
        foreach (var h in byHandler.Take(3))
        {
            var ops = new Dictionary<string, SortedSet<string>>(StringComparer.Ordinal);
            foreach (var x in after.Where(x => x.H == h)) { var word = OpWord(x.W.Attr("op")); if (!ops.TryGetValue(word, out var set)) ops[word] = set = new(StringComparer.Ordinal); set.Add(net.Name(x.W.Dst)); }
            var said = new[] { "deletes rows from", "marks rows as deleted in", "adds rows to", "changes rows in", "writes to" }.Where(ops.ContainsKey).Select(w => $"{w} {Tables(ops[w])}").ToList();
            text.Add($"On {Some(after.Where(x => x.H == h).Select(x => x.Message).Distinct().ToList(), 2)}, {net.Name(h)} {(said.Count <= 2 ? string.Join(", and ", said) : $"{string.Join(", ", said.Take(said.Count - 1))}, and {said[^1]}")}.");
        }
        if (byHandler.Count > 3) text.Add($"{byHandler.Count - 3} more handlers change tables too.");
        UpTo(after.OrderBy(x => byHandler.IndexOf(x.H)).ThenBy(x => x.W.File, StringComparer.Ordinal).ThenBy(x => x.W.Line).ToList(), "then",
             x => new Item("then", $"{net.Name(x.H)}: {OpWord(x.W.Attr("op")).Split(' ')[0]} {net.Name(x.W.Dst)}", x.W.File, x.W.Line));
        // A handler's own work, up to 4 calls in, not through code much else calls; a call to an interface runs its implementations.
        List<Link> HandlerWrites(string h)
        {
            var seen = new Dictionary<string, int>(StringComparer.Ordinal) { [h] = 0 };
            var queue = new Queue<string>([h]);
            while (queue.Count > 0)
            {
                var id = queue.Dequeue();
                var d = seen[id];
                if (d >= 4 || id != h && CallerCount(id) >= BriefShared) continue;
                foreach (var to in net.From(id, "calls", "creates").Select(l => l.Dst).Where(net.Nodes.ContainsKey).ToList())
                    foreach (var run in net.To(to, "implements", "overrides").Select(l => l.Src).Where(s => !net.InTests(s)).Prepend(to))
                        if (seen.TryAdd(run, d + 1)) queue.Enqueue(run);
            }
            return seen.Keys.SelectMany(id => net.From(id, "writes_table")).Where(w => !net.InTests(w.Src) && Bound(w)).ToList();
        }

        // Libraries that reach outside: mail, queues of background work, and other services (payments, storage).
        // Nearest the handler first, calls before the option objects they take: a branch further in may not run.
        var reached = users.SelectMany(id => net.From(id, "calls", "creates").Select(l => (Link: l, Kind: OutsideKind(l.Dst)))).Where(x => x.Kind != null)
            .DistinctBy(x => (x.Link.Src, x.Link.Dst)).OrderBy(x => depth.TryGetValue(x.Link.Src, out var d) ? d : 99).ThenBy(x => x.Link.Rel == "calls" ? 0 : 1)
            .ThenBy(x => x.Link.Dst, StringComparer.Ordinal).ToList();
        List<string> Libraries(string kind) => reached.Where(x => x.Kind!.Value.Kind == kind).Select(x => x.Kind!.Value.Library).Distinct().OrderBy(x => x, StringComparer.Ordinal).ToList();
        var (mail, queue, services) = (Libraries("mail"), Libraries("queue"), Libraries("service"));
        // A call made in code other mail goes through too (EmailSender.SendAsync) is named with the method of this work
        // that calls it (AccountService.SendConfirmationAsync).
        string? LeadsTo(string id)
        {
            if (!depth.TryGetValue(id, out var d) || d == 0 || CallerCount(id) < 2) return null;
            var up = net.Callers(id).Select(c => c.Call.Src).Where(s => depth.TryGetValue(s, out var e) && e == d - 1).Distinct().Order(StringComparer.Ordinal).FirstOrDefault();
            return up != null && !starts.Contains(up) ? up : null;
        }
        // The handler itself is not named again.
        string By(string kind) => reached.Where(x => x.Kind!.Value.Kind == kind).Select(x => LeadsTo(x.Link.Src) ?? x.Link.Src).Where(id => !starts.Contains(id)).Select(id => net.Name(id))
            .Distinct().Order(StringComparer.Ordinal).ToList() is { Count: > 0 } fns ? $" ({Some(fns, 2)})" : "";
        var reaching = new List<string>();
        if (mail.Count > 0) reaching.Add($"sends email with {Some(mail, 3)}{By("mail")}");
        if (queue.Count > 0) reaching.Add($"queues work with {Some(queue, 3)}{By("queue")}");
        if (services.Count > 0) reaching.Add($"calls the outside service{(services.Count == 1 ? "" : "s")} {Some(services, 3)}");
        if (reaching.Count > 0) text.Add($"It {List(reaching)}.");
        // The calls that act (send, enqueue, publish, upload, charge), one per library and caller; else the library's first.
        static bool Acts(string id) => Regex.IsMatch(ExternalName(id), @"\.(Send|Enqueue|Schedule|Publish|BasicPublish|Produce|Upload|Put|Charge|Delete|Execute|Trigger|Post|AddOrUpdate)\w*$");
        var shown = reached.GroupBy(x => x.Kind!.Value.Library).SelectMany(g => g.Any(x => x.Link.Rel == "calls" && Acts(x.Link.Dst)) ? g.Where(x => x.Link.Rel == "calls" && Acts(x.Link.Dst)) : g.Take(1))
            .DistinctBy(x => (x.Link.Src, x.Kind!.Value.Library)).ToList();
        UpTo(shown, "service", x => new Item(x.Kind!.Value.Kind, $"{ExternalName(x.Link.Dst)} in {net.Name(x.Link.Src)}{(LeadsTo(x.Link.Src) is { } from ? $", from {net.Name(from)}" : "")}", x.Link.File, x.Link.Line));

        var stepKinds = steps.GroupBy(x => x.Kind).OrderBy(g => Array.IndexOf(StepOrder, g.Key)).ToList();
        if (stepKinds.Count > 0)
            text.Add($"Along the way it {List(stepKinds.Select(g => $"{StepWords[g.Key]} ({Some(g.Select(x => x.Name.Split(" in ")[0]).Distinct(), 2)})"))}.");
        UpTo(stepKinds.SelectMany(g => g.DistinctBy(x => x.Name.Split(" in ")[0]).Take(3)), "step", x => new Item(x.Kind, x.Name, x.File, x.Line));

        // Requests to other services: answered in this repository (another project), or outside it.
        var calls = users.SelectMany(id => net.From(id, "calls_http")).Where(l => l.Attr("test") == null).DistinctBy(l => l.Attr("text") ?? l.Dst).ToList();
        var inside = new List<(Link Call, string By)>();
        var outside = new List<Link>();
        foreach (var c in calls)
        {
            var answered = net.To(c.Dst, "serves_http").Where(s => !net.InTests(s.Src)).ToList();
            if (answered.Count == 0 && net.Nodes.TryGetValue(c.Dst, out var call))
            {
                var scored = net.Nodes.Values.Where(n => n.Kind == "http_route").SelectMany(n => net.To(n.Id, "serves_http")).Where(s => !net.InTests(s.Src))
                    .Select(s => (S: s, Score: Routes.Match(call.Name, net.Nodes[s.Dst].Name, s.Attr("partial") == "True"))).Where(x => x.Score >= 0).ToList();
                if (scored.Count > 0) answered = scored.Where(x => x.Score == scored.Max(y => y.Score)).Select(x => x.S).ToList();
            }
            var other = answered.Where(s => net.ProjectId(s.Src) != net.ProjectId(c.Src)).ToList();
            if (other.Count > 0) inside.Add((c, $"{net.Name(Net.Handler(other[0]))} in {net.Project(other[0].Src)}"));
            else if (answered.Count == 0) outside.Add(c);
        }
        foreach (var (c, by) in inside.Take(3)) text.Add($"It calls {c.Attr("text") ?? net.Name(c.Dst)}, which {by} answers.");
        if (inside.Count > 3) text.Add($"It calls {inside.Count - 3} more routes of other projects here.");
        UpTo(inside, "calls", x => new Item("calls", $"{x.Call.Attr("text") ?? net.Name(x.Call.Dst)} (answered by {x.By})", x.Call.File, x.Call.Line));
        var outNames = outside.Select(l => l.Attr("text") ?? net.Name(l.Dst)).Distinct().ToList();
        var somewhere = outNames.Where(n => Regex.IsMatch(n, @"^\S+ \{\}")).ToList();
        var elsewhere = outNames.Except(somewhere).ToList();
        if (elsewhere.Count > 0) text.Add($"It calls {Some(elsewhere, 2)} outside this repository.");
        if (somewhere.Count > 0) text.Add($"It also calls {Some(somewhere, 2)}: the start of {(somewhere.Count == 1 ? "that address" : "those addresses")} is only known when it runs.");
        UpTo(outside, "calls", l => new Item("calls", l.Attr("text") ?? net.Name(l.Dst), l.File, l.Line));
        var grpc = users.SelectMany(id => net.From(id, "calls_grpc")).DistinctBy(l => l.Dst).ToList();
        if (grpc.Count > 0) text.Add($"It calls the gRPC method{(grpc.Count == 1 ? "" : "s")} {Some(grpc.Select(l => net.Name(l.Dst)), 3)}.");
        UpTo(grpc, "grpc", l => new Item("grpc", net.Name(l.Dst), l.File, l.Line));

        // The cache it uses, and the views it shows.
        var cache = users.SelectMany(id => net.From(id, "reads_cache", "writes_cache")).DistinctBy(l => (l.Rel, l.Dst)).ToList();
        if (cache.Count > 0) text.Add($"It {(cache.Any(l => l.Rel == "writes_cache") ? "keeps" : "reads")} the cache key{(cache.Select(l => l.Dst).Distinct().Count() == 1 ? "" : "s")} {Some(cache.Select(l => net.Name(l.Dst)).Distinct(), 3)}.");
        UpTo(cache, "cache", l => new Item("cache", $"{net.Name(l.Dst)}: {(l.Rel == "writes_cache" ? "writes" : "reads")}", l.File, l.Line));
        var views = starts.SelectMany(id => net.From(id, "renders")).DistinctBy(l => l.Dst).ToList();
        if (views.Count > 0) text.Add($"It shows {(views.Count == 1 ? "the view" : "the views")} {Some(views.Select(l => net.Name(l.Dst)), 3)}.");
        UpTo(views, "view", l => new Item("view", net.Name(l.Dst), net.Nodes.GetValueOrDefault(l.Dst)?.File ?? l.File, net.Nodes.GetValueOrDefault(l.Dst)?.File != null ? net.Nodes[l.Dst].Line : l.Line));

        // Other ways to the same change: code outside this route that runs its work or a method that changes a table. A
        // method many places call (a service every page uses) is left out: what calls it is not another way to this change.
        // Only code that does something: an error helper the handler calls is shared, but does nothing the store records.
        var working = ids.Where(id => leads.Contains(id) || net.From(id, WorkRels).Any()).ToHashSet(StringComparer.Ordinal);
        for (var grew = true; grew;)
        {
            grew = false;
            foreach (var id in ids) if (!working.Contains(id) && net.From(id, "calls").Any(l => working.Contains(l.Dst))) grew = working.Add(id) || grew;
        }
        var alsoCalls = new List<Link>();
        foreach (var w in writers.Concat(ids.Where(id => depth[id] == 1 && working.Contains(id))).Distinct().Where(w => w != target.Id && !procs.ContainsKey(w)))
        {
            // Logging is not work two places share: IAppLogger<T>.LogInformation.
            if (Regex.IsMatch(Bare(net.Name(w)), @"Logger(<[^>]*>)?\.\w+$|\.Log(Information|Warning|Error|Debug|Trace|Critical)?$")) continue;
            // Called, not named: the method that maps routes names its handlers without running them.
            var callers = net.Callers(w).Select(c => c.Call).Where(call => call.Rel == "calls" && !depth.ContainsKey(call.Src) && !net.InTests(call.Src) && net.Nodes.TryGetValue(call.Src, out var by) && by.Kind is "method" or "constructor").ToList();
            if (callers.Select(l => l.Src).Distinct().Count() > AlsoMost) continue;
            foreach (var call in callers) if (alsoCalls.All(a => a.Src != call.Src)) alsoCalls.Add(call);
        }
        if (alsoCalls.Count > 0)
        {
            var by = alsoCalls.Select(l => Show(l.Src)).Distinct().ToList();
            var names = by.Count <= 2 ? List(by) : $"{by[0]} and {by.Count - 1} more";
            text.Add(alsoCalls.Select(l => l.Dst).Distinct().Count() == 1 ? $"{net.Name(alsoCalls[0].Dst)} is also called by {names}." : $"Part of this work also runs from {names}.");
        }
        UpTo(alsoCalls, "also", l => new Item("also", $"{Show(l.Src)}: runs {Bare(net.Name(l.Dst))}", l.File, l.Line));

        // What the reader could not work out on this path: code the compiler could not resolve inside one of its methods, an
        // HTTP call's address, a message's type. Said, as this answer may miss what it leads to; a value left out as a secret is not unknown.
        var spans = new Dictionary<string, (string File, long Start, long End)>(StringComparer.Ordinal);
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT id, file, line_start, line_end FROM entities WHERE id = $id AND file IS NOT NULL AND line_start IS NOT NULL";
            var p = cmd.Parameters.Add("$id", Microsoft.Data.Sqlite.SqliteType.Text);
            foreach (var id in ids.Where(id => !net.InTests(id)))
            {
                p.Value = id;
                using var r = cmd.ExecuteReader();
                if (r.Read()) spans[id] = (r.GetString(1), r.GetInt64(2), r.IsDBNull(3) ? r.GetInt64(2) : r.GetInt64(3));
            }
        }
        var lost = new List<(string Reason, string? File, long? Line, string In)>();
        using (var cmd = db.CreateCommand())
        {
            cmd.CommandText = "SELECT entity, reason, file, line FROM gaps WHERE reason NOT LIKE 'value left out%'";
            using var r = cmd.ExecuteReader();
            var byFile = spans.GroupBy(x => x.Value.File).ToDictionary(g => g.Key, g => g.ToList(), StringComparer.Ordinal);
            while (r.Read())
            {
                var (entity, reason, file, line) = (r.IsDBNull(0) ? null : r.GetString(0), r.GetString(1), r.IsDBNull(2) ? null : r.GetString(2), r.IsDBNull(3) ? (long?)null : r.GetInt64(3));
                var on = entity != null && spans.ContainsKey(entity) ? entity
                    : file != null && line != null && byFile.TryGetValue(file, out var here) ? here.Where(x => x.Value.Start <= line && line <= x.Value.End).OrderBy(x => x.Value.End - x.Value.Start).Select(x => x.Key).FirstOrDefault() : null;
                if (on != null) lost.Add((reason, file, line, on));
            }
        }
        lost = lost.DistinctBy(g => (g.Reason, g.File, g.Line)).OrderBy(g => g.File, StringComparer.Ordinal).ThenBy(g => g.Line).ToList();
        if (lost.Count > 0)
        {
            var kinds = lost.GroupBy(g => g.Reason).Select(g => g.Key + (g.Count() > 1 ? $" ({g.Count()})" : "")).ToList();
            text.Add($"Left open on this path: {List(kinds)}. What {(lost.Count == 1 ? "it leads" : "they lead")} to is not in this answer.");
            UpTo(lost, "unknown", g => new Item("unknown", $"{g.Reason}, in {Show(g.In)}", g.File, g.Line));
        }

        return PrintBrief(db, folder, target, title, text, items, json, output);
    }

    /// <summary>
    /// What guards the routes: [Authorize] and [AllowAnonymous] on the method or its class, filters and rate limits
    /// written as attributes, and RequireAuthorization() and the like on a minimal API route or its group.
    /// </summary>
    static void Guarded(SqliteConnection db, Net net, List<Link> serves, bool changes, List<string> text, List<Item> items, bool quiet = false)
    {
        var found = new List<(string Text, string Level, string? File, long? Line)>();
        foreach (var s in serves)
        {
            var handler = Net.Handler(s);
            var holders = new List<(string Id, string Level)> { (handler, "method") };
            var type = net.To(handler, "has_member").Select(l => l.Src).FirstOrDefault();
            for (var i = 0; type != null && i < 6; i++)
            {
                holders.Add((type, "class"));
                type = net.From(type, "inherits").Select(l => l.Dst).FirstOrDefault(t => net.Nodes.TryGetValue(t, out var n) && n.Kind != "external");
            }
            foreach (var (id, level) in holders)
                foreach (var (attr, file, line) in Annotations(db, id))
                {
                    var name = attr.Split('(')[0].Split('<')[0].Trim();
                    if (name is "Authorize" or "AllowAnonymous" || BriefGuardName().IsMatch(name) && !Regex.IsMatch(name, "^(Route|Http\\w+|Produces\\w*|ApiController|Area|FromBody|FromQuery|FromRoute|Required)$"))
                        found.Add((attr, level, file, line));
                }
            if (s.Attr("checks") is { } guards && JsonSerializer.Deserialize<List<string>>(guards) is { } list)
                // An attribute on the lambda that answers the route ([Authorize(...)]) is the route's own, as on a method.
                found.AddRange(list.Select(g => g.StartsWith('[') && g.EndsWith(']') ? (g[1..^1], "method", s.File, s.Line) : (g, "route", s.File, s.Line)));
        }
        found = found.DistinctBy(f => (f.Text, f.Level)).ToList();
        // [AllowAnonymous] on the method, or .AllowAnonymous() on the route, opens what the class or the group closes.
        var open = found.Any(f => f.Text.StartsWith("AllowAnonymous", StringComparison.Ordinal) && f.Level is "method" or "route")
                   || found.Any(f => f.Text.StartsWith("AllowAnonymous", StringComparison.Ordinal)) && !found.Any(f => f.Level is "method" or "route" && f.Text.StartsWith("Authorize", StringComparison.Ordinal));
        var auth = found.Where(f => f.Text.StartsWith("Authorize", StringComparison.Ordinal) || f.Text.StartsWith("RequireAuthorization", StringComparison.Ordinal)).ToList();
        var others = found.Where(f => !auth.Contains(f) && !f.Text.StartsWith("AllowAnonymous", StringComparison.Ordinal)).Select(f => f.Text.Split('(')[0]).Distinct().ToList();
        // Nothing on the route says who may send it: the application's fallback policy (or an [Authorize] filter on every controller) does.
        var fallback = found.Count > 0 ? null : serves.FirstOrDefault(s => s.Attr("fallback_policy") != null);
        if (fallback != null && Regex.Match(fallback.Attr("fallback_at")!, @"^(.*):(\d+)$") is { Success: true } at)
        {
            var policy = fallback.Attr("fallback_policy")!;
            var by = fallback.Attr("fallback_by") == "filter" ? "the authorization filter on every controller" : "the application's fallback policy";
            text.Add(policy.StartsWith("RequireAuthenticatedUser", StringComparison.Ordinal) || policy == "[Authorize]"
                ? $"Only a signed-in user may send it: nothing on it says otherwise, so {by} applies ({policy})."
                : $"Nothing on it says who may send it, so {by} applies: {policy}.");
            items.Add(new Item("check", $"{(fallback.Attr("fallback_by") == "filter" ? "filter on every controller" : "fallback policy")}: {policy}", at.Groups[1].Value, long.Parse(at.Groups[2].Value)));
        }
        if (!quiet || found.Count > 0)
        {
            if (open) text.Add("Anyone may send it: it allows anonymous requests.");
            else if (auth.Count > 0)
            {
                var roles = auth.SelectMany(a => Regex.Matches(a.Text, @"Roles\s*=\s*""([^""]+)""").Select(m => m.Groups[1].Value.Split(',').Select(r => r.Trim()))).SelectMany(r => r).Distinct().ToList();
                var policies = auth.SelectMany(a => Regex.Matches(a.Text, @"Policy\s*=\s*""([^""]+)""|^(?:Authorize|RequireAuthorization)\(""([^""]+)""").Select(m => m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value)).Distinct().ToList();
                // [Authorize<ManageUsersRequirement>]: the requirement a generic attribute asks for.
                var needs = auth.Select(a => Regex.Match(a.Text, @"^Authorize<([^>]+)>")).Where(m => m.Success).Select(m => m.Groups[1].Value).Distinct().ToList();
                text.Add("Only a signed-in user may send it" + (roles.Count > 0 ? $", in the role {string.Join(" or ", roles)}" : "")
                    + (policies.Count > 0 ? $", meeting the {List(policies)} polic{(policies.Count == 1 ? "y" : "ies")}" : "")
                    + (needs.Count > 0 ? $"{(policies.Count > 0 ? " and" : ",")} the requirement{(needs.Count == 1 ? "" : "s")} {List(needs)}" : "") + ".");
            }
            if (others.Count > 0) text.Add($"Before it runs, {Some(others, 4)} {(others.Count == 1 ? "checks" : "check")} the request.");
            if (found.Count == 0 && changes && fallback == null) text.Add("The reader found no [Authorize] or other access check on it, nor a fallback policy or [Authorize] filter for the whole application.");
        }
        foreach (var f in found) items.Add(new Item("check", f.Level == "route" ? f.Text : $"[{f.Text}]{(f.Level == "class" ? " on the class" : "")}", f.File, f.Line));
    }

    /// <summary>A library call that reaches outside the application, by its assembly: MailKit sends email, Hangfire queues work.</summary>
    static (string Kind, string Library)? OutsideKind(string id)
    {
        var m = Regex.Match(id, @"^dotnet:(?:method|constructor|class):([^/]+)/");
        if (!m.Success) return null;
        var assembly = m.Groups[1].Value;
        // A library's own helpers (Quartz.Util.StringExtensions.IsNullOrWhiteSpace) do not reach outside.
        var name = id[(m.Length)..].Split('(')[0];
        var type = id.StartsWith("dotnet:class:", StringComparison.Ordinal) ? name : name[..Math.Max(0, name.LastIndexOf('.'))];
        if (Regex.IsMatch(type, @"(Extensions|Helpers?|Utils?|Utilities)(`\d+)?$|\.(Util|Utils|Internal)\.")) return null;
        foreach (var (prefix, kind, library) in OutsideLibraries)
            if (assembly == prefix || assembly.StartsWith(prefix + ".", StringComparison.Ordinal)) return (kind, library);
        return null;
    }

    static readonly (string Prefix, string Kind, string Library)[] OutsideLibraries =
    [
        ("MailKit", "mail", "MailKit"), ("System.Net.Mail", "mail", "System.Net.Mail"), ("SendGrid", "mail", "SendGrid"), ("FluentEmail", "mail", "FluentEmail"),
        ("Postmark", "mail", "Postmark"), ("AWSSDK.SimpleEmail", "mail", "Amazon SES"), ("AWSSDK.SimpleEmailV2", "mail", "Amazon SES"), ("Mailjet.Client", "mail", "Mailjet"),
        ("Hangfire.Core", "queue", "Hangfire"), ("Quartz", "queue", "Quartz"), ("Azure.Messaging.ServiceBus", "queue", "Azure Service Bus"), ("RabbitMQ.Client", "queue", "RabbitMQ"),
        ("Confluent.Kafka", "queue", "Kafka"), ("AWSSDK.SQS", "queue", "Amazon SQS"), ("Azure.Storage.Queues", "queue", "Azure Queue Storage"),
        ("Stripe.net", "service", "Stripe"), ("Braintree", "service", "Braintree"), ("Twilio", "service", "Twilio"), ("AWSSDK.S3", "service", "Amazon S3"),
        ("Azure.Storage.Blobs", "service", "Azure Blob Storage"), ("Google.Cloud.Storage", "service", "Google Cloud Storage"), ("FirebaseAdmin", "service", "Firebase"),
        ("Octokit", "service", "GitHub"), ("OpenAI", "service", "OpenAI"), ("Anthropic", "service", "Anthropic"), ("Azure.AI.OpenAI", "service", "Azure OpenAI"),
        ("Microsoft.Graph", "service", "Microsoft Graph"), ("Elastic.Clients.Elasticsearch", "service", "Elasticsearch"), ("NEST", "service", "Elasticsearch"),
        ("Algolia.Search", "service", "Algolia"), ("Meilisearch", "service", "Meilisearch"), ("Slack.NetStandard", "service", "Slack"), ("Discord.Net", "service", "Discord"),
        ("Minio", "service", "MinIO"), ("PayPalCheckoutSdk", "service", "PayPal"), ("Azure.Communication.Email", "mail", "Azure Communication Email"),
        ("Microsoft.Azure.NotificationHubs", "service", "Azure Notification Hubs"), ("CorePush", "service", "push notifications (CorePush)"), ("WebPush", "service", "Web Push"),
    ];

    /// <summary>MailKit/MailKit.MailTransport.SendAsync(...) is MailTransport.SendAsync.</summary>
    static readonly string[] StepOrder = ["sign-in", "token", "password", "audit", "push", "cache", "transaction"];
    static readonly Dictionary<string, string> StepWords = new(StringComparer.Ordinal)
    {
        ["sign-in"] = "signs the user in or out", ["token"] = "makes or revokes a token", ["password"] = "hashes or checks a password",
        ["audit"] = "writes to the audit trail", ["push"] = "pushes a notification to devices", ["cache"] = "clears cached data", ["transaction"] = "runs work in a transaction",
    };

    /// <summary>What kind of step a method is, from its name: JwtTokenGenerator.CreateToken makes a token.</summary>
    static string? Step(string name)
    {
        var parts = name.Split('(')[0].Split('<')[0].Split('.');
        var (m, cls) = (parts[^1], parts.Length > 1 ? parts[^2] : "");
        // A constructor makes the object; it is not the step: PushUpdateRequestModel.PushUpdateRequestModel.
        if (m == cls) return null;
        const RegexOptions I = RegexOptions.IgnoreCase;
        if (Regex.IsMatch(m, @"^(Password|External|Refresh)?Sign(In|Out)(Async)?$|^SignIn\w*Async$|^(Issue|Clear)Cookies?$|^(Issue|Set|Clear|Append)\w*(Auth|Session|Login|Jwt|Token|Refresh)\w*Cookies?$", I)) return "sign-in";
        if (Regex.IsMatch(m, @"^(Create|Issue|Generate|Sign|Make|Build|Rotate|Revoke|Refresh|Invalidate)\w*(Token|Jwt|Secret|Otp)s?(Async)?$", I)
            || Regex.IsMatch(cls, "Jwt|TokenGenerator|TokenService|TokenHandler", I) && Regex.IsMatch(m, "^(Create|Issue|Generate|Sign|Write|Rotate|Revoke)", I)) return "token";
        if (Regex.IsMatch(m, @"^(Hash|Verify|Check|Compare)\w*Password|^(Change|Reset|Set|Add|Update)Password(Async)?$|^VerifyHashedPassword", I)
            || Regex.IsMatch(cls, "PasswordHasher|Hasher$|^bcrypt|^argon", I) && Regex.IsMatch(m, "^(Hash|Verify|Compare|Check)", I)) return "password";
        if (Regex.IsMatch(cls, "Audit", I) && !Regex.IsMatch(m, "^(Get|Read|Find|List|Search|Query)", I) || Regex.IsMatch(m, @"^(Log|Record|Write)\w*(Event|Activity|Audit)(Async)?$", I)) return "audit";
        if (Regex.IsMatch(m, @"^(Begin|Start|Use|Run|With|Execute|In|Create)?(Db|Database)?Transaction(Async)?$|^\$?transaction$", I)) return "transaction";
        // IPushNotificationService.PushLogOutAsync, FirebaseMessaging.SendAsync, SendPushNotificationAsync.
        if (Regex.IsMatch(cls, "Push|^FirebaseMessaging$|NotificationHub", I) && Regex.IsMatch(m, "^(Push|Send|Notify)", I) || Regex.IsMatch(m, @"^(Send|Push)\w*PushNotification", I)) return "push";
        // IDistributedCache.RemoveAsync, CacheManager.Clear, InvalidateUserCacheAsync.
        if (Regex.IsMatch(cls, "Cache", I) && Regex.IsMatch(m, "^(Invalidate|Evict|Clear|Del|Delete|Remove|Reset|Flush|Bust|Purge)", I) || Regex.IsMatch(m, @"^(Invalidate|Evict|Clear|Bust|Purge)\w*Cache", I)) return "cache";
        return null;
    }

    static string ExternalName(string id)
    {
        var name = Regex.Replace(id[(id.IndexOf('/') + 1)..], @"`\d+", "");
        var paren = name.IndexOf('(');
        if (paren > 0) name = name[..paren];
        var parts = name.Split('.');
        return parts.Length >= 2 ? $"{parts[^2]}.{parts[^1]}".Replace(".#ctor", "") : name;
    }

    /// <summary>The types a method's signature and body name: its parameters among them (not kept in the graph).</summary>
    static List<string> TypesUsed(SqliteConnection db, string id)
    {
        var list = new List<string>();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT dst FROM edges WHERE rel = 'uses_type' AND src = $id";
        cmd.Parameters.AddWithValue("$id", id);
        using var r = cmd.ExecuteReader();
        while (r.Read()) list.Add(r.GetString(0));
        return list;
    }

    /// <summary>The types a method takes in or gives back, not those of the calls in it.</summary>
    static List<string> SignatureTypes(SqliteConnection db, string id)
    {
        var list = new List<string>();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT e.dst FROM edges e JOIN entities n ON n.id = e.src WHERE e.rel = 'uses_type' AND e.src = $id AND e.evidence_line = n.line_start";
        cmd.Parameters.AddWithValue("$id", id);
        using var r = cmd.ExecuteReader();
        while (r.Read()) list.Add(r.GetString(0));
        return list;
    }

    /// <summary>Ways a handler stops, with the places it redirects to said once: a redirect to /Index or /Login or elsewhere.</summary>
    static List<string> ExitWays(List<string> whats)
    {
        var to = whats.Where(w => w.StartsWith("a redirect to ", StringComparison.Ordinal)).Select(w => w["a redirect to ".Length..]).ToList();
        var elsewhere = whats.Contains("a redirect");
        var places = to.Count <= 3 ? to : [.. to.Take(3), $"{to.Count - 3} more places"];
        var redirect = to.Count > 0 ? [$"a redirect to {string.Join(" or ", elsewhere ? [.. places, "elsewhere"] : places)}"] : elsewhere ? ["a redirect"] : new List<string>();
        return [.. redirect, .. whats.Where(w => !w.StartsWith("a redirect", StringComparison.Ordinal))];
    }

    /// <summary>The fields and properties a method writes (the store's uses edges marked write).</summary>
    static List<string> FieldsSet(SqliteConnection db, string id)
    {
        var list = new List<string>();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT dst, MIN(evidence_line) AS at FROM edges WHERE rel = 'uses' AND src = $id AND attrs LIKE '%\"write\":true%' GROUP BY dst ORDER BY at";
        cmd.Parameters.AddWithValue("$id", id);
        using var r = cmd.ExecuteReader();
        while (r.Read()) list.Add(r.GetString(0));
        return list;
    }

    static List<(string Text, string? File, long? Line)> Annotations(SqliteConnection db, string id)
    {
        var list = new List<(string, string?, long?)>();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT attrs, evidence_file, evidence_line FROM edges WHERE rel = 'annotated_with' AND src = $id ORDER BY evidence_line";
        cmd.Parameters.AddWithValue("$id", id);
        using var r = cmd.ExecuteReader();
        while (r.Read())
        {
            if (r.IsDBNull(0)) continue;
            using var doc = JsonDocument.Parse(r.GetString(0));
            if (doc.RootElement.TryGetProperty("text", out var t) && t.GetString() is { } text)
                list.Add((text, r.IsDBNull(1) ? null : r.GetString(1), r.IsDBNull(2) ? null : r.GetInt64(2)));
        }
        return list;
    }

    static int PrintBrief(SqliteConnection db, string folder, Row target, string title, List<string> text, List<Item> items, bool json, TextWriter output)
    {
        if (target.Kind != "repository") Changed(db, folder, target, text, items);
        if (json)
        {
            output.WriteLine(JsonSerializer.Serialize(new { asked = target.Name, title, text = string.Join(' ', text), items = items.Select(i => new { what = i.Label, name = i.Name, file = i.File, line = i.Line }) }, Pretty));
            return 0;
        }
        output.WriteLine(title);
        foreach (var l in Wrap(string.Join(' ', text), 100)) output.WriteLine(l);
        if (items.Count > 0)
        {
            output.WriteLine();
            output.WriteLine("Where it happens");
            var width = Math.Min(items.Max(i => i.Name.Length), 40);
            foreach (var i in items)
            {
                var at = i.File != null ? $"{i.File}{(i.Line != null ? $":{i.Line}" : "")}" : "";
                output.WriteLine($"  {i.Label,-8} {(at.Length > 0 ? i.Name.PadRight(width) + "  " + at : i.Name)}");
            }
        }
        return 0;
    }

    const string Spans = "kind IN ('method', 'constructor', 'property', 'class', 'record', 'struct', 'interface', 'view', 'db_table', 'db_view')";

    /// <summary>When the code named here last changed, from git: the newest commit with its date and masked subject, never who made it.</summary>
    static void Changed(SqliteConnection db, string folder, Row target, List<string> text, List<Item> items)
    {
        (long Start, long End, string Name)? Around(string file, long line, string? id)
        {
            using var cmd = db.CreateCommand();
            cmd.CommandText = id != null
                ? "SELECT line_start, line_end, name, kind FROM entities WHERE id = $id AND line_start IS NOT NULL AND line_end IS NOT NULL"
                : $"SELECT line_start, line_end, name, kind FROM entities WHERE file = $f AND line_start <= $l AND line_end >= $l AND {Spans} ORDER BY line_end - line_start LIMIT 1";
            if (id != null) cmd.Parameters.AddWithValue("$id", id);
            else { cmd.Parameters.AddWithValue("$f", file); cmd.Parameters.AddWithValue("$l", line); }
            using var r = cmd.ExecuteReader();
            if (!r.Read()) return null;
            // A member with its type (PatientExport.Write), anything else by its own name.
            var parts = r.GetString(2).Split('(')[0].Split('.');
            return (r.GetInt64(0), r.GetInt64(1), r.GetString(3) is "method" or "constructor" or "property" && parts.Length > 1 ? $"{parts[^2]}.{parts[^1]}" : parts[^1]);
        }
        var ranges = new List<History.Range>();
        void Add(History.Range r) { if (!ranges.Any(x => x.File == r.File && x.Start == r.Start)) ranges.Add(r); }
        if (target.File != null && target.Kind != "http_route" && Around(target.File, 0, target.Id) is { } own) Add(new(target.File, own.Start, own.End, own.Name));
        foreach (var i in items)
        {
            if (i.File == null || i.Line is not { } line || PlusMore().IsMatch(i.Name)) continue;
            Add(Around(i.File, line, null) is { } s ? new(i.File, s.Start, s.End, s.Name) : new(i.File, line, line, i.Name));
        }
        if (History.Read(folder, ranges) is not var (changes, uncommitted)) return;
        if (uncommitted.Count > 0) text.Add($"{Some(uncommitted, 3)} {(uncommitted.Count == 1 ? "has" : "have")} changes not committed yet.");
        if (changes.Count == 0) return;
        var last = changes[0];
        // Named by what the changed line is in: the method, not the class around it.
        var names = last.Places.Select(p => Around(p.File, p.Line, null)?.Name ?? p.Name).Distinct().ToList();
        text.Add($"The code named here last changed on {History.Day(last.Time)}, in commit {last.Sha[..7]} (\"{last.Subject}\"){(names.Count > 0 ? $", which changed {Some(names, 3)}" : "")}.");
        foreach (var x in changes.Take(3))
            items.Add(new Item("changed", $"{History.Day(x.Time)} {x.Sha[..7]} {(x.Subject.Length > 60 ? x.Subject[..57].TrimEnd() + "..." : x.Subject)}", x.Places.FirstOrDefault()?.File, x.Places.FirstOrDefault()?.Line));
    }

    [GeneratedRegex(@"^\+ \d+ more$")] private static partial Regex PlusMore();

    static IEnumerable<string> Wrap(string s, int width)
    {
        var line = "";
        foreach (var w in s.Split(' '))
        {
            if (line.Length > 0 && line.Length + 1 + w.Length > width) { yield return line; line = w; }
            else line = line.Length > 0 ? $"{line} {w}" : w;
        }
        if (line.Length > 0) yield return line;
    }

    static string OpShort(string phrase) => phrase == "marks rows as deleted in" ? "marks deleted" : phrase.Split(' ')[0];

    static string OpWord(string? op) => op switch
    {
        null => "writes to",
        _ when op.StartsWith("soft", StringComparison.OrdinalIgnoreCase) => "marks rows as deleted in",
        _ when Regex.IsMatch(op, "^(delete|truncate|remove|destroy)", RegexOptions.IgnoreCase) => "deletes rows from",
        _ when Regex.IsMatch(op, "^(create|insert|add)", RegexOptions.IgnoreCase) => "adds rows to",
        _ => "changes rows in",
    };

    /// <summary>The method of a repository call whose name alone gave the table and the operation: DeleteAsync.</summary>
    static string? ByName(Link l) => l.Provenance == "inferred" && l.Attr("via") is { } via && via.StartsWith("the repository call ", StringComparison.Ordinal)
        ? via["the repository call ".Length..].Split(' ')[0].Split('.')[^1] : null;

    static string Tables(IEnumerable<string> names)
    {
        var sorted = names.Distinct().Order(StringComparer.Ordinal).ToList();
        if (sorted.Count == 1) return $"the table {sorted[0]}";
        if (sorted.Count <= 4) return List(sorted);
        return $"{string.Join(", ", sorted.Take(3))} and {sorted.Count - 3} more tables";
    }

    /// <summary>The first few of a list, then how many more: "a, b and 3 more".</summary>
    /// <summary>One exception once: RestException (404 Not Found; ...) and RestException (403 Forbidden; ...) become RestException (404 Not Found or 403 Forbidden; ...).</summary>
    /// <summary>NopException (caught in ...), UnauthorizedException (401 Unauthorized; caught in ...).</summary>
    static bool CaughtOnTheWay(string what) => Regex.IsMatch(what, @"[(;] ?caught(?:,| in )");

    static IEnumerable<string> OneEach(IEnumerable<string> whats)
    {
        var order = new List<(string Name, string After)>();
        var codes = new Dictionary<(string, string), List<string>>();
        foreach (var w in whats)
        {
            var m = Regex.Match(w, @"^(.*?) \((\d{3}(?: [A-Z][A-Za-z ]*?)?(?:(?:, | or )\d{3}(?: [A-Z][A-Za-z ]*?)?)*)(?:; (.*))?\)$");
            var key = m.Success ? (m.Groups[1].Value, m.Groups[3].Value) : (w, "\0");
            if (!codes.TryGetValue(key, out var list)) { codes[key] = list = []; order.Add(key); }
            if (m.Success) foreach (var c in Regex.Split(m.Groups[2].Value, ", | or ")) if (!list.Contains(c)) list.Add(c);
        }
        foreach (var key in order)
        {
            var list = codes[key];
            if (key.After == "\0") { yield return key.Name; continue; }
            var said = list.Count == 1 ? list[0] : $"{string.Join(", ", list[..^1])} or {list[^1]}";
            yield return $"{key.Name} ({said}{(key.After.Length > 0 ? "; " + key.After : "")})";
        }
    }

    /// <summary>Exceptions all turned into a response by the same filter: the filter said once, after the list.</summary>
    static (List<string> Said, string Shared) SharedTurn(List<string> whats)
    {
        var parts = whats.Select(w => Regex.Match(w, @"^(.*?) \(([^()]*?; )?turned into a response by ([^,()]+), ([^,()]+)(?:, (\d{3}))?\)$")).ToList();
        if (parts.Count < 2 || parts.Any(m => !m.Success) || parts.Select(m => (m.Groups[3].Value, m.Groups[4].Value)).Distinct().Count() != 1) return (whats, "");
        var said = parts.Select(m => m.Groups[5].Success ? $"{m.Groups[1].Value} ({m.Groups[5].Value})" : m.Groups[2].Success ? $"{m.Groups[1].Value} ({m.Groups[2].Value.TrimEnd(';', ' ')})" : m.Groups[1].Value).ToList();
        return (said, $", each turned into a response by {parts[0].Groups[3].Value} ({parts[0].Groups[4].Value})");
    }

    static string Some(IEnumerable<string> xs, int first)
    {
        var all = xs.ToList();
        return List([.. all.Take(first), .. all.Count > first ? [$"{all.Count - first} more"] : Array.Empty<string>()]);
    }

    static string List(IEnumerable<string> xs)
    {
        var all = xs.ToList();
        return all.Count <= 1 ? string.Concat(all) : $"{string.Join(", ", all.Take(all.Count - 1))} and {all[^1]}";
    }

    [GeneratedRegex("^(execute|handle|run|perform|call|invoke|process)(Async)?$", RegexOptions.IgnoreCase)]
    private static partial Regex MainMethod();
    // Scripts, benchmarks and examples that send a request come after the app's own code.
    [GeneratedRegex(@"(^|/)(scripts?|bench(marks?)?|evals?|evaluations?|e2e|examples?|samples?|demos?|quality|perf|load-?tests?|playground|stories|docs?)/", RegexOptions.IgnoreCase)]
    private static partial Regex Aside();

    // ---------------------------------------------------------------- titles

    // /account/delete, /orders/{}/cancel: the last part says what is done.
    [GeneratedRegex("^(delete|remove|revoke|cancel|close|archive|restore|verify|confirm|approve|reject|publish|unpublish|reset|send|resend|invite|join|leave|follow|unfollow|favorite|unfavorite|lock|unlock|enable|disable|activate|deactivate|reactivate|suspend|resume|pause|import|export|upload|download|refund|pay|checkout|transfer|issue|renew|rotate|regenerate|generate|validate|sync|start|stop|retry|accept|decline|complete|submit|assign|unassign|clone|duplicate|rename|merge|block|unblock|mute|unmute|ban|unban|install|uninstall|deploy|refresh|register|return|lend|borrow|trigger|schedule|reschedule)$")]
    private static partial Regex ActionWords();
    [GeneratedRegex("^(list|info|get|show|create|add|update|edit|delete|remove|destroy|revoke|cancel|close|archive|restore|verify|confirm|approve|reject|publish|unpublish|reset|send|invite|join|leave|follow|unfollow|lock|unlock|enable|disable|activate|deactivate|suspend|import|export|upload|download|move|duplicate|star|unstar|pin|unpin|subscribe|unsubscribe)$")]
    private static partial Regex DotVerbs();
    // Words that name one thing although they end in s: GET /websites/{}/stats gets the stats, it does not list them.
    [GeneratedRegex("(^| )(stats|metrics|settings|details|analytics|values|news|status)$")]
    private static partial Regex Whole();
    [GeneratedRegex("^(auth|authentication|account|accounts|identity|oauth|oauth2|connect|session|sessions|user|users|me|token|tokens|jwt|login)$")]
    private static partial Regex AuthPlace();

    // checkout -> check out: the verb inside a word written as one.
    static readonly Dictionary<string, string> Joined = new() { ["checkout"] = "check out", ["login"] = "log in", ["logout"] = "log out", ["signin"] = "sign in", ["signout"] = "sign out", ["signup"] = "sign up", ["setup"] = "set up", ["backup"] = "back up", ["rollback"] = "roll back" };
    static string Flat(string seg) => SegWords(seg).Replace(" ", "");
    static bool Is(string s, string pattern) => Regex.IsMatch(s, pattern);

    /// <summary>POST /auth/login, /forgot-password, PATCH /auth/me: what a person does, in the words they would use.</summary>
    static string? Spoken(string verb, List<string> parts, int last)
    {
        var one = Flat(parts[last]);
        var prev = last >= 1 && parts[last - 1] != "{}" ? Flat(parts[last - 1]) : "";
        var two = prev + one;
        var page = verb == "GET";
        var authy = last == 0 || AuthPlace().IsMatch(prev);
        if (Is(one, "^(forgot|forgotten|lost|recover)(password)?$|^password(forgot|forgotten|recover|recovery|resetrequest)$|^(request)?passwordreset(request)?$") && one != "passwordreset"
            || Is(two, "^(forgot|forgotten|lost|recover)password$|^password(forgot|forgotten|recover|recovery)$"))
            return page ? "The page to ask for a password reset" : "Asking for a password reset";
        if (Is(one, "^(resetpassword|passwordreset)$") || Is(two, "^(resetpassword|passwordreset)$")) return page ? "The form to reset a password" : "Resetting a password";
        if (Is(one, "^((change|update|set)password|passwordchange)$") || Is(two, "^((change|update|set)password|passwordchange)$")) return page ? "The form to change a password" : "Changing a password";
        if (Is(one, "^(login|signin|logon|authenticate)$")) return page ? "The sign-in page" : "Signing in";
        if (Is(one, "^(logout|signout|logoff)$")) return "Signing out";
        if (Is(one, "^(signup|registration)$") || one == "register" && authy) return page ? "The sign-up page" : "Signing up";
        if (Is(one, "^(me|whoami|currentuser)$") || Is(one, "^(current|self)$") && Is(prev, "^(user|users|account)$"))
            return verb == "GET" ? "Getting the signed-in user" : verb == "DELETE" ? "Deleting the signed-in user" : "Changing the signed-in user";
        if (one == "refresh" && authy || Is(one, "^(refreshtoken|tokenrefresh)$") || Is(two, "^(refreshtoken|tokenrefresh)$")) return "Refreshing the sign-in token";
        if (Is(one, "^tokens?$") && verb == "POST" && authy) return "Issuing a token";
        return null;
    }

    /// <summary>DELETE /api/websites/{} -> Deleting a website. The same rules as the JavaScript version's.</summary>
    internal static string TitleOf(string key)
    {
        var sp = key.IndexOf(' ');
        if (sp < 0) return key;
        var verb = key[..sp] == "ANY" ? "GET" : key[..sp];
        // /profile/@[user], /orders/:id: a part with a parameter in it stands for one item.
        var parts = key[(sp + 1)..].Split('/').Where(p => p.Length > 0)
            .Where((p, i) => !(i == 0 && p.Equals("api", StringComparison.OrdinalIgnoreCase)) && !Is(p, @"^v\d+$") && !p.Equals("trpc", StringComparison.OrdinalIgnoreCase))
            .Select(p => Is(p, @"[{\[]|^:") ? "{}" : PageFile().Replace(p, "")).ToList();
        if (parts.Count == 0 && verb == "GET") return "The home page";
        var lower = parts.Select(p => p.ToLowerInvariant()).ToList();
        var last = parts.Count - 1;
        // POST /api/users.delete, /api/trpc/organisationMember.updateRole: the thing, then what is done to it.
        var pieces = last >= 0 && Is(parts[last], @"^[A-Za-z][\w-]*(\.[A-Za-z][\w-]*)+$") && !Extension().IsMatch(parts[last]) ? parts[last].Split('.').ToList() : null;
        if (pieces != null)
        {
            var things = pieces.Take(pieces.Count - 1).Where(p => !Generic().IsMatch(p)).ToList();
            var obj = things.Count > 0 ? Singular(SegWords(things[^1])) : "";
            var proc = pieces[^1];
            if ((Spoken(verb, pieces, pieces.Count - 1) ?? Doing(SegWords(proc).Split(' '), obj)) is { } told) return told;
            if (Is(proc, "^[a-z]+ed$") && obj.Length > 0) return $"Listing the {SegWords(proc)} {Plural(obj)}";
            if (pieces.Count > 2 || key.Contains("trpc", StringComparison.OrdinalIgnoreCase)) return $"{(verb == "GET" ? "Getting" : "Changing")} the {SegWords(proc)}{(obj.Length > 0 ? $" of {A(obj)}" : "")}";
        }
        var item = last >= 0 && parts[last] == "{}";
        while (last >= 0 && parts[last] == "{}") last--;
        if (last < 0) return key;
        if (Spoken(verb, parts, last) is { } said) return said;
        var before = last >= 1 && parts[last - 1] != "{}" ? SegWords(parts[last - 1]) : null;
        // /notes/new, /notes/{}/edit and MVC's /Note/Edit/{}: the form to make or change a note, and what it sends.
        var making = Is(lower[last], "^(new|create|add)$");
        var at = making ? (before != null ? last - 1 : -1) : Is(lower[last], "^(edit|update)$") ? (before != null ? last - 1 : last >= 2 && parts[last - 2] != "{}" ? last - 2 : -1) : -1;
        if (at >= 0)
        {
            var thing = Singular(SegWords(parts[at]));
            if (verb == "GET") return making ? Regex.Replace(A("new " + thing), "^an? ", "The form for a ") : $"The form to change {A(thing)}";
            return making ? $"Creating {A(thing)}" : $"Changing {A(thing)}";
        }
        // MVC's /Customer/List and /Customer/Details/{}: the controller, then what is done.
        if (before != null && Is(lower[last], "^(list|all)$")) return $"Listing the {Plural(before)}";
        if (before != null && lower[last] == "search") return $"Searching the {Plural(before)}";
        if (before != null && item && Is(lower[last], "^(details?|view|show|get|info)$")) return $"Getting {A(Singular(before))}";
        // MVC's /Basket/Index and /Home: the page a controller opens on.
        if (verb == "GET" && (lower[last] == "index" || lower[last] == "home" && last == 0)) return before != null ? $"The {before} page" : "The home page";
        if (before != null && Is(lower[last], "^(batch|bulk)$") && (IsPlural(before) || char.IsUpper(parts[last - 1][0])))
            return $"{(verb == "DELETE" ? "Deleting" : verb == "GET" ? "Getting" : "Changing")} the {Plural(before)} in bulk";
        var n = SegWords(parts[last]);
        var owner = !item && last >= 2 && parts[last - 1] == "{}" && parts[last - 2] != "{}" ? Singular(SegWords(parts[last - 2])) : null;
        var single = Singular(n);
        var many = IsPlural(n);
        var of = owner != null ? $" of {A(owner)}" : "";
        // DELETE /access-tokens/revoke, POST /orders/{}/cancel, /Customer/Delete/{}: the last part says what is done to what comes before it.
        var acts = ActionWords().IsMatch(lower[last]);
        // /account/invite invites a person; /book/event books one: the verb can come first.
        var target = acts ? owner ?? (before != null ? lower[last] == "invite" && AuthPlace().IsMatch(Flat(parts[last - 1])) ? "user" : Singular(before) : null) : null;
        // /users/{}/send-email, /Checkout/GetAddressById: a name that starts with what is done. One an id follows is a thing (DELETE /DownloadClient/{}).
        if (n.Contains(' ') && (!many || PlainVerbs().IsMatch(n)) && !(item && verb != "POST") && Doing(n.Split(' '), owner ?? (before != null ? Singular(before) : "")) is { } named) return named;
        if (target == null && before != null && !acts && char.IsLower(parts[last - 1][0]) && (ActionWords().IsMatch(before) || Is(before, "^(book|create|add|update|get|find|search)$")))
            return Cap($"{Ing(before)} {(many ? $"the {n}" : A(single))}");
        if (target != null)
            return verb == "GET" && Is(lower[last], "^(delete|remove)$") ? $"The page to delete {A(target)}"
                : verb == "DELETE" && Undone().IsMatch(lower[last]) ? Cap($"un{Ing(n)} {A(target)}") : Cap($"{Ing(n)} {A(target)}");
        switch (verb)
        {
            case "DELETE":
                return item ? $"Deleting {A(single)}" : $"Deleting the {n}{of}";
            case "GET":
                return item ? $"Getting {A(single)}" : many && !Whole().IsMatch(n) ? $"Listing the {n}{of}" : $"Getting the {n}{of}";
            case "POST":
                if (acts && !item) return Cap(Ing(n));
                // POST /api/v3/Movie: a controller's name under /api/ is the thing made (a page's POST /Basket is not).
                return item ? $"Changing {A(single)}" : Whole().IsMatch(n) ? $"Changing the {n}{of}" : many ? owner != null ? $"Adding {A(single)} to {A(owner)}" : $"Creating {A(single)}" : owner != null ? $"Changing the {n}{of}"
                    : Is(parts[last], "^[A-Z][a-z]") && key.Contains("/api/", StringComparison.OrdinalIgnoreCase) ? $"Creating {A(single)}" : Cap(n);
            case "PUT" or "PATCH":
                return item ? $"Changing {A(single)}" : $"Changing the {n}{of}";
            default:
                return key;
        }
    }

    static string KeyOf(string r) => string.Join('/', r.ToLowerInvariant().Split('/').Select(p => Is(p, @"[{\[]|^:") ? "{}" : p));
    internal static bool SameRoute(string? text, string key) => !string.IsNullOrEmpty(text) && KeyOf(text) == KeyOf(key);

    /// <summary>What a name that starts with a verb says: updateRole of an organisation member -> Changing the role of an organisation member.</summary>
    static string? Doing(string[] ws, string obj)
    {
        var v = ws[0];
        var more = ws.Skip(1).ToList();
        var rest = string.Join(' ', more);
        var prep = more.Count > 0 && Is(more[0], "^(to|from|as|on|for|by|in|into|with|of)$");
        var of = obj.Length > 0 ? $" of {A(obj)}" : "";
        var has = obj.Length > 0;
        var many = Is(rest, "^(many|bulk|batch|all)$");
        if (Is(v, "^(get|find|fetch|read|load|retrieve|show|info|view)$"))
        {
            if (rest.Length == 0) return has ? v == "find" ? $"Finding the {Plural(obj)}" : $"Getting {A(obj)}" : null;
            if (many || rest == "list") return has ? $"Listing the {Plural(obj)}" : null;
            if (prep) return has ? $"Getting {A(obj)} {rest}" : null;
            return $"Getting the {rest}{(Is($" {rest}", " by ") ? "" : of)}";
        }
        if (Is(v, "^(list|search|query)$")) return rest.Length > 0 || has ? $"{(v == "search" ? "Searching" : "Listing")} the {(rest.Length > 0 ? rest : Plural(obj))}" : null;
        if (Is(v, "^(create|add|new|insert)$"))
        {
            if (rest.Length == 0) return has ? $"Creating {A(obj)}" : null;
            if (many) return has ? $"Creating {Plural(obj)}" : null;
            if (prep) return has ? $"Adding {A(obj)} {rest}" : null;
            return v == "add" && has ? $"Adding {A(Singular(rest))} to {A(obj)}" : $"Creating {A(Singular(rest))}";
        }
        if (Is(v, "^(update|edit|set|change|patch|modify|save|upsert)$"))
        {
            if (rest.Length == 0) return has ? $"Changing {A(obj)}" : null;
            if (many) return has ? $"Changing {Plural(obj)}" : null;
            return $"Changing the {rest}{of}";
        }
        if (Is(v, "^(delete|remove|destroy|del)$"))
        {
            if (rest.Length == 0) return has ? $"Deleting {A(obj)}" : null;
            if (many) return has ? $"Deleting {Plural(obj)}" : null;
            if (prep) return has ? $"Removing {A(obj)} {rest}" : null;
            return $"Deleting {A(Singular(rest))}{of}";
        }
        if (!ActionWords().IsMatch(v) && !MoreVerbs().IsMatch(v)) return null;
        var what = rest.Length == 0 ? (has ? A(obj) : "") : prep ? $"{(has ? $"{A(obj)} " : "")}{rest}" : IsPlural(rest) ? $"the {rest}" : A(rest);
        return Cap($"{Ing(v)}{(what.Length > 0 ? $" {what}" : "")}");
    }

    [GeneratedRegex("^(dismiss|unresolve|initiate|configure|ask|enroll|unenroll|migrate|sign|approve|recalculate|rebuild|reindex|refresh|retry|reset|close|reopen|book|send|test|check|mark|toggle|count|move|copy|star|unstar|pin|unpin|subscribe|unsubscribe|promote|demote|share|unshare|request|resolve|reopen|select|choose|apply|calculate|estimate|preview|process|run|trigger|notify|connect|disconnect|link|unlink|attach|detach|reorder|sort|filter|redistribute|replace|resend|report|create|update)$")]
    private static partial Regex MoreVerbs();
    // The router names around a tRPC procedure that say nothing about the thing: viewer.bookings.get.
    [GeneratedRegex("^(viewer|admin|public|protected|private|internal|me|trpc|api)$", RegexOptions.IgnoreCase)]
    private static partial Regex Generic();
    // DELETE /profiles/{}/follow undoes the follow.
    [GeneratedRegex("^(follow|favorite|subscribe|star|pin|like|block|mute|bookmark|watch|lock|archive|publish|assign|link|share)$")]
    private static partial Regex Undone();
    // Verbs that are not nouns as well: send-emails sends them, refund-reasons are reasons.
    [GeneratedRegex("^(get|find|fetch|list|search|create|add|update|edit|set|delete|remove|send|resend|sync|generate|validate|invite|verify|confirm|cancel|enable|disable|activate|deactivate|reset)( |$)")]
    private static partial Regex PlainVerbs();
    // About.aspx, Create.html: a page file's name says what the page is.
    [GeneratedRegex(@"\.(aspx?|html?|php|cshtml|jsp)$", RegexOptions.IgnoreCase)]
    private static partial Regex PageFile();
    // sitemap.xml and logo.png are files, not methods.
    [GeneratedRegex(@"\.(json|xml|txt|pdf|png|jpe?g|gif|svg|ico|js|mjs|css|html?|webmanifest|csv|zip|map|md|ya?ml|php|aspx?)$", RegexOptions.IgnoreCase)]
    private static partial Regex Extension();

    /// <summary>delete -> deleting, cancel -> cancelling, log in -> logging in.</summary>
    static string Ing(string phrase)
    {
        var parts = phrase.Split(' ');
        var w0 = parts[0];
        var w = Joined.TryGetValue(w0.ToLowerInvariant(), out var j) ? j : w0;
        if (w != w0) return Ing(string.Join(' ', new[] { w }.Concat(parts.Skip(1))));
        var v = w.ToLowerInvariant();
        if (Is(v, "^un.{3,}") && !Is(v, "^(under|unit|universe)")) return string.Join(' ', new[] { w[..2] + Ing(w[2..]) }.Concat(parts.Skip(1)));
        var done = v.EndsWith("ing", StringComparison.Ordinal) ? w : v.EndsWith("ie", StringComparison.Ordinal) ? w[..^2] + "ying"
            : (Is(v, "[^aeiouy]e$") || v.EndsWith("ue", StringComparison.Ordinal)) && v != "be" ? w[..^1] + "ing"
            : Is(v, "^[^aeiou]*[aeiou][^aeiouwxy]$") || Is(v, "^(cancel|refer|submit|commit|admit|omit|permit|control|patrol|reset|forget|regret|prefer|occur|begin|transfer|upset)$") ? w + w[^1] + "ing" : w + "ing";
        return string.Join(' ', new[] { done }.Concat(parts.Skip(1)));
    }

    static string Cap(string s) => s.Length == 0 ? s : char.ToUpperInvariant(s[0]) + s[1..];
    // "a user", "an upload": a u said as "you" takes a.
    static string A(string w) => (Regex.IsMatch(w, "^(u(s|ni|ti|r[aeiou]|k)|eu|one)", RegexOptions.IgnoreCase) ? "a " : Regex.IsMatch(w, "^[aeiou]", RegexOptions.IgnoreCase) ? "an " : "a ") + w;
    static string SegWords(string seg) => Regex.Replace(Regex.Replace(seg, "([a-z])([A-Z])", "$1 $2"), "[-_.]+", " ").ToLowerInvariant();
    static bool IsPlural(string w) => w.EndsWith('s') && !Regex.IsMatch(w, "(ss|us|is)$");

    static string Plural(string phrase)
    {
        var ws = phrase.Split(' ').ToList();
        var w = ws[^1];
        ws[^1] = IsPlural(w) ? w : Is(w, "[^aeiou]y$") ? w[..^1] + "ies" : Is(w, "(s|x|ch|sh)$") ? w + "es" : w + "s";
        return string.Join(' ', ws);
    }

    static string Singular(string phrase)
    {
        var ws = phrase.Split(' ').ToList();
        var w = ws[^1];
        ws[^1] = !IsPlural(w) || Is(w, "(series|species)$") || Whole().IsMatch(w) ? w : w.EndsWith("ies", StringComparison.Ordinal) ? w[..^3] + "y" : Regex.IsMatch(w, "(ss|x|ch|sh)es$") ? w[..^2] : w[..^1];
        return string.Join(' ', ws);
    }
}
