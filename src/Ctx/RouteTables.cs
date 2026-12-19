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
            // const string AdminArea = "Admin": a constant the compiler knows stands for its value.
            SemanticModel? model = null;
            string? Constant(ExpressionSyntax e)
            {
                if (e is LiteralExpressionSyntax { Token.Value: string s }) return s;
                try { return (model ??= compilation.GetSemanticModel(tree)).GetConstantValue(e) is { HasValue: true, Value: string v } ? v : null; }
                catch (ArgumentException) { return null; }
            }
            foreach (var call in tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>())
            {
                var name = call.Expression switch { MemberAccessExpressionSyntax m => m.Name.Identifier.ValueText, IdentifierNameSyntax i => i.Identifier.ValueText, _ => "" };
                if (!Calls.Contains(name)) continue;
                if (name == "MapDefaultControllerRoute") { found.Add(Make("{controller=Home}/{action=Index}/{id?}", null, false)); continue; }
                var args = call.ArgumentList.Arguments;
                var written = args.FirstOrDefault(a => a.NameColon != null && Names.Contains(a.NameColon.Name.Identifier.ValueText))
                              ?? args.Where(a => a.NameColon == null).Skip(name == "MapAreaControllerRoute" ? 2 : 1).FirstOrDefault();
                if (Pattern(written?.Expression, Constant) is not { } template) continue;
                var defaults = args.Select(a => a.Expression).OfType<AnonymousObjectCreationExpressionSyntax>().FirstOrDefault();
                var called = (args.FirstOrDefault(a => a.NameColon?.Name.Identifier.ValueText == "name") ?? args.FirstOrDefault(a => a.NameColon == null))?.Expression is LiteralExpressionSyntax { Token.Value: string routeName } && routeName != template ? routeName : null;
                var made = Make(template, defaults, name == "MapHttpRoute") with { Name = called };
                // MapAreaControllerRoute(name, "Admin", pattern): every address it makes is in that area.
                if (name == "MapAreaControllerRoute" && (args.FirstOrDefault(a => a.NameColon?.Name.Identifier.ValueText == "areaName") ?? args.Where(a => a.NameColon == null).Skip(1).FirstOrDefault())?.Expression is { } areaArg && Constant(areaArg) is { } areaName)
                    made.Defaults["area"] = areaName;
                found.Add(made);
            }
        }
        return found.DistinctBy(t => (t.Text, t.WebApi)).ToList();
    }

    /// <summary>The pattern as written: a string, or an interpolated one ($"{lang}/login/") where a part the reader cannot
    /// work out that stands as a whole segment is left out, as a language segment that is empty by default is.</summary>
    static string? Pattern(ExpressionSyntax? e, Func<ExpressionSyntax, string?> constant)
    {
        if (e == null) return null;
        if (e is not InterpolatedStringExpressionSyntax interpolated) return constant(e);
        var text = new System.Text.StringBuilder();
        foreach (var c in interpolated.Contents)
            text.Append(c switch
            {
                InterpolatedStringTextSyntax t => t.TextToken.ValueText.Replace("{{", "{").Replace("}}", "}"),
                InterpolationSyntax i when constant(i.Expression) is { } v => v,
                _ => "\u0001",
            });
        var parts = text.ToString().Split('/').Where(p => p != "\u0001").Select(p => p.Replace("\u0001", "{value}"));
        return string.Join('/', parts);
    }

    /// <summary>A convention that puts every attribute-routed controller under one prefix: options.Conventions.Add(new
    /// ApiRoutePrefixConvention(config["ApiPrefix"] ?? "api")), whose Apply combines new RouteAttribute(prefix) with each route.
    /// The default when the value comes from a setting.</summary>
    public static string? ConventionPrefix(Compilation compilation)
    {
        var classes = new Dictionary<string, int>(StringComparer.Ordinal);   // the convention -> its parameter that becomes the route
        foreach (var tree in compilation.SyntaxTrees)
        {
            if (!tree.TryGetText(out var text) || !text.ToString().Contains("CombineAttributeRouteModel", StringComparison.Ordinal)) continue;
            foreach (var cls in tree.GetRoot().DescendantNodes().OfType<ClassDeclarationSyntax>())
            {
                if (!cls.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(i => i.Expression.ToString().EndsWith("CombineAttributeRouteModel", StringComparison.Ordinal))) continue;
                var parameters = (cls.ParameterList ?? cls.Members.OfType<ConstructorDeclarationSyntax>().FirstOrDefault()?.ParameterList)?.Parameters.Select(p => p.Identifier.ValueText).ToList() ?? [];
                foreach (var o in cls.DescendantNodes().OfType<ObjectCreationExpressionSyntax>().Where(o => o.Type.ToString() is "RouteAttribute" or "Route"))
                    if (o.ArgumentList?.Arguments.FirstOrDefault()?.Expression is IdentifierNameSyntax id && parameters.IndexOf(id.Identifier.ValueText) is >= 0 and var at)
                        classes[cls.Identifier.ValueText] = at;
            }
        }
        if (classes.Count == 0) return null;
        foreach (var tree in compilation.SyntaxTrees)
        {
            if (!tree.TryGetText(out var text) || !text.ToString().Contains("Conventions", StringComparison.Ordinal)) continue;
            foreach (var o in tree.GetRoot().DescendantNodes().OfType<ObjectCreationExpressionSyntax>())
                if ((o.Type is SimpleNameSyntax n ? n.Identifier.ValueText : o.Type is QualifiedNameSyntax q ? q.Right.Identifier.ValueText : o.Type.ToString()) is var type && classes.TryGetValue(type, out var at)
                    && o.Parent?.Parent?.Parent is InvocationExpressionSyntax { Expression: MemberAccessExpressionSyntax { Name.Identifier.ValueText: "Add" or "Insert" } m } && m.Expression.ToString().EndsWith("Conventions", StringComparison.Ordinal))
                    return Value(o.ArgumentList?.Arguments.ElementAtOrDefault(at)?.Expression) is { } v ? v.Trim('/') : "{prefix}";
        }
        return null;

        static string? Value(ExpressionSyntax? e) => e switch
        {
            LiteralExpressionSyntax { Token.Value: string s } => s,
            BinaryExpressionSyntax b when b.IsKind(SyntaxKind.CoalesceExpression) => Value(b.Right),
            ParenthesizedExpressionSyntax p => Value(p.Expression),
            _ => null,
        };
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
    public static List<string> For(Template t, string controller, string action, string? area = null)
    {
        var parts = new List<string>();
        int controllerAt = -1, actionAt = -1;
        var hasArea = false;
        foreach (var raw in t.Text.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            var name = raw.StartsWith('{') ? raw.Trim('{', '}').Split('=', ':', '?')[0].TrimStart('*') : "";
            if (name.Equals("area", StringComparison.OrdinalIgnoreCase))
            {
                if (area == null) return [];
                hasArea = true;
                parts.Add(area);
            }
            else if (name.Equals("controller", StringComparison.OrdinalIgnoreCase)) { controllerAt = parts.Count; parts.Add(controller); }
            else if (name.Equals("action", StringComparison.OrdinalIgnoreCase)) { actionAt = parts.Count; parts.Add(action); }
            // `id = UrlParameter.Optional` in the defaults makes {id} a part that can be left out.
            else if (name.Length > 0 && t.Defaults.ContainsKey(name) && !raw.Contains('?') && !raw.Contains('=')) parts.Add("{" + name + "?}");
            else parts.Add(raw);
        }
        bool Is(string key, string value) => t.Defaults.GetValueOrDefault(key) is { } d && d.Equals(value, StringComparison.OrdinalIgnoreCase);
        // A route with no area reaches only controllers with none; one pinned to an area, only that area's.
        if (!hasArea && (t.Defaults.GetValueOrDefault("area") is { } pinned ? area == null || !pinned.Equals(area, StringComparison.OrdinalIgnoreCase) : area != null)) return [];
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
