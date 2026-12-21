using System.Collections.Concurrent;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Diagnostics;

namespace Ctx;

/// <summary>if (result is null) { ... } right after a method of this repository that never returns null:
/// by this analysis that block does not run. What it calls and throws is kept in the store and marked, never dropped.</summary>
static class NullChecks
{
    public static void Inspect(SyntaxNodeAnalysisContext c, ISymbol? owner,
                               ConcurrentBag<(ISymbol Owner, IMethodSymbol Target, Location Block)> branches,
                               ConcurrentBag<(IMethodSymbol Method, bool Never)> returns)
    {
        if (owner == null || c.IsGeneratedCode) return;
        switch (c.Node)
        {
            case IfStatementSyntax ifs when Tested(ifs.Condition) is { } name:
                if (c.SemanticModel.GetSymbolInfo(name, c.CancellationToken).Symbol is not ILocalSymbol local) return;
                if (local.DeclaringSyntaxReferences is not [var r] || r.GetSyntax(c.CancellationToken) is not VariableDeclaratorSyntax { Initializer.Value: var init }) return;
                // Set again somewhere, or handed out by ref: the value tested may come from elsewhere.
                var scope = ifs.Ancestors().FirstOrDefault(a => a is BaseMethodDeclarationSyntax or LocalFunctionStatementSyntax or AccessorDeclarationSyntax or AnonymousFunctionExpressionSyntax);
                if (scope == null || scope.DescendantNodes().Any(n =>
                        n is AssignmentExpressionSyntax { Left: IdentifierNameSyntax id } && id.Identifier.ValueText == local.Name ||
                        n is ArgumentSyntax { Expression: IdentifierNameSyntax arg } a && a.RefKindKeyword.RawKind != 0 && arg.Identifier.ValueText == local.Name)) return;
                if (c.SemanticModel.GetSymbolInfo(Call(init), c.CancellationToken).Symbol is IMethodSymbol m)
                    branches.Add((owner, m.OriginalDefinition, ifs.Statement.GetLocation()));
                return;
            case MethodDeclarationSyntax md when NeverReturnsNull(md, c.SemanticModel, c.CancellationToken) is { } never &&
                                                 c.SemanticModel.GetDeclaredSymbol(md, c.CancellationToken) is { } method:
                returns.Add((method, never));
                return;
        }
    }

    /// <summary>x is null, x == null, null == x: the name tested.</summary>
    static IdentifierNameSyntax? Tested(ExpressionSyntax e) => Strip(e) switch
    {
        IsPatternExpressionSyntax { Pattern: ConstantPatternSyntax { Expression: var k } } p when IsNull(k) => Strip(p.Expression) as IdentifierNameSyntax,
        BinaryExpressionSyntax b when b.IsKind(SyntaxKind.EqualsExpression) && IsNull(b.Right) => Strip(b.Left) as IdentifierNameSyntax,
        BinaryExpressionSyntax b when b.IsKind(SyntaxKind.EqualsExpression) && IsNull(b.Left) => Strip(b.Right) as IdentifierNameSyntax,
        _ => null,
    };

    static ExpressionSyntax Strip(ExpressionSyntax e)
    {
        while (e is ParenthesizedExpressionSyntax p) e = p.Expression;
        return e;
    }

    static bool IsNull(ExpressionSyntax e) => Strip(e).IsKind(SyntaxKind.NullLiteralExpression);

    /// <summary>await x.FooAsync(...).ConfigureAwait(false): the call.</summary>
    static ExpressionSyntax Call(ExpressionSyntax e)
    {
        e = Strip(e);
        if (e is AwaitExpressionSyntax a) e = Strip(a.Expression);
        if (e is InvocationExpressionSyntax { Expression: MemberAccessExpressionSyntax { Name.Identifier.ValueText: "ConfigureAwait" } inner }) e = Strip(inner.Expression);
        return e;
    }

    /// <summary>True when every return gives a value the compiler's nullable analysis knows is not null, false when
    /// one may be null, null when there is nothing to say (no body, nothing returned, a task handed back as it is).</summary>
    static bool? NeverReturnsNull(MethodDeclarationSyntax md, SemanticModel model, CancellationToken ct)
    {
        if (md.ReturnType is PredefinedTypeSyntax { Keyword.RawKind: (int)SyntaxKind.VoidKeyword } || md.Body == null && md.ExpressionBody == null) return null;
        var rt = md.ReturnType.ToString();
        if (!md.Modifiers.Any(SyntaxKind.AsyncKeyword) && (rt.StartsWith("Task", StringComparison.Ordinal) || rt.StartsWith("ValueTask", StringComparison.Ordinal))) return false;
        List<ExpressionSyntax?> values;
        if (md.ExpressionBody != null) values = [md.ExpressionBody.Expression];
        else if (md.Body != null)
        {
            var inside = md.Body.DescendantNodes(n => n is not (AnonymousFunctionExpressionSyntax or LocalFunctionStatementSyntax)).ToList();
            if (inside.Any(n => n is YieldStatementSyntax)) return false;
            values = inside.OfType<ReturnStatementSyntax>().Select(r => r.Expression).ToList();
            if (values.Count == 0) return null;
        }
        else return null;
        return values.All(v => v != null && Sure(v, model, md, 0, ct));
    }

