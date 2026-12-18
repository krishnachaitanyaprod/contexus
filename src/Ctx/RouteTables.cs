using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Ctx;

/// <summary>
/// The route table an application writes for its controllers: `routes.MapRoute("default",
/// "{controller=Catalog}/{action=Index}/{id?}")`. A controller without route attributes answers to these
/// templates, so they are read before the controllers are. Read from the words of the call, which are the
/// same whether or not the project loaded with the build.
/// </summary>
static class RouteTables
{
    /// <param name="Defaults">What a part of the address is when it is left out: controller, action, id.</param>
    public sealed record Template(string Text, Dictionary<string, string?> Defaults, bool WebApi, string? Name = null);

    static readonly string[] Calls = ["MapRoute", "MapControllerRoute", "MapAreaControllerRoute", "MapHttpRoute", "MapDefaultControllerRoute"];
    static readonly string[] Names = ["url", "template", "pattern", "routeTemplate"];

    public static List<Template> Read(Compilation compilation)
    {
        var found = new List<Template>();
        foreach (var tree in compilation.SyntaxTrees.OrderBy(t => t.FilePath, StringComparer.Ordinal))
        {
            if (tree is not CSharpSyntaxTree || !tree.TryGetText(out var text) || !Calls.Any(c => text.ToString().Contains(c, StringComparison.Ordinal))) continue;
            foreach (var call in tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>())
            {
                var name = call.Expression switch { MemberAccessExpressionSyntax m => m.Name.Identifier.ValueText, IdentifierNameSyntax i => i.Identifier.ValueText, _ => "" };
                if (!Calls.Contains(name)) continue;
                if (name == "MapDefaultControllerRoute") { found.Add(Make("{controller=Home}/{action=Index}/{id?}", null, false)); continue; }
                var args = call.ArgumentList.Arguments;
                var written = args.FirstOrDefault(a => a.NameColon != null && Names.Contains(a.NameColon.Name.Identifier.ValueText))
                              ?? args.Where(a => a.NameColon == null).Skip(name == "MapAreaControllerRoute" ? 2 : 1).FirstOrDefault();
                if (written?.Expression is not LiteralExpressionSyntax { Token.Value: string template }) continue;
                var defaults = args.Select(a => a.Expression).OfType<AnonymousObjectCreationExpressionSyntax>().FirstOrDefault();
                var called = (args.FirstOrDefault(a => a.NameColon?.Name.Identifier.ValueText == "name") ?? args.FirstOrDefault(a => a.NameColon == null))?.Expression is LiteralExpressionSyntax { Token.Value: string routeName } && routeName != template ? routeName : null;
                found.Add(Make(template, defaults, name == "MapHttpRoute") with { Name = called });
            }
        }
        return found.DistinctBy(t => (t.Text, t.WebApi)).ToList();
    }

    static Template Make(string template, AnonymousObjectCreationExpressionSyntax? defaults, bool webApi)
    {
        var values = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        foreach (var part in template.Split('/'))
            if (part.StartsWith('{') && part.IndexOf('=') is > 0 and var eq) values[part[1..eq]] = part[(eq + 1)..].TrimEnd('}', '?');
        foreach (var d in defaults?.Initializers ?? [])
            if (d.NameEquals != null) values[d.NameEquals.Name.Identifier.ValueText] = (d.Expression as LiteralExpressionSyntax)?.Token.Value as string;
        return new Template(template, values, webApi);
    }

    /// <summary>The addresses a controller action has under one template, longest first: with the action,
    /// without it when it is the default one, and the bare prefix when the controller is the default too.
    /// Empty when the template is for another controller or action.</summary>
    public static List<string> For(Template t, string controller, string action)
    {
        var parts = new List<string>();
        int controllerAt = -1, actionAt = -1;
        foreach (var raw in t.Text.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            var name = raw.StartsWith('{') ? raw.Trim('{', '}').Split('=', ':', '?')[0].TrimStart('*') : "";
            if (name.Equals("controller", StringComparison.OrdinalIgnoreCase)) { controllerAt = parts.Count; parts.Add(controller); }
            else if (name.Equals("action", StringComparison.OrdinalIgnoreCase)) { actionAt = parts.Count; parts.Add(action); }
            // `id = UrlParameter.Optional` in the defaults makes {id} a part that can be left out.
            else if (name.Length > 0 && t.Defaults.ContainsKey(name) && !raw.Contains('?') && !raw.Contains('=')) parts.Add("{" + name + "?}");
            else parts.Add(raw);
        }
        bool Is(string key, string value) => t.Defaults.GetValueOrDefault(key) is { } d && d.Equals(value, StringComparison.OrdinalIgnoreCase);
        if (controllerAt < 0 && !Is("controller", controller)) return [];
        if (actionAt < 0 && !t.WebApi && !Is("action", action)) return [];
        var list = new List<string> { string.Join('/', parts) };
        if (actionAt >= 0 && Is("action", action))
        {
            list.Add(string.Join('/', parts.Take(actionAt)));
            if (controllerAt >= 0 && controllerAt < actionAt && Is("controller", controller)) list.Add(string.Join('/', parts.Take(controllerAt)));
        }
        return list.Distinct().ToList();
    }
}
