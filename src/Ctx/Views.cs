using System.Text.RegularExpressions;

namespace Ctx;

/// <summary>
/// Reads the user-interface files that sit next to the C# code: Razor pages and views (.cshtml), Blazor
/// components (.razor), Web Forms pages and controls (.aspx, .ascx, .master), and the old service files
/// (.asmx, .svc, .ashx). What is read are the lines that tie a file to the rest of the code: the route it
/// answers to, its model, the services it asks for, the views and components it includes, the actions it
/// links to. C# written inside these files (a Blazor @code block) is not analysed.
///   view --serves_http--> http_route      view --uses_model / injects / code_behind--> type
///   view --includes--> view               view --links_to--> action method     action method --renders--> view
/// </summary>
public static partial class Views
{
    static readonly string[] Extensions = [".cshtml", ".razor", ".aspx", ".ascx", ".master", ".asmx", ".svc", ".ashx", ".vbhtml"];

    [GeneratedRegex(@"^[ \t]*@page(?:\s+""([^""]*)"")?\s*$", RegexOptions.Multiline)]
    private static partial Regex PageDirective();
    [GeneratedRegex(@"^[ \t]*@(model|inherits|layout)\s+([\w.<>,\[\]? ]+?)\s*$", RegexOptions.Multiline)]
    private static partial Regex TypeDirective();
    [GeneratedRegex(@"^[ \t]*@inject\s+([\w.<>,\[\]?]+)\s+(\w+)", RegexOptions.Multiline)]
    private static partial Regex Inject();
    [GeneratedRegex(@"<partial\s+[^>]*\bname\s*=\s*""([^""]+)""|Html\.(?:Partial|RenderPartial|PartialAsync|RenderPartialAsync)\(\s*""([^""]+)""|\bLayout\s*=\s*""([^""]+)""|<%@\s*Register\s+[^%]*\bSrc\s*=\s*""([^""]+)""|\bMasterPageFile\s*=\s*""([^""]+)""")]
    private static partial Regex Includes();
    [GeneratedRegex(@"<[^<>]*\basp-action\s*=\s*""(\w+)""[^<>]*>")]
    private static partial Regex TagWithAction();
    [GeneratedRegex(@"\basp-controller\s*=\s*""(\w+)""")]
    private static partial Regex TagController();
    [GeneratedRegex(@"(?:Url\.Action|Html\.ActionLink|Html\.BeginForm|Html\.Action|Html\.RenderAction)\(\s*(?:""[^""]*""\s*,\s*)?""(\w+)""\s*,\s*""(\w+)""")]
    private static partial Regex HelperLink();
    [GeneratedRegex(@"<([A-Z][A-Za-z0-9_]*)[\s/>]")]
    private static partial Regex ComponentTag();
    [GeneratedRegex(@"<%@\s*(Page|Control|Master|WebService|ServiceHost|WebHandler)\b([^%]*)%>", RegexOptions.IgnoreCase)]
    private static partial Regex WebFormsDirective();
    [GeneratedRegex(@"\b(Inherits|Class|Service|CodeBehind|CodeFile)\s*=\s*""([^""]+)""", RegexOptions.IgnoreCase)]
    private static partial Regex DirectiveAttribute();

    sealed record View(string Id, string Rel, string Name, string Folder, string Text, string ProjectDir);

    /// <summary>The type arguments of a generic type as written: List&lt;Order&gt; -> Order; Dictionary&lt;int, List&lt;Item&gt;&gt; -> int, Item.</summary>
    internal static List<string> Arguments(string written)
    {
        var open = written.IndexOf('<');
        if (open < 0 || !written.TrimEnd().TrimEnd('?').EndsWith('>')) return [];
        var inner = written.Trim().TrimEnd('?')[(open + 1)..^1];
        var parts = new List<string>();
        var depth = 0;
        var start = 0;
        for (var i = 0; i < inner.Length; i++)
        {
            if (inner[i] == '<') depth++;
            else if (inner[i] == '>') depth--;
            else if (inner[i] == ',' && depth == 0) { parts.Add(inner[start..i]); start = i + 1; }
        }
        parts.Add(inner[start..]);
        return parts.SelectMany(p => p.Contains('<') ? Arguments(p).Prepend(p[..p.IndexOf('<')]) : [p]).Select(p => p.Trim().TrimEnd('?')).Where(p => p.Length > 0).ToList();
    }

