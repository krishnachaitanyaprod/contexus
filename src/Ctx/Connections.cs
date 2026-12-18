using System.Text;

namespace Ctx;

public sealed record ConnectionsResult(int Inside, int Outside, IReadOnlyList<string> OutsideTargets);

/// <summary>
/// .ctx/connections.md: how the projects of one repository reach each other over the network (a repository
/// that holds several services), and which calls nothing in the repository answers. The second list is what
/// `contexus link` needs the other repositories for.
/// </summary>
public static class Connections
{
    sealed record Placed(Door Door, string Project);

    public static ConnectionsResult Write(string outDir, Facts facts)
    {
        var projectOf = Graph.Projects(facts);
        var projects = facts.Entities.Values.Where(e => e.Kind == "project").ToDictionary(e => e.Id, StringComparer.Ordinal);
        // A view or a config file is not declared by a project: it belongs to the project whose folder it is in.
        var dirs = projects.Values.Where(p => p.File != null).Select(p => (Dir: Path.GetDirectoryName(p.File!)?.Replace('\\', '/') ?? "", p.Id))
            .OrderByDescending(d => d.Dir.Length).ToList();
        // Two projects can have the same name in different folders: then the folder is part of what they are called.
        var twice = projects.Values.GroupBy(p => p.Name, StringComparer.Ordinal).Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet(StringComparer.Ordinal);
        string Label(Entity p) => twice.Contains(p.Name) && p.File != null ? $"{p.Name} ({Path.GetDirectoryName(p.File)?.Replace('\\', '/')})" : p.Name;
        string Project(Edge e)
        {
            if (projectOf.TryGetValue(e.Src, out var id)) return Label(projects[id]);
            var file = facts.Entities.TryGetValue(e.Src, out var src) ? src.File ?? e.File : e.File;
            var found = file == null ? default : dirs.FirstOrDefault(d => d.Dir.Length == 0 || file.StartsWith(d.Dir + "/", StringComparison.OrdinalIgnoreCase));
            return found.Id != null ? Label(projects[found.Id]) : "(no project)";
        }
        var names = new Dictionary<string, List<string>>(StringComparer.Ordinal) { ["(no project)"] = [] };
        foreach (var p in projects.Values)
            names[Label(p)] = new[] { p.Name }.Concat(p.Attrs.GetValueOrDefault("service_names") as List<string> ?? []).Select(Linker.Letters).Where(n => n.Length >= 3).ToList();

        var where = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var p in projects.Values) where[Label(p)] = p.File == null ? "" : Path.GetDirectoryName(p.File)?.Replace('\\', '/') ?? "";
        var placed = new List<Placed>();
        foreach (var e in facts.Edges.Values)
            foreach (var d in BoundaryFile.From(facts, e)) placed.Add(new Placed(d, Project(e)));
        placed = placed.Distinct().ToList();
        var serves = placed.Where(p => p.Door.Dir == "serves").ToLookup(p => p.Door.Kind, StringComparer.Ordinal);

        var inside = new List<(Placed Call, Placed Serve, bool Exact)>();
        var outside = new List<Placed>();
        foreach (var call in placed.Where(p => p.Door.Dir == "calls"))
        {
            var scored = serves[call.Door.Kind].Select(s => (Serve: s, Score: Linker.Score(call.Door, s.Door))).Where(x => x.Score >= 0).ToList();
            if (scored.Any(x => x.Serve.Project == call.Project)) continue; // answered inside its own project
            var exact = scored.Count > 0;
            if (!exact) scored = serves[call.Door.Kind].Where(s => s.Project != call.Project && Linker.Possible(call.Door, s.Door)).Select(s => (s, 0)).ToList();
            // A host written in the code that names one of the projects settles which one is meant.
            if (call.Door.Host != null && Linker.Letters(call.Door.Host) is { Length: > 0 } host)
            {
                var named = scored.Where(x => names[x.Serve.Project].Any(n => host.Contains(n, StringComparison.Ordinal))).ToList();
                if (named.Count > 0) scored = named;
                else if (!exact) scored = []; // a host that names none of them, and only a loose match: somebody else's service
            }
            var best = scored.GroupBy(x => x.Serve.Project).SelectMany(g => g.Where(x => x.Score == g.Max(y => y.Score))).ToList();
            // Several projects answer the same call (two copies of a solution in one repository, say): the ones
            // that share the most folders with the caller are the ones meant. A tie keeps them all.
            if (best.Select(x => x.Serve.Project).Distinct().Count() > 1)
            {
                var from = where.GetValueOrDefault(call.Project, "").Split('/', StringSplitOptions.RemoveEmptyEntries);
                int Shared(string project)
                {
                    var to = where.GetValueOrDefault(project, "").Split('/', StringSplitOptions.RemoveEmptyEntries);
                    var n = 0;
                    while (n < from.Length && n < to.Length && string.Equals(from[n], to[n], StringComparison.OrdinalIgnoreCase)) n++;
                    return n;
                }
                var most = best.Max(x => Shared(x.Serve.Project));
                best = best.Where(x => Shared(x.Serve.Project) == most).ToList();
            }
            foreach (var b in best) inside.Add((call, b.Serve, exact));
            if (best.Count == 0) outside.Add(call);
        }

