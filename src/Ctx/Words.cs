using System.Text.RegularExpressions;

namespace Ctx;

/// <summary>Two things the reader decides from the words of the code alone.</summary>
static partial class Words
{
    /// <summary>A method named as a check (CanDelete, EnsureOwner, HasPermission): for a call of one, the reader
    /// records what the code does with the result it gives back.</summary>
    internal static bool IsCheckName(string name)
    {
        var paren = name.IndexOf('(');
        var bare = paren > 0 ? name[..paren] : name;
        var s = bare[(bare.LastIndexOf('.') + 1)..];
        return s.Length > 0 && CheckName().IsMatch(char.ToLowerInvariant(s[0]) + s[1..]);
    }

    [GeneratedRegex(@"^(can|check|verify|authori[sz]e|authenticate|ensure|require|assert|guard|validate)([A-Z_]|$)|^has\w*(Permission|Access|Role)|^(?!(set|add|grant|give|update|delete|remove|get|list|load|save|create|copy|revoke|assign|apply|fetch|find|insert|clear|reset|change|edit|sync|map|to|build|seed|import|export|record|log|track|audit|emit|notify|report|cache|invalidate|send|publish)([A-Z_]|$)).*(Permission|Authori[sz])")]
    private static partial Regex CheckName();

    /// <summary>Code is words, not values: only what is written out between quotes can be a secret, so only
    /// that is looked at, alone and together with the name it is given to.</summary>
    internal static string MaskCode(string line)
    {
        line = Regex.Replace(line, "\"(?:[^\"\\\\]|\\\\.)*\"", m => m.Length > 2 ? "\"" + Redact.Value(m.Value[1..^1]) + "\"" : m.Value);
        return Regex.Replace(line, "[A-Za-z_][A-Za-z0-9_]*\\s*[=:]\\s*\"[^\"]*\"", m => Redact.Text(m.Value));
    }
}