    [GeneratedRegex(@"<(button|a|h[1-6]|label|th|title|legend|caption|summary|option|asp:\w+)\b[^>]*>(.*?)</\1>", RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex Captioned();
    [GeneratedRegex(@"\b(?:value|placeholder|title|aria-label|Text|HeaderText)\s*=\s*""([^""@<%{]*)""", RegexOptions.IgnoreCase)]
    private static partial Regex CaptionAttribute();
    [GeneratedRegex(@"@\*.*?\*@|<!--.*?-->|<%--.*?--%>|<script\b.*?</script>|<style\b.*?</style>|<%.*?%>|@\([^)]*\)|@[\w.]+(?:\([^)]*\))?|<[^>]+>", RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex NotShown();
    [GeneratedRegex(@"\p{L}{2,}")]
    private static partial Regex Word();

    /// <summary>The words a page shows on its buttons, links, headings and labels: words only, no numbers,
    /// and at most 80 of them. They are what a person calls the page by; no value from code or data is in them.</summary>
    static string Shown(string text)
    {
        var words = new List<string>();
        foreach (Match m in Captioned().Matches(text)) words.AddRange(Word().Matches(NotShown().Replace(m.Groups[2].Value, " ")).Select(w => w.Value));
        foreach (Match m in CaptionAttribute().Matches(text)) words.AddRange(Word().Matches(m.Groups[1].Value).Select(w => w.Value));
        return string.Join(' ', words.Select(w => w.ToLowerInvariant()).Distinct().Take(80));
    }

    [GeneratedRegex(@"Component\.InvokeAsync\(\s*(?:""(\w+)""|typeof\(\s*([\w.]+)\s*\)|nameof\(\s*([\w.]+)\s*\))|<vc:([a-z0-9\-]+)[\s/>]")]
    private static partial Regex ComponentCall();
    [GeneratedRegex(@"<(\w+)\b[^<>]*\basp-page(?:-handler)?\s*=\s*""[^""]*""[^<>]*>")]
    private static partial Regex TagWithPage();
    [GeneratedRegex(@"\basp-page\s*=\s*""([^""]*)""")]
    private static partial Regex TagPage();
    [GeneratedRegex(@"\basp-page-handler\s*=\s*""(\w+)""")]
    private static partial Regex TagPageHandler();
    [GeneratedRegex(@"\basp-area\s*=\s*""(\w*)""")]
    private static partial Regex TagArea();
    [GeneratedRegex(@"\bmethod\s*=\s*""(\w+)""", RegexOptions.IgnoreCase)]
    private static partial Regex TagMethod();
    [GeneratedRegex(@"\bLayout\s*=")]
    private static partial Regex SetsLayout();

    public static void Read(string root, Facts facts, IReadOnlyList<(string Owner, string Controller, string? Name, bool Partial, string File, int Line)> viewCalls,
                            IReadOnlyList<(string Template, string Page, string File, int Line)>? pageRoutes = null)
    {
        var projectDirs = facts.Entities.Values.Where(e => e.Kind == "project" && e.File != null)
            .Select(e => Path.GetDirectoryName(e.File!)?.Replace('\\', '/') ?? "").Distinct().OrderByDescending(d => d.Length).ToList();
        string ProjectDir(string rel) => projectDirs.FirstOrDefault(d => d.Length == 0 || rel.StartsWith(d + "/", StringComparison.OrdinalIgnoreCase)) ?? "";

        var views = new List<View>();
        foreach (var path in Loader.FindFiles(root, f => Extensions.Contains(Path.GetExtension(f).ToLowerInvariant())).Order(StringComparer.Ordinal))
        {
            var rel = Path.GetRelativePath(root, path).Replace('\\', '/');
            string text;
            try { text = File.ReadAllText(path); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { facts.Gap("view file not readable", null, rel, 1, e.Message); continue; }
            facts.Files[rel] = Facts.FileHash(path);
            views.Add(new View($"view:{rel}", rel, Path.GetFileNameWithoutExtension(rel), Path.GetDirectoryName(rel)?.Replace('\\', '/') ?? "", text, ProjectDir(rel)));
        }
        if (views.Count == 0) return;

        // Names of the repository's types, to tie "@model Shop.Web.OrderViewModel" to the class.
        var types = facts.Entities.Values.Where(e => e.Kind is "class" or "record" or "interface" or "struct").ToList();
        var byName = types.ToLookup(e => e.Name, StringComparer.Ordinal);
        var byShort = types.ToLookup(e => e.Name[(e.Name.LastIndexOf('.') + 1)..], StringComparer.Ordinal);
        var near = "";
        var viewNs = ""; // the folder of the view in its project, as a namespace: Pages.Basket
        Entity? Type(string written)
        {
            var name = written.Trim().TrimEnd('?');
            var angle = name.IndexOf('<');
            if (angle > 0) name = name[..angle]; // List<Order> is about List; the model's own class is what a page is tied to
            // The same class name can exist in two projects of one repository: the view means the one in its own project.
            bool Near(Entity t) => near.Length > 0 && t.File != null && t.File.StartsWith(near + "/", StringComparison.OrdinalIgnoreCase);
            var exact = byName[name].ToList();
            if (exact.Count > 0) return exact.FirstOrDefault(Near) ?? exact[0];
            var candidates = byShort[name[(name.LastIndexOf('.') + 1)..]].Where(e => e.Name.EndsWith("." + name, StringComparison.Ordinal) || !name.Contains('.')).ToList();
            if (candidates.Count > 1 && candidates.Where(Near).ToList() is { Count: 1 } own) return own[0];
            // Two IndexModel classes in one project: the one whose namespace is the view's folder (Pages/Basket -> *.Pages.Basket.IndexModel).
            if (candidates.Count > 1 && viewNs.Length > 0 && candidates.Where(Near).Where(c => c.Name.EndsWith("." + viewNs + "." + name, StringComparison.OrdinalIgnoreCase)).ToList() is { Count: 1 } inFolder) return inFolder[0];
            return candidates.Count == 1 ? candidates[0] : null;
        }
        int LineOf(string text, int index) => text.AsSpan(0, index).Count('\n') + 1;
        var members = facts.Edges.Values.Where(e => e.Rel == "has_member").ToLookup(e => e.Src, e => e.Dst, StringComparer.Ordinal);
        var models = new Dictionary<string, Entity>(StringComparer.Ordinal);      // a Razor page -> its page model
        var pageAt = new Dictionary<(string Project, string Path), View>();        // ("src/Web", "/basket/index") -> the page

        foreach (var v in views)
        {
            var ext = Path.GetExtension(v.Rel).ToLowerInvariant();
            var e = facts.Entity(v.Id, "view", v.Rel, v.Rel, 1);
            near = v.ProjectDir;
            var inProject = v.ProjectDir.Length == 0 ? v.Rel : v.Rel[(v.ProjectDir.Length + 1)..];
            viewNs = (Path.GetDirectoryName(inProject) ?? "").Replace('\\', '/').Replace('/', '.');
            void Serve(string verb, string template, string via, int line, string? src = null)
            {
                foreach (var key in Routes.ServeKeys(verb, template))
                {
                    var edge = facts.Edge(src ?? v.Id, "serves_http", facts.Entity($"http:route:{key}", "http_route", key).Id, v.Rel, line, "inferred");
                    edge.Attrs["text"] = $"{verb} /{template.TrimStart('/')}";
                    edge.Attrs["via"] = via;
                }
            }

            if (ext is ".aspx" or ".ascx" or ".master" or ".asmx" or ".svc" or ".ashx")
            {
                e.Attrs["type"] = ext switch
                {
                    ".aspx" => "Web Forms page", ".ascx" => "Web Forms user control", ".master" => "Web Forms master page",
                    ".asmx" => "ASMX web service", ".svc" => "WCF service file", _ => "HTTP handler",
                };
                if (WebFormsDirective().Match(v.Text) is { Success: true } directive)
                    foreach (Match a in DirectiveAttribute().Matches(directive.Groups[2].Value))
                        if (a.Groups[1].Value.ToLowerInvariant() is "inherits" or "class" or "service" && Type(a.Groups[2].Value.Split(',')[0]) is { } behind)
                            facts.Edge(v.Id, "code_behind", behind.Id, v.Rel, LineOf(v.Text, directive.Index));
                // The file's own path is its address.
                if (ext is ".aspx" or ".asmx" or ".svc" or ".ashx") Serve("ANY", inProject, (string)e.Attrs["type"]!, 1);
            }
            else if (ext == ".razor")
            {
                var pages = PageDirective().Matches(v.Text);
                e.Attrs["type"] = pages.Count > 0 ? "Blazor page" : "Blazor component";
                foreach (Match p in pages)
                    if (p.Groups[1].Success) Serve("GET", Redact.Value(p.Groups[1].Value), "Blazor page", LineOf(v.Text, p.Index));
            }
            else
            {
                var page = PageDirective().Match(v.Text);
                var model = TypeDirective().Matches(v.Text).FirstOrDefault(m => m.Groups[1].Value == "model");
                var modelType = model != null ? Type(model.Groups[2].Value) : null;
                // Two pages can each have an IndexModel: the one meant is in the file beside the page (Index.cshtml.cs).
                if (model != null && facts.Entities.Values.FirstOrDefault(t => t.Kind == "class" && string.Equals(t.File, v.Rel + ".cs", StringComparison.OrdinalIgnoreCase) &&
                        t.Name.EndsWith("." + model.Groups[2].Value.Trim().Split('.')[^1], StringComparison.Ordinal)) is { } beside) modelType = beside;
                e.Attrs["type"] = page.Success ? "Razor page" : v.Name.StartsWith('_') ? "partial view or layout" : "view";
                if (page.Success && modelType != null) models[v.Id] = modelType;
                if (page.Success && inProject.IndexOf("Pages/", StringComparison.OrdinalIgnoreCase) is >= 0 and var pagesAt)
                {
                    var area = inProject.StartsWith("Areas/", StringComparison.OrdinalIgnoreCase) ? "/" + inProject.Split('/')[1] : "";
                    pageAt.TryAdd((v.ProjectDir, (area + inProject[(pagesAt + 5)..^Path.GetExtension(inProject).Length]).ToLowerInvariant()), v);
                }
                // _ViewStart gives its layout to every view of its folder that does not name one itself.
                if (v.Name.Equals("_ViewStart", StringComparison.OrdinalIgnoreCase) && SetsLayout().IsMatch(v.Text))
                {
                    e.Attrs["layout_for"] = v.Folder + "/";
                    var apart = views.Where(o => o.Id != v.Id && o.Rel.StartsWith(v.Folder + "/", StringComparison.OrdinalIgnoreCase) && !o.Name.StartsWith('_') && SetsLayout().IsMatch(o.Text))
                        .Select(o => o.Rel).Take(30).ToList();
                    if (apart.Count > 0) e.Attrs["layout_not_for"] = apart;
                }
                if (page.Success && RazorPageRoute(inProject, page.Groups[1].Success ? page.Groups[1].Value : null) is { } templates)
                {
                    // The page model says which verbs: OnGet, OnPostAsync, OnPostDelete ...
                    var handlers = modelType == null ? [] : members[modelType.Id].Select(id => facts.Entities[id]).Where(m => m.Kind == "method")
                        .Select(m => (Method: m, Verb: HandlerVerb(m.Name))).Where(h => h.Verb != null).ToList();
                    foreach (var template in templates)
                    {
                        if (handlers.Count == 0) Serve("ANY", template, "Razor page", LineOf(v.Text, page.Index));
                        foreach (var h in handlers)
                        {
                            // OnPostUpdate answers to the handler "Update": a part of the address when the page
                            // says {handler?}, else ?handler=Update on the same address.
                            var named = HandlerName(h.Method.Name);
                            var address = HandlerSlot().Replace(template, named.Length > 0 ? "/" + named : "").TrimStart('/');
                            Serve(h.Verb!, address, named.Length > 0 && address == template ? $"Razor page, handler {named}" : "Razor page", LineOf(v.Text, page.Index), h.Method.Id);
                        }
                    }
                }
            }

            foreach (Match m in TypeDirective().Matches(v.Text))
            {
                var outer = Type(m.Groups[2].Value);
                if (outer != null) facts.Edge(v.Id, m.Groups[1].Value == "model" ? "uses_model" : "inherits", outer.Id, v.Rel, LineOf(v.Text, m.Index));
                if (m.Groups[1].Value != "model") continue;
                if (outer == null) e.Attrs["model"] = Redact.Text(m.Groups[2].Value.Trim());
                // IEnumerable<CatalogItemViewModel>, PaginatedList<CatalogItem>: the page shows the repository's class inside.
                foreach (var inside in Arguments(m.Groups[2].Value))
                    if (Type(inside) is { } held && held.Id != outer?.Id)
                        facts.Edge(v.Id, "uses_model", held.Id, v.Rel, LineOf(v.Text, m.Index)).Attrs["as"] = Redact.Text(m.Groups[2].Value.Trim());
            }
            var asked = new List<string>();
            foreach (Match m in Inject().Matches(v.Text))
                if (Type(m.Groups[1].Value) is { } type) facts.Edge(v.Id, "injects", type.Id, v.Rel, LineOf(v.Text, m.Index)).Attrs["as"] = m.Groups[2].Value;
                else asked.Add($"{m.Groups[1].Value} {m.Groups[2].Value}"); // a type of the framework or a package: NavigationManager Nav, IOptions<T> Options
            if (asked.Count > 0) e.Attrs["injects_from_packages"] = asked.Distinct().ToList();
            // The words the page shows (buttons, links, headings, labels), so it is found by them: "Add to basket".
            if (Shown(v.Text) is { Length: > 0 } words) e.Attrs["text_words"] = words;

            foreach (Match m in Includes().Matches(v.Text))
            {
                var name = m.Groups.Cast<Group>().Skip(1).First(g => g.Success).Value;
                if (Find(views, v, name) is { } other && other.Id != v.Id) facts.Edge(v.Id, "includes", other.Id, v.Rel, LineOf(v.Text, m.Index));
            }
            if (ext == ".razor")
                foreach (Match m in ComponentTag().Matches(v.Text))
                    if (views.FirstOrDefault(o => o.Name == m.Groups[1].Value && o.Rel.EndsWith(".razor", StringComparison.OrdinalIgnoreCase) && o.Id != v.Id) is { } component)
                        facts.Edge(v.Id, "includes", component.Id, v.Rel, LineOf(v.Text, m.Index));

            // A view component invoked from the view: its Invoke method runs when the view is shown.
            foreach (Match m in ComponentCall().Matches(v.Text))
            {
                var invoked = m.Groups.Cast<Group>().Skip(1).First(g => g.Success).Value;
                var name = m.Groups[4].Success ? string.Concat(invoked.Split('-').Select(w => w.Length > 0 ? char.ToUpperInvariant(w[0]) + w[1..] : "")) : invoked[(invoked.LastIndexOf('.') + 1)..];
                if (name.EndsWith("ViewComponent", StringComparison.Ordinal) && name.Length > 13) name = name[..^13];
                bool Invokes(Entity t) => members[t.Id].Any(id => facts.Entities[id] is { Kind: "method" } x && Bare(x.Name) is var b && (b.EndsWith(".Invoke", StringComparison.Ordinal) || b.EndsWith(".InvokeAsync", StringComparison.Ordinal)));
                var component = byShort[name + "ViewComponent"].Concat(byShort[name]).Where(Invokes).OrderByDescending(t => t.File != null && t.File.StartsWith(v.ProjectDir + "/", StringComparison.OrdinalIgnoreCase)).FirstOrDefault();
                if (component == null) continue;
                foreach (var id in members[component.Id])
                    if (facts.Entities[id] is { Kind: "method" } invoke && Bare(invoke.Name) is var b && (b.EndsWith(".Invoke", StringComparison.Ordinal) || b.EndsWith(".InvokeAsync", StringComparison.Ordinal)))
                        facts.Edge(v.Id, "calls", invoke.Id, v.Rel, LineOf(v.Text, m.Index), "inferred").Attrs["via"] = "view component";
            }

            // Links and forms that point at a controller action.
            var own = v.Folder[(v.Folder.LastIndexOf('/') + 1)..]; // Views/Orders/Index.cshtml belongs to OrdersController
            foreach (Match m in TagWithAction().Matches(v.Text))
                Link(facts, byShort, members, v, TagController().Match(m.Value) is { Success: true } c ? c.Groups[1].Value : own, m.Groups[1].Value, LineOf(v.Text, m.Index));
            foreach (Match m in HelperLink().Matches(v.Text))
                Link(facts, byShort, members, v, m.Groups[2].Value, m.Groups[1].Value, LineOf(v.Text, m.Index));
        }

        // Links and forms that point at a Razor page: `<form asp-page="/Basket/Index" asp-page-handler="Update" method="post">`.
        foreach (var v in views.Where(v => v.Rel.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase)))
        foreach (Match m in TagWithPage().Matches(v.Text))
        {
            var inProject = v.ProjectDir.Length == 0 ? v.Rel : v.Rel[(v.ProjectDir.Length + 1)..];
            var at = inProject.IndexOf("Pages/", StringComparison.OrdinalIgnoreCase);
            var here = at < 0 ? "" : inProject[(at + 5)..inProject.LastIndexOf('/')]; // "/Basket" for Pages/Basket/Index.cshtml
            var area = TagArea().Match(m.Value) is { Success: true } a ? (a.Groups[1].Value.Length > 0 ? "/" + a.Groups[1].Value : "")
                : inProject.StartsWith("Areas/", StringComparison.OrdinalIgnoreCase) ? "/" + inProject.Split('/')[1] : "";
            View? target;
            if (TagPage().Match(m.Value) is { Success: true } named && named.Groups[1].Value.Length > 0)
            {
                var asked = named.Groups[1].Value;
                var path = asked.StartsWith('/') ? asked : here + "/" + asked.TrimStart('.', '/');
                target = pageAt.GetValueOrDefault((v.ProjectDir, (area + path).ToLowerInvariant()));
            }
            else target = models.ContainsKey(v.Id) || facts.Entities[v.Id].Attrs.GetValueOrDefault("type") as string == "Razor page" ? v : null; // a handler of the page itself
            if (target == null) continue;
            var tag = m.Groups[1].Value.ToLowerInvariant();
            var posts = tag is "button" or "input" || (tag == "form" && !(TagMethod().Match(m.Value) is { Success: true } how && how.Groups[1].Value.Equals("get", StringComparison.OrdinalIgnoreCase)));
            var handler = TagPageHandler().Match(m.Value) is { Success: true } h ? h.Groups[1].Value : "";
            var line = LineOf(v.Text, m.Index);
            var wanted = (posts ? "OnPost" : "OnGet") + handler;
            var method = models.TryGetValue(target.Id, out var model)
                ? members[model.Id].Select(id => facts.Entities[id]).FirstOrDefault(x => x.Kind == "method" && Bare(x.Name)[(Bare(x.Name).LastIndexOf('.') + 1)..] is var n && (n == wanted || n == wanted + "Async")) : null;
            if (method == null && target.Id == v.Id) continue;
            var link = facts.Edge(v.Id, "links_to", method?.Id ?? target.Id, v.Rel, line, "inferred");
            link.Attrs["via"] = $"{(posts ? "posts to" : "links to")} the page {target.Rel}{(handler.Length > 0 ? $", handler {handler}" : "")}";
        }

        // Web Forms: the addresses the route table gives to pages.
        foreach (var route in pageRoutes ?? [])
        {
            var wanted = route.Page.TrimStart('~', '/');
            var dir = ProjectDir(route.File);
            var page = views.FirstOrDefault(v => v.ProjectDir == dir && (v.ProjectDir.Length == 0 ? v.Rel : v.Rel[(v.ProjectDir.Length + 1)..]).Equals(wanted, StringComparison.OrdinalIgnoreCase));
            if (page == null) continue;
            foreach (var key in Routes.ServeKeys("ANY", route.Template))
            {
                var edge = facts.Edge(page.Id, "serves_http", facts.Entity($"http:route:{key}", "http_route", key).Id, route.File, route.Line);
                edge.Attrs["text"] = $"ANY /{route.Template.TrimStart('/')}";
                edge.Attrs["via"] = "Web Forms page, address from the route table";
            }
        }

        // An action renders the view named after it, or the one it names: Views/<Controller>/<Action>.cshtml.
        foreach (var call in viewCalls)
        {
            var controller = call.Controller.EndsWith("Controller", StringComparison.Ordinal) ? call.Controller[..^10] : call.Controller;
            var action = facts.Entities.TryGetValue(call.Owner, out var owner) ? owner.Name[(owner.Name.LastIndexOf('.') + 1)..] : "";
            var paren = action.IndexOf('(');
            if (paren > 0) action = action[..paren];
            if (action.EndsWith("Async", StringComparison.Ordinal) && action.Length > 5) action = action[..^5];
            var name = call.Name ?? action;
            var found = views.Where(v => v.Rel.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase) || v.Rel.EndsWith(".vbhtml", StringComparison.OrdinalIgnoreCase))
                .Where(v => v.Name.Equals(name, StringComparison.OrdinalIgnoreCase) || v.Rel.EndsWith(name.TrimStart('~', '/'), StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(v => v.Folder.EndsWith("/" + controller, StringComparison.OrdinalIgnoreCase))
                .ThenByDescending(v => v.Folder.EndsWith("/Shared", StringComparison.OrdinalIgnoreCase))
                .ThenByDescending(v => call.File.StartsWith(v.ProjectDir, StringComparison.OrdinalIgnoreCase) ? v.ProjectDir.Length : -1)
                .FirstOrDefault(v => v.Folder.EndsWith("/" + controller, StringComparison.OrdinalIgnoreCase) || v.Folder.EndsWith("/Shared", StringComparison.OrdinalIgnoreCase) || call.Name?.Contains('/') == true);
            if (found != null) facts.Edge(call.Owner, "renders", found.Id, call.File, call.Line, "inferred");
        }
    }

    static string Bare(string name) => name.IndexOf('(') is > 0 and var paren ? name[..paren] : name;

    [GeneratedRegex(@"/?\{handler\??\}")]
    private static partial Regex HandlerSlot();

    /// <summary>OnPostUpdateAsync is the handler "Update"; OnGet and OnPostAsync have no name.</summary>
    static string HandlerName(string method)
    {
        var name = method[(method.LastIndexOf('.') + 1)..];
        foreach (var prefix in new[] { "OnGet", "OnPost", "OnPut", "OnDelete", "OnPatch" })
            if (name.StartsWith(prefix, StringComparison.Ordinal)) name = name[prefix.Length..];
        return name.EndsWith("Async", StringComparison.Ordinal) ? name[..^5] : name;
    }

    static string? HandlerVerb(string method)
    {
        var name = method[(method.LastIndexOf('.') + 1)..];
        foreach (var (prefix, verb) in new[] { ("OnGet", "GET"), ("OnPost", "POST"), ("OnPut", "PUT"), ("OnDelete", "DELETE"), ("OnPatch", "PATCH") })
            if (name.StartsWith(prefix, StringComparison.Ordinal)) return verb;
        return null;
    }

    /// <summary>The addresses a Razor page answers to, from where its file is: Pages/Orders/Index.cshtml is
    /// /Orders and /Orders/Index; a template in @page is added to the end, or replaces it when it starts with /.</summary>
    static List<string>? RazorPageRoute(string inProject, string? template)
    {
        var path = inProject[..^Path.GetExtension(inProject).Length];
        var at = path.IndexOf("Pages/", StringComparison.OrdinalIgnoreCase);
        if (at < 0 || (at > 0 && path[at - 1] != '/')) return null;
        var area = path.StartsWith("Areas/", StringComparison.OrdinalIgnoreCase) ? path.Split('/')[1] + "/" : "";
        path = area + path[(at + 6)..];
        if (template is { Length: > 0 } && (template[0] == '/' || template[0] == '~')) return [template.TrimStart('~')];
        var tail = string.IsNullOrEmpty(template) ? "" : "/" + template;
        var routes = new List<string> { path + tail };
        if (path.EndsWith("/Index", StringComparison.OrdinalIgnoreCase)) routes.Add(path[..^6] + tail);
        else if (path.Equals("Index", StringComparison.OrdinalIgnoreCase)) routes.Add(tail);
        return routes;
    }

    /// <summary>The file a name in a view points at: "_Menu", "~/Views/Shared/_Layout.cshtml", "Controls/Cart.ascx".</summary>
    static View? Find(List<View> views, View from, string name)
    {
        var wanted = name.TrimStart('~', '/');
        if (wanted.Contains('.') && wanted.Contains('/'))
            return views.Where(v => v.Rel.EndsWith(wanted, StringComparison.OrdinalIgnoreCase)).OrderByDescending(v => v.ProjectDir == from.ProjectDir).FirstOrDefault();
        var file = Path.GetFileNameWithoutExtension(wanted.Contains('.') ? wanted : wanted + ".x");
        if (name.Contains('.') && !name.Contains('/')) file = Path.GetFileNameWithoutExtension(name);
        return views.Where(v => v.Name.Equals(file, StringComparison.OrdinalIgnoreCase) && v.ProjectDir == from.ProjectDir)
            .OrderByDescending(v => v.Folder == from.Folder).ThenByDescending(v => v.Folder.EndsWith("/Shared", StringComparison.OrdinalIgnoreCase)).FirstOrDefault();
    }

    static void Link(Facts facts, ILookup<string, Entity> byShort, ILookup<string, string> members, View v, string controller, string action, int line)
    {
        var classes = byShort[controller + "Controller"].ToList();
        if (classes.Count != 1) return;
        var prefix = classes[0].Name + "." + action;
        foreach (var id in members[classes[0].Id])
            if (facts.Entities[id] is { Kind: "method" } m && (m.Name == prefix || m.Name == prefix + "Async"))
                facts.Edge(v.Id, "links_to", m.Id, v.Rel, line, "inferred");
    }
}