    /// <summary>A value that is not null: made right here (new, a tuple, a literal, x ?? throw), a local every
    /// value of which is, or a value of code whose nullable annotations say so. A value of code without those
    /// annotations (an older library) says nothing, even where the compiler takes it for not null.</summary>
    static bool Sure(ExpressionSyntax e, SemanticModel model, SyntaxNode body, int depth, CancellationToken ct)
    {
        var x = Strip(e);
        if (depth > 4) return false;
        switch (x)
        {
            case ObjectCreationExpressionSyntax or ImplicitObjectCreationExpressionSyntax or AnonymousObjectCreationExpressionSyntax or TupleExpressionSyntax
                or ArrayCreationExpressionSyntax or ImplicitArrayCreationExpressionSyntax or CollectionExpressionSyntax or InterpolatedStringExpressionSyntax
                or ThrowExpressionSyntax or ThisExpressionSyntax or AnonymousFunctionExpressionSyntax:
                return true;
            case LiteralExpressionSyntax l:
                return !l.IsKind(SyntaxKind.NullLiteralExpression) && !l.IsKind(SyntaxKind.DefaultLiteralExpression);
            case DefaultExpressionSyntax:
                return false;
            case PostfixUnaryExpressionSyntax p when p.IsKind(SyntaxKind.SuppressNullableWarningExpression):
                return false;
            case ConditionalExpressionSyntax c:
                return Sure(c.WhenTrue, model, body, depth + 1, ct) && Sure(c.WhenFalse, model, body, depth + 1, ct);
            case BinaryExpressionSyntax b when b.IsKind(SyntaxKind.CoalesceExpression):
                return Sure(b.Right, model, body, depth + 1, ct);
            case SwitchExpressionSyntax sw:
                return sw.Arms.All(a => Sure(a.Expression, model, body, depth + 1, ct));
            case IdentifierNameSyntax id when model.GetSymbolInfo(id, ct).Symbol is ILocalSymbol local:
                if (local.DeclaringSyntaxReferences is not [var r] || r.GetSyntax(ct) is not VariableDeclaratorSyntax { Initializer.Value: var init }) return false;
                var name = local.Name;
                var inside = body.DescendantNodes().ToList();
                if (inside.Any(n => n is ArgumentSyntax { Expression: IdentifierNameSyntax arg } a && a.RefKindKeyword.RawKind != 0 && arg.Identifier.ValueText == name)) return false;
                var set = inside.OfType<AssignmentExpressionSyntax>().Where(a => a.Left is IdentifierNameSyntax l && l.Identifier.ValueText == name).ToList();
                if (set.Any(a => !a.IsKind(SyntaxKind.SimpleAssignmentExpression) && !a.IsKind(SyntaxKind.CoalesceAssignmentExpression))) return false;
                return Sure(init, model, body, depth + 1, ct) && set.All(a => a.IsKind(SyntaxKind.CoalesceAssignmentExpression) || Sure(a.Right, model, body, depth + 1, ct));
            default:
                return model.GetTypeInfo(x, ct).Nullability.FlowState == NullableFlowState.NotNull && Declared(x, model, ct) == NullableAnnotation.NotAnnotated;
        }
    }

    /// <summary>What the declaration of a value says about null: None for code written without nullable annotations,
    /// even where the expression itself is reported as not annotated.</summary>
    static NullableAnnotation Declared(ExpressionSyntax x, SemanticModel model, CancellationToken ct)
    {
        var awaited = x is AwaitExpressionSyntax;
        return model.GetSymbolInfo(awaited ? Call(x) : x, ct).Symbol switch
        {
            IMethodSymbol m when awaited => m.OriginalDefinition.ReturnType is INamedTypeSymbol { TypeArguments.Length: 1 } task ? task.TypeArgumentNullableAnnotations[0] : NullableAnnotation.None,
            IMethodSymbol m => m.OriginalDefinition.ReturnNullableAnnotation,
            IPropertySymbol p => p.OriginalDefinition.NullableAnnotation,
            IFieldSymbol f => f.OriginalDefinition.NullableAnnotation,
            IParameterSymbol p => p.NullableAnnotation,
            _ => NullableAnnotation.None,
        };
    }
}
