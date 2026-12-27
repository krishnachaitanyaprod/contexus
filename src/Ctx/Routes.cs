using System.Text;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Operations;

namespace Ctx;

/// <summary>
/// HTTP routes in one comparable form, so "the code calls GET /orders/5" in one repository can be matched
/// with "the code serves GET /orders/{id:int}" in another. A key is the verb and the path in lower case,
/// with every variable part written as {}.
/// </summary>
public static partial class Routes
{
    [GeneratedRegex(@"^(?:[A-Za-z][A-Za-z0-9+.\-]*|\{\})://([^/?#]*)(.*)$", RegexOptions.Singleline)]
    private static partial Regex Absolute();

    /// <summary>The keys a route template answers to: one, or several when its last parts are optional.</summary>
    public static List<string> ServeKeys(string verb, string template)
    {
        var segments = new List<string>();
        var firstOptional = -1;
        foreach (var raw in template.TrimStart('~').Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (!raw.Contains('{')) { segments.Add(raw.ToLowerInvariant()); firstOptional = -1; continue; }
            if (raw.Contains("{*", StringComparison.Ordinal)) { segments.Add("{*}"); break; }
            var optional = raw.EndsWith("?}", StringComparison.Ordinal) || raw.Contains('=');
            if (!optional) firstOptional = -1;
            else if (firstOptional < 0) firstOptional = segments.Count;
            segments.Add("{}");
        }
        var keys = new List<string> { Key(verb, segments) };
        if (firstOptional >= 0)
            for (var n = segments.Count - 1; n >= firstOptional; n--) keys.Add(Key(verb, segments.Take(n)));
        return keys;
    }

    static string Key(string verb, IEnumerable<string> segments) => $"{verb} /{string.Join('/', segments)}";

    /// <summary>
    /// The path of an address as the code wrote it, where {} stands for a part only known when the program runs.
    /// The host is returned when it is written out; the path is null when no fixed part of it is in the code.
    /// </summary>
    public static (string? Host, string? Path) CallPath(string raw)
    {
        var s = raw.Trim();
        string? host = null;
        if (Absolute().Match(s) is { Success: true } m)
        {
            host = m.Groups[1].Value;
            host = host[(host.LastIndexOf('@') + 1)..]; // a user name or password in front of the host is not part of it
            s = m.Groups[2].Value;
        }
        else if (s.StartsWith("{}", StringComparison.Ordinal)) s = s[2..]; // a base address held in a variable
        var cut = s.IndexOfAny(['?', '#']);
        if (cut >= 0) s = s[..cut];
        var segments = s.Split('/', StringSplitOptions.RemoveEmptyEntries)
            .Select(x => x.Contains("{}", StringComparison.Ordinal) ? "{}" : x.ToLowerInvariant()).ToList();
        if (host is { Length: 0 } || host?.Contains("{}", StringComparison.Ordinal) == true) host = null;
        return segments.Any(x => x != "{}") ? (host, "/" + string.Join('/', segments)) : (host, null);
    }

    /// <summary>
    /// The host of an address that is written out and has no path at all (http://localhost:3000, https://api.example.com/),
    /// else null: not an address with a part only known when the program runs, and not a path without a host.
    /// </summary>
    public static string? RootHost(string raw)
    {
        if (raw.Contains("{}", StringComparison.Ordinal) || Absolute().Match(raw.Trim()) is not { Success: true } m) return null;
        var host = m.Groups[1].Value;
        host = host[(host.LastIndexOf('@') + 1)..];
        var rest = m.Groups[2].Value;
        var cut = rest.IndexOfAny(['?', '#']);
        if (cut >= 0) rest = rest[..cut];
        return host.Length > 0 && rest.Split('/', StringSplitOptions.RemoveEmptyEntries).Length == 0 ? host : null;
    }

    static (string Verb, string[] Path) Split(string key)
    {
        var space = key.IndexOf(' ');
        return space < 0 ? ("ANY", []) : (key[..space], key[(space + 1)..].Split('/', StringSplitOptions.RemoveEmptyEntries));
    }

    static bool Verbs(string a, string b) => a == b || a == "ANY" || b == "ANY";