        var sb = new StringBuilder();
        sb.AppendLine("# Connections").AppendLine();
        sb.AppendLine("How the projects of this repository reach each other over the network (HTTP, messages, queues, gRPC, WCF), and which of its calls nothing in this repository answers. Worked out by matching every call in `boundary.md` with what is served. Calls made by test projects are left out.").AppendLine();

        static string Site(Door d) => $"`{(d.Member.Length > 0 ? d.Member : "?")}`" + (d.File == null ? "" : $" (`{d.File}:{d.Line}`)");
        sb.AppendLine("## Between the projects of this repository").AppendLine();
        var groups = inside.GroupBy(x => (From: x.Call.Project, To: x.Serve.Project)).OrderBy(g => g.Key.From, StringComparer.Ordinal).ThenBy(g => g.Key.To, StringComparer.Ordinal).ToList();
        if (groups.Count == 0) sb.AppendLine("None found: no project calls a route, message, queue or service that another project of this repository serves.");
        foreach (var g in groups)
        {
            sb.AppendLine($"### {g.Key.From} → {g.Key.To}").AppendLine();
            foreach (var line in g.OrderBy(x => x.Call.Door.Kind, StringComparer.Ordinal).ThenBy(x => x.Call.Door.Key, StringComparer.Ordinal).ThenBy(x => x.Call.Door.File, StringComparer.Ordinal).ThenBy(x => x.Call.Door.Line)
                         .Select(x => $"- {Linker.Label(x.Call.Door)} from {Site(x.Call.Door)} → handled by {Site(x.Serve.Door)}{(x.Exact ? "" : x.Call.Door.Kind == "message" ? " (matched by the name of the message class: each project has its own copy of it)" : " (**possible**: only the end of the path or the short name agrees)")}")
                         .Distinct().Take(300))
                sb.AppendLine(line);
            sb.AppendLine();
        }

        sb.AppendLine("## Calls that nothing in this repository answers").AppendLine();
        var targets = new List<string>();
        if (outside.Count == 0) sb.AppendLine("None.");
        else
        {
            sb.AppendLine("The other end of these is not in this repository. If it is a service in another repository, name that repository once with `contexus link <git address or folder>` and the two are matched in `neighbours.md`. If it is somebody else's service (a payment provider, say), nothing more can be read.").AppendLine();
            foreach (var g in outside.GroupBy(o => o.Door.Kind switch
                     {
                         "http" => o.Door.Host != null ? $"HTTP calls to host `{o.Door.Host}`" : "HTTP calls whose host is not in the code",
                         "message" => "Messages published that nothing here consumes",
                         "queue" => "Queues and topics written that nothing here reads",
                         "grpc" => "gRPC services called",
                         _ => "WCF services called",
                     }).OrderBy(g => g.Key, StringComparer.Ordinal))
            {
                sb.AppendLine($"### {g.Key}").AppendLine();
                var lines = g.OrderBy(o => o.Door.Key, StringComparer.Ordinal).ThenBy(o => o.Door.File, StringComparer.Ordinal).ThenBy(o => o.Door.Line)
                    .Select(o => $"- {Linker.Label(o.Door)} from {Site(o.Door)} in {o.Project}").Distinct().ToList();
                foreach (var line in lines.Take(300)) sb.AppendLine(line);
                if (lines.Count > 300) sb.AppendLine($"- … and {lines.Count - 300} more");
                sb.AppendLine();
                var keys = g.Select(o => o.Door.Key).Distinct().Count();
                targets.Add($"{g.Key.Replace("`", "")}: {keys}");
            }
        }
        File.WriteAllText(Path.Combine(outDir, "connections.md"), Redact.Text(sb.ToString()).ReplaceLineEndings("\n"));
        // The same calls for `contexus link`, which asks where the services that answer them are.
        Outside.Write(outDir, outside.Select(o => o.Door).Distinct().ToList());
        return new ConnectionsResult(inside.Select(x => (x.Call.Project, x.Serve.Project, x.Call.Door.Kind, x.Call.Door.Key)).Distinct().Count(),
                                     outside.Select(o => (o.Door.Kind, o.Door.Key, o.Door.Host)).Distinct().Count(), targets);
    }
}