    /// <summary>
    /// Whether a call reaches a served route: -1 when it does not, otherwise a score that is higher the more
    /// fixed parts agree (so /orders/summary beats /orders/{} for a call to /orders/summary). A served route
    /// whose prefix is not known (partial) is compared with the end of the call.
    /// </summary>
    public static int Match(string call, string serve, bool partial)
    {
        var (cv, cp) = Split(call);
        var (sv, sp) = Split(serve);
        if (!Verbs(cv, sv)) return -1;
        if (partial)
        {
            if (cp.Length < sp.Length) return -1;
            cp = cp[^sp.Length..];
        }
        var score = 0;
        for (var i = 0; i < sp.Length; i++)
        {
            if (sp[i] == "{*}") return score;
            if (i >= cp.Length) return -1;
            // A fixed word that agrees counts most; a variable part met by a variable part counts more than
            // a variable part met by a fixed word (items/{id} is not the answer to items/by).
            if (sp[i] == cp[i]) score += sp[i] != "{}" ? 4 : 1;
            else if (sp[i] != "{}" && cp[i] != "{}") return -1;
        }
        return cp.Length == sp.Length ? score : -1;
    }

    /// <summary>A looser test for a call whose client has a base address that is not in the code: the call's
    /// path is the end of the served path ("orders/5" against "/api/orders/{}").</summary>
    public static bool EndsWith(string call, string serve)
    {
        var (cv, cp) = Split(call);
        var (sv, sp) = Split(serve);
        if (!Verbs(cv, sv) || cp.Length >= sp.Length || cp.Length == 0) return false;
        var tail = sp[^cp.Length..];
        var fixedParts = 0;
        for (var i = 0; i < cp.Length; i++)
        {
            if (tail[i] == "{*}") return false;
            if (tail[i] == cp[i]) { if (cp[i] != "{}") fixedParts++; }
            else if (tail[i] != "{}" && cp[i] != "{}") return false;
        }
        return fixedParts > 0;
    }
}

/// <summary>Works out the text of a string the code builds, as far as the code itself says it.</summary>
static class Eval
{
    public static IOperation? Strip(IOperation? op)
    {
        while (true)
        {
            switch (op)
            {
                case IConversionOperation c: op = c.Operand; continue;
                case IParenthesizedOperation p: op = p.Operand; continue;
                case IArgumentOperation a: op = a.Value; continue;
                default: return op;
            }
        }
    }

    /// <summary>A string written out as a constant, or null.</summary>
    public static string? Constant(IOperation? op) =>
        Strip(op)?.ConstantValue is { HasValue: true, Value: string s } ? s : null;

    // A part of a string that comes from configuration is not known while the code is read (the config files
    // and the options classes are put together afterwards), so it is written as a marker and filled in later:
    //   \u0001C:Section:Key\u0001                       a config key
    //   \u0001O:<type id>\u0002Property\u0002default\u0001      a property of a class that may be bound to a config section
    const char Mark = '\u0001', Sep = '\u0002';

    static string ConfigKey(string key) => $"{Mark}C:{key}{Mark}";

    /// <summary>Fills in the parts that come from configuration. `lookup` is given a config key, or a type id
    /// and a property name, and returns the value or null. What stays unknown becomes {}.</summary>
    public static string Resolve(string text, Func<string, string?> key, Func<string, string, string?> option, List<string>? used = null)
    {
        if (!text.Contains(Mark)) return text;
        var parts = text.Split(Mark);
        var sb = new StringBuilder();
        for (var i = 0; i < parts.Length; i++)
        {
            if (i % 2 == 0) { sb.Append(parts[i]); continue; }
            string? value = null;
            if (parts[i].StartsWith("C:", StringComparison.Ordinal))
            {
                value = key(parts[i][2..]);
                if (value != null) used?.Add(parts[i][2..]);
            }
            else if (parts[i].StartsWith("O:", StringComparison.Ordinal) && parts[i][2..].Split(Sep) is { Length: 3 } o)
            {
                value = option(o[0], o[1]);
                if (value != null) used?.Add(o[1]);
                else if (o[2].Length > 0) value = o[2];
            }
            sb.Append(value ?? "{}");
        }
        return sb.ToString();
    }

    /// <summary>The first part of a text that stands for a parameter of a method: where it is, and which
    /// parameter of which method. Null when there is none.</summary>
    public static (int Start, int Length, string Method, int Ordinal)? Parameter(string text)
    {
        for (var from = 0; ;)
        {
            var start = text.IndexOf(Mark, from);
            if (start < 0) return null;
            var end = text.IndexOf(Mark, start + 1);
            if (end < 0) return null;
            var inner = text.AsSpan(start + 1, end - start - 1);
            if (inner.StartsWith("P:") && inner[2..].ToString().Split(Sep) is { Length: 2 } parts && int.TryParse(parts[1], out var ordinal))
                return (start, end - start + 1, parts[0], ordinal);
            from = end + 1;
        }
    }

    /// <summary>The text with every part that comes from configuration left unknown.</summary>
    public static string? Plain(string? text) => text == null ? null : Resolve(text, _ => null, (_, _) => null);

    /// <summary>The string an expression evaluates to, with {} where a part is only known when the program
    /// runs. Null when nothing of it is known.</summary>
    public static string? Text(IOperation? op, int depth = 0)
    {
        op = Strip(op);
        if (op == null || depth > 6) return null;
        if (op.ConstantValue is { HasValue: true, Value: string constant })
            return op is IFieldReferenceOperation named && Redact.SecretName(named.Field.Name) ? null : constant;
        switch (op)
        {
            case IInterpolatedStringOperation interpolated:
                var sb = new StringBuilder();
                foreach (var part in interpolated.Parts)
                {
                    if (part is IInterpolatedStringTextOperation text) sb.Append(Text(text.Text, depth + 1) ?? "");
                    else if (part is IInterpolationOperation hole) sb.Append(Text(hole.Expression, depth + 1) ?? "{}");
                    else sb.Append("{}");
                }
                return sb.ToString();
            case IBinaryOperation { OperatorKind: BinaryOperatorKind.Add or BinaryOperatorKind.Concatenate } binary:
                var left = Text(binary.LeftOperand, depth + 1);
                var right = Text(binary.RightOperand, depth + 1);
                return left == null && right == null ? null : (left ?? "{}") + (right ?? "{}");
            case ICoalesceOperation coalesce: // config["x"] ?? "default"
                return Text(coalesce.Value, depth + 1) ?? Text(coalesce.WhenNull, depth + 1);
            case IObjectCreationOperation { Type.Name: "Uri" } uri:
                return Text(uri.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit)?.Value, depth + 1);
            // A variable whose name says it holds a secret is treated as unknown: its value is never copied.
            case ILocalReferenceOperation local:
                return Redact.SecretName(local.Local.Name) ? null : Text(Initializer(local.Local, op.SemanticModel), depth + 1);
            case IFieldReferenceOperation { Field.IsReadOnly: true } field:
                return Redact.SecretName(field.Field.Name) ? null
                    : Text(Initializer(field.Field, op.SemanticModel) ?? SetInConstructor(field.Field, op.SemanticModel), depth + 1);
            // What the method is given by its caller: filled in from the callers once every project is read.
            case IParameterReferenceOperation { Parameter: { Type.SpecialType: SpecialType.System_String, ContainingSymbol: IMethodSymbol
                { MethodKind: MethodKind.Ordinary or MethodKind.Constructor or MethodKind.ExplicitInterfaceImplementation } method } parameter }
                when !Redact.SecretName(parameter.Name):
                return $"{Mark}P:{CoreReader.IdOf(method)}{Sep}{parameter.Ordinal}{Mark}";
            case IInvocationOperation call:
                return Call(call, depth);
            case IPropertyReferenceOperation property:
                return Property(property, depth);
        }
        return null;
    }

    static string? Call(IInvocationOperation call, int depth)
    {
        var name = call.TargetMethod.Name;
        IOperation? Arg(string n) => call.Arguments.FirstOrDefault(a => a.ArgumentKind == ArgumentKind.Explicit && a.Parameter?.Name == n)?.Value;
        if (name == "ToString" && call.Arguments.Length == 0) return Text(call.Instance, depth + 1);
        if (name == "GetEnvironmentVariable" && call.TargetMethod.ContainingType?.Name == "Environment" && Constant(Arg("variable")) is { } variable)
            return Redact.SecretName(variable) ? null : ConfigKey(variable.Replace("__", ":"));
        if (name is "GetValue" or "GetConnectionString" && BodyNotes.Section(BodyNotes.Receiver(call)) is { } section && Constant(Arg(name == "GetValue" ? "key" : "name")) is { } key)
        {
            var full = name == "GetConnectionString" ? "ConnectionStrings:" + key : section.Length == 0 ? key : section + ":" + key;
            return Redact.SecretName(full) ? null : ConfigKey(full);
        }
        return null;
    }

    /// <summary>typeof(T).Name, T a type parameter of the class: the name of the type a closed use gives it.</summary>
    public static string? TypeName(IOperation? op) =>
        Strip(op) is IPropertyReferenceOperation { Property: { Name: "Name", ContainingType.Name: "Type" or "MemberInfo" }, Instance: var on }
        && Strip(on) is ITypeOfOperation { TypeOperand: ITypeParameterSymbol { TypeParameterKind: TypeParameterKind.Type } t } ? $"{Mark}T:{t.Ordinal}{Mark}" : null;

    /// <summary>Puts the type arguments of a closed use in place of their markers.</summary>
    public static string Close(string text, IReadOnlyList<string> args)
    {
        for (var k = 0; k < args.Count; k++) text = text.Replace($"{Mark}T:{k}{Mark}", args[k]);
        return text;
    }

    /// <summary>The type arguments a text is named after.</summary>
    public static IEnumerable<string> NamedAfter(string text, IReadOnlyList<string> args) =>
        args.Where((_, k) => text.Contains($"{Mark}T:{k}{Mark}", StringComparison.Ordinal));

    public static bool HasTypeName(string? text) => text != null && text.Contains(Mark + "T:", StringComparison.Ordinal);

    static string? Property(IPropertyReferenceOperation property, int depth)
    {
        var p = property.Property;
        if (Redact.SecretName(p.Name)) return null;
        if (TypeName(property) is { } typeName) return typeName;
        if (p.IsIndexer)
        {
            if (property.Arguments.Length != 1 || Constant(property.Arguments[0].Value) is not { } key || Redact.SecretName(key)) return null;
            if (BodyNotes.Section(property.Instance) is { } section) return ConfigKey(section.Length == 0 ? key : section + ":" + key);
            return Strip(property.Instance) is IPropertyReferenceOperation { Property: { Name: "AppSettings", ContainingType.Name: "ConfigurationManager" or "WebConfigurationManager" } }
                ? ConfigKey("appSettings:" + key) : null;
        }
        if (p.Name == "Value" && p.ContainingType?.Name == "IConfigurationSection") // config.GetSection("A:B").Value
            return BodyNotes.Section(property.Instance) is { Length: > 0 } whole ? ConfigKey(whole) : null;
        if (p.IsReadOnly && (Initializer(p, property.SemanticModel) ?? SetInConstructor(p, property.SemanticModel)) is { } set)
            return Text(set, depth + 1);
        // protected string Table { get; private set; } = typeof(T).Name;
        if (TypeName(Initializer(p, property.SemanticModel)) is { } named) return named;
        // A settable property of a class in this code: it may be an options class filled from configuration.
        if (p.Type.SpecialType != SpecialType.System_String && p.Type.Name != "Uri") return null;
        if (p.ContainingType is not { TypeKind: TypeKind.Class } owner || !owner.Locations.Any(l => l.IsInSource) || p.IsStatic) return null;
        var fallback = Plain(Text(Initializer(p, property.SemanticModel), depth + 1)) ?? "";
        return $"{Mark}O:{CoreReader.IdOf(owner)}{Sep}{p.Name}{Sep}{fallback}{Mark}";
    }

    /// <summary>The value a local, field or property is declared with, in C# or Visual Basic.</summary>
    public static IOperation? Initializer(ISymbol symbol, SemanticModel? model)
    {
        if (model == null) return null;
        var node = symbol.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax();
        for (var i = 0; node != null && i < 2; i++, node = node.Parent)
        {
            var clause = node.ChildNodes().FirstOrDefault(n => n.GetType().Name is { } name &&
                (name.StartsWith("EqualsValue", StringComparison.Ordinal) || name.StartsWith("ArrowExpressionClause", StringComparison.Ordinal)));
            if (clause?.ChildNodes().LastOrDefault() is not { } value) continue;
            return Operation(value, model);
        }
        return null;
    }

    static IOperation? Operation(SyntaxNode node, SemanticModel model)
    {
        try
        {
            var m = node.SyntaxTree == model.SyntaxTree ? model : model.Compilation.GetSemanticModel(node.SyntaxTree);
            return m.GetOperation(node);
        }
        catch (ArgumentException) { return null; } // declared in another compilation
    }

    /// <summary>The value a field or property is given in a constructor of its class, when there is exactly
    /// one such place: `_queue = options.Value.QueueName;`.</summary>
    static IOperation? SetInConstructor(ISymbol member, SemanticModel? model)
    {
        if (model == null || member.ContainingType == null) return null;
        SyntaxNode? found = null;
        foreach (var reference in member.ContainingType.DeclaringSyntaxReferences)
        foreach (var node in reference.GetSyntax().DescendantNodes())
        {
            if (node.GetType().Name is not ("AssignmentExpressionSyntax" or "AssignmentStatementSyntax")) continue;
            var sides = node.ChildNodes().ToList();
            if (sides.Count != 2) continue;
            var left = sides[0].ToString();
            if (left != member.Name && left != "this." + member.Name && left != "Me." + member.Name) continue;
            if (!node.Ancestors().Any(a => a.GetType().Name is "ConstructorDeclarationSyntax" or "ConstructorBlockSyntax")) continue;
            if (found != null) return null; // set in more than one place: not one value
            found = sides[1];
        }
        return found == null ? null : Operation(found, model);
    }
}
