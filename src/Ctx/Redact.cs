using System.Text;
using System.Text.RegularExpressions;

namespace Ctx;

/// <summary>
/// Keeps secrets and personal data out of the context folder. The context holds names and structure; a value
/// copied from the code or from a config file goes through here first, and what looks like a credential or
/// like something that identifies a person is replaced by [masked]. Every masked place is listed in gaps.md,
/// so a value hidden by mistake can be seen and looked up in the code.
///   Text   safe for any text (a signature, a comment, an error message): only shapes that are never a name.
///   Value  for a value written out in code or config: also long random-looking tokens, phone and card numbers.
///   Named  for a value that has a name (a constant, a config key): the name itself can say it is a secret.
/// </summary>
public static partial class Redact
{
    public const string Mark = "[masked]";
    /// <summary>What stands where a path named a person's home folder. In brackets like Mark, so that it is not read as text of the code: a path that starts with ~ in a reply is one the code itself writes that way.</summary>
    public const string Home = "[home folder]";
    public const string Reason = "value left out: it looked like a secret or personal data";

    // ---------------------------------------------------------------- names

    static readonly string[] SecretWords =
    [
        "password", "passwd", "pwd", "passphrase", "secret", "token", "apikey", "accountkey", "accesskey", "sharedaccesskey",
        "privatekey", "subscriptionkey", "sharedaccesssignature", "credential", "connectionstring", "encryptionkey",
        "signingkey", "licensekey", "clientkey", "authkey", "masterkey", "instrumentationkey", "sastoken",
    ];

    // A name that contains a secret word but describes it: PasswordMinLength, TokenEndpoint, ApiKeyHeaderName.
    static readonly string[] DescribingTails =
    [
        "name", "names", "publickeytoken", "url", "uri", "endpoint", "path", "file", "type", "lifetime", "expiry",
        "expiration", "expires", "minutes", "seconds", "hours", "days", "length", "size", "header", "enabled", "required",
        "format", "policy", "provider", "validation", "issuer", "audience", "scheme", "timeout", "count", "source",
    ];

    /// <summary>Whether a name (of a constant, a variable, a config key) says its value is a secret.</summary>
    public static bool SecretName(string? name)
    {
        if (string.IsNullOrEmpty(name)) return false;
        var n = new string(name.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant).ToArray());
        if (n.Contains("cancellationtoken", StringComparison.Ordinal)) return false; // .NET's way to stop a running task
        return SecretWords.Any(w => n.Contains(w, StringComparison.Ordinal)) && !DescribingTails.Any(t => n.EndsWith(t, StringComparison.Ordinal));
    }

    // ---------------------------------------------------------------- shapes

    // key=value, where the key says the value is a secret: Password=..., api_key=..., SharedAccessKey=...
    [GeneratedRegex("""(?<key>[A-Za-z0-9_.\-]{2,60})(?<eq>\s*!?={1,3}(?!>)\s*)(?<value>"[^"\n]*"|'[^'\n]*'|(?:[^;&\s"'|,()\]}]|\([^()\s;]*\))+)""")]
    private static partial Regex Pair();

    // scheme://user:password@host
    [GeneratedRegex(@"(?<=://)[^/\s:@""']+:[^/\s@""']+(?=@)")]
    private static partial Regex UserInfo();

    [GeneratedRegex(@"eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{4,}")]
    private static partial Regex Jwt();

    [GeneratedRegex(@"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)")]
    private static partial Regex Pem();

    // Tokens that announce themselves: AWS, GitHub, Slack, Stripe, OpenAI-style, Google.
    [GeneratedRegex(@"\b(AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bxox[baprs]-[A-Za-z0-9\-]{10,}|\b[sr]k[-_](live|test|proj)?[-_]?[A-Za-z0-9]{20,}|\bAIza[0-9A-Za-z_\-]{35}")]
    private static partial Regex KnownToken();

    [GeneratedRegex(@"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/\-]{16,}=*")]
    private static partial Regex AuthHeader();

    // The last part has to be letters, so "checkout@v2.1" (a version) is not taken for an address.
    [GeneratedRegex(@"[A-Za-z0-9._%+\-]+@(?:[A-Za-z0-9\-]+\.)+[A-Za-z]{2,}(?![A-Za-z0-9\-]|\.[A-Za-z0-9])")]
    private static partial Regex Email();

    // A US social security number.
    [GeneratedRegex(@"(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)")]
    private static partial Regex Ssn();

    [GeneratedRegex(@"(?<![\w.])(\+?1[-. ])?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}(?![\w.])")]
    private static partial Regex Phone();

    [GeneratedRegex(@"(?<!\d)(?:\d[ \-]?){12,18}\d(?!\d)")]
    private static partial Regex CardLike();

    [GeneratedRegex(@"[A-Za-z0-9+/_\-]{24,}={0,2}")]
    private static partial Regex LongToken();

    // A folder that carries a person's account name: /Users/jane, /home/jane, C:\Users\jane. Not a route (POST /Users/Password,
    // https://host/home/x, /Users/{id}): this machine's own home folder is masked wherever it is.
    [GeneratedRegex(@"(?<!\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY) )(?<!://[^\s/]*)(?:/Users/|/home/|[A-Za-z]:[\\/]+Users[\\/]+)(?![{:\[])[^/\\\s""'`)\]]+")]
    private static partial Regex HomeDir();

    static readonly string? OwnHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('/', '\\') is { Length: > 3 } h ? h : null;

    static readonly HashSet<string> Trivial = new(StringComparer.OrdinalIgnoreCase)
        { "null", "default", "true", "false", "string.Empty", "\"\"", "''", "new()", "nothing" };

    /// <summary>Safe for any text: masks only what is never part of a name or an ordinary sentence.</summary>
    public static string Text(string? s, string? root = null)
    {
        if (string.IsNullOrEmpty(s)) return s ?? "";
        if (root != null)
        {
            // A path inside the repository says where; the folder the repository sits in says whose machine.
            var prefix = root.TrimEnd('/', '\\');
            s = s.Replace(prefix + "/", "").Replace(prefix + "\\", "").Replace(prefix, ".");
        }
        if (s.Contains("PRIVATE KEY", StringComparison.Ordinal)) s = Pem().Replace(s, Mark);
        if (s.Contains('='))
            s = Pair().Replace(s, m =>
            {
                var value = m.Groups["value"].Value;
                var bare = value.Trim('"', '\'');
                // A comparison (token == null) holds a value only when it compares with one written in quotes.
                if ((m.Groups["eq"].Value.Contains("==", StringComparison.Ordinal) || m.Groups["eq"].Value.Contains('!', StringComparison.Ordinal)) && value[0] is not ('"' or '\'')) return m.Value;
                // Not a secret: nothing, a number, a placeholder ({0}, <key>, ${VAR}), a default written in code, or already masked.
                if (!SecretName(m.Groups["key"].Value) || Trivial.Contains(value) || bare.Length == 0 || decimal.TryParse(bare, out _) ||
                    bare[0] is '{' or '<' or '$' or '%' or '#' || Mark.StartsWith(bare, StringComparison.Ordinal) || value.Contains(Mark, StringComparison.Ordinal) ||
                    bare.StartsWith("default", StringComparison.Ordinal) || bare.StartsWith("new ", StringComparison.Ordinal) || bare.StartsWith("nameof", StringComparison.Ordinal))
                    return m.Value;
                var quote = value[0] is '"' or '\'' ? value[..1] : "";
                return m.Groups["key"].Value + m.Groups["eq"].Value + quote + Mark + quote;
            });
        if (s.Contains("://", StringComparison.Ordinal)) s = UserInfo().Replace(s, Mark);
        if (s.Contains("eyJ", StringComparison.Ordinal)) s = Jwt().Replace(s, Mark);
        s = KnownToken().Replace(s, Mark);
        s = AuthHeader().Replace(s, m => m.Groups[1].Value + " " + Mark);
        if (s.Contains('@')) s = Email().Replace(s, Mark);
        if (s.Contains('-')) s = Ssn().Replace(s, Mark);
        if (OwnHome != null && s.Contains(OwnHome, StringComparison.Ordinal)) s = s.Replace(OwnHome, Home);
        if (s.Contains("Users", StringComparison.Ordinal) || s.Contains("/home/", StringComparison.Ordinal)) s = HomeDir().Replace(s, Home);
        return s;
    }

    /// <summary>For a value written out in code or config.</summary>
    public static string Value(string? s, string? root = null)
    {
        if (string.IsNullOrEmpty(s)) return s ?? "";
        s = Text(s, root);
        s = Phone().Replace(s, Mark);
        s = CardLike().Replace(s, m => Luhn(m.Value) && !Stamp(m, s) ? Mark : m.Value);
        return LongToken().Replace(s, m => RandomLooking(m.Value) ? Mark : AfterStamp(m.Value));
    }

    /// <summary>For a value that has a name. A secret-sounding name hides the value unless the value is plainly
    /// not a secret (a number, an address, a list of settings whose secret parts are already masked).</summary>
    public static string Named(string? name, string? value, string? root = null)
    {
        if (string.IsNullOrEmpty(value)) return value ?? "";
        var v = Value(value, root);
        if (!SecretName(name) || v.Contains(Mark, StringComparison.Ordinal) || Plain(value)) return v;
        return Mark;
    }

    /// <summary>
    /// The value of a setting as it may be kept, or null when it must not be: settings files can hold people's data
    /// (a demo patient, the admin's name), so only values with a shape that cannot be personal are kept: on/off,
    /// numbers, times, addresses, connection strings with their secrets masked, placeholders and single words.
    /// </summary>
    public static string? Setting(string? name, string? value)
    {
        if (value == null) return null;
        var safe = Named(name, value);
        if (safe == Mark) return safe;
        var v = value.Trim();
        if (v.Length == 0 || bool.TryParse(v, out _)) return safe;
        if (PersonalKey().IsMatch(name ?? "")) return null;
        if (decimal.TryParse(v, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out _)) return safe;
        if (Plain(value)) return safe;
        if (TimeOrCron().IsMatch(v)) return safe;
        if (v.Any(char.IsWhiteSpace) || IdLike().IsMatch(v) || v.Length > 60) return null;
        return safe;
    }

    /// <summary>The value of a constant in code as it may be kept, or null: `const string Mrn = "MRN0048213"` is not kept.</summary>
    public static string? Constant(string name, string value) =>
        PersonalKey().IsMatch(name) || IdLike().IsMatch(value.Trim()) ? null : Named(name, value);

    // Admin:Name, Contact:Email, DemoPatient:Ssn, SupportPhone: a key that names a person's details.
    [GeneratedRegex(@"(?i)(^|[:._])((first|last|full|given|family|middle|display|user|contact|owner|admin|patient|customer|member|person|sender|recipient|support|demo\w*)[_-]?)?(name|e-?mail|phone|mobile|tel|telephone|address|street|city|zip|postcode|postalcode|ssn|dob|birth\w*|mrn|patient\w*|diagnosis|insurance\w*)$|(?i)(^|[:._])(patient|person|customer|member)s?([:._]|$)")]
    private static partial Regex PersonalKey();
    [GeneratedRegex(@"^(\d+(\.\d+)?(ms|s|m|h|d)?|\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?|\d+\.\d{1,2}:\d{2}:\d{2}|[\d*/,?\-LW#]+( [\d*/,?\-LW#A-Z]+){4,6})$")]
    private static partial Regex TimeOrCron();
    // MRN23261776, 123456789, AB-1234567: an identifier of a record or a person.
    [GeneratedRegex(@"^[A-Za-z]{0,5}[-_ ]?\d{5,}$")]
    private static partial Regex IdLike();

    [GeneratedRegex(@"^[A-Za-z][A-Za-z0-9+.\-]*://")]
    private static partial Regex Scheme();

    static bool Plain(string value)
    {
        var v = value.Trim();
        if (v.Length == 0 || bool.TryParse(v, out _) || decimal.TryParse(v, out _)) return true;
        if (Scheme().IsMatch(v)) return true;                          // an address (a password inside it is masked above)
        if (v.Contains('=') && v.Length > 3) return true;               // Server=.;Database=Shop;Trusted_Connection=True
        return v[0] is '<' or '{' or '%' or '#' || v.StartsWith("$(", StringComparison.Ordinal) || v.StartsWith("${", StringComparison.Ordinal) ||
               v.StartsWith("__", StringComparison.Ordinal);            // a placeholder filled in when the app is deployed
    }

    /// <summary>
    /// The time a migration was made, at the front of its id: 14 digits that read as a date and a time (yyyyMMddHHmmss),
    /// with `_` and the migration's name straight after them (20231026091055_Outbox). One in ten of these passes the
    /// check card numbers pass. No card number is written this way: digits spaced or in groups, or with anything else
    /// after them, are still masked.
    /// </summary>
    static bool Stamp(Match m, string all)
    {
        if (!MigrationStamp().IsMatch(m.Value)) return false;
        var after = m.Index + m.Length;
        return after + 1 < all.Length && all[after] == '_' && char.IsAsciiLetter(all[after + 1]);
    }

    [GeneratedRegex(@"^(19|20)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])([01]\d|2[0-3])[0-5]\d[0-5]\d$")]
    private static partial Regex MigrationStamp();

    /// <summary>What is written straight after the time at the front of a migration id is judged by itself, as it was when
    /// the time was masked and no longer part of it: keeping the time must not carry a token behind it through.</summary>
    static string AfterStamp(string token)
    {
        var m = StampInToken().Match(token);
        if (!m.Success) return token;
        var rest = token[(m.Index + 14)..];
        return rest.Length >= 24 && RandomLooking(rest) ? token[..(m.Index + 14)] + Mark : token;
    }

    [GeneratedRegex(@"(?<!\d)(19|20)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])([01]\d|2[0-3])[0-5]\d[0-5]\d(?=_[A-Za-z])")]
    private static partial Regex StampInToken();

    static bool Luhn(string text)
    {
        var digits = text.Where(char.IsDigit).Select(c => c - '0').ToArray();
        if (digits.Length is < 13 or > 19 || digits.Distinct().Count() < 2) return false;
        var sum = 0;
        for (var i = 0; i < digits.Length; i++)
        {
            var d = digits[digits.Length - 1 - i];
            if (i % 2 == 1) { d *= 2; if (d > 9) d -= 9; }
            sum += d;
        }
        return sum % 10 == 0;
    }

    /// <summary>A long run of letters and digits that reads like a generated key, not like a name. Names keep
    /// to words (GetOrdersForCustomerV2); keys switch between upper case, lower case and digits all the time.</summary>
    static bool RandomLooking(string token)
    {
        var t = token.TrimEnd('=');
        if (Guid.TryParse(t, out _)) return false; // an id, not a credential
        int digits = t.Count(char.IsDigit), upper = t.Count(char.IsUpper), lower = t.Count(char.IsLower);
        var hex = t.All(Uri.IsHexDigit);
        if (hex) return t.Length >= 32 && digits >= 4 && upper + lower >= 4;
        if (digits < 3 || upper < 2 || lower < 2) return false;
        static int Class(char c) => char.IsDigit(c) ? 0 : char.IsUpper(c) ? 1 : char.IsLower(c) ? 2 : 3;
        var switches = 0;
        for (var i = 1; i < t.Length; i++) if (Class(t[i]) != Class(t[i - 1])) switches++;
        return switches >= t.Length * 0.45;
    }

    /// <summary>A card number wherever it stands: digits that pass the check every card number passes.</summary>
    static string Cards(string s) => s.Any(char.IsDigit) ? CardLike().Replace(s, m => Luhn(m.Value) && !Stamp(m, s) ? Mark : m.Value) : s;

    /// <summary>For a name or an id: only what is a secret whatever stands around it (a token, a card or social
    /// security number, the address of a person).</summary>
    public static string InName(string s)
    {
        if (s.Contains("eyJ", StringComparison.Ordinal)) s = Jwt().Replace(s, Mark);
        s = KnownToken().Replace(s, Mark);
        if (s.Contains('@')) s = Email().Replace(s, Mark);
        if (s.Contains('-')) s = Ssn().Replace(s, Mark);
        return Cards(s);
    }

    static bool Control(char c) => c < ' ' || c == '\u007f' || c == '\u0085' || c == '\u2028' || c == '\u2029';

    /// <summary>A name on one line. Text of the repository is printed inside replies and pages line by line: a route
    /// path with line breaks in it could otherwise write lines that look like the tool's own. A line break is shown
    /// as the two characters \n, any other control character as a space.</summary>
    public static string OneLine(string s)
    {
        if (!s.Any(Control)) return s;
        var b = new StringBuilder(s.Length + 8);
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            if (c == '\r' && i + 1 < s.Length && s[i + 1] == '\n') continue;
            if (c is '\n' or '\r' or '\u0085' or '\u2028' or '\u2029') b.Append("\\n");
            else b.Append(Control(c) ? ' ' : c);
        }
        return b.ToString();
    }

    /// <summary>The same for a value kept beside a fact: line breaks and control characters become one space.</summary>
    static string Flat(string s)
    {
        if (!s.Any(Control)) return s;
        var b = new StringBuilder(s.Length);
        var gap = false;
        foreach (var c in s)
        {
            if (Control(c)) { if (!gap) b.Append(' '); gap = true; }
            else { b.Append(c); gap = false; }
        }
        return b.ToString();
    }

    // ---------------------------------------------------------------- the facts as a whole

    /// <summary>The last check before anything is written: every text in the facts goes through <see cref="Text"/>,
    /// and each fact that holds a masked value gets a line in the gaps, with the file and line to look at.</summary>
    public static int Apply(Facts facts, string root)
    {
        var masked = 0;
        // Names and ids first: a card number, a token or an address written into a route's path or a called URL would
        // otherwise be kept as the name of the route. And each name stays on one line (see OneLine).
        var renamed = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var e in facts.Entities.Values.ToList())
        {
            string id = OneLine(InName(e.Id)), name = OneLine(InName(e.Name));
            if (id == e.Id && name == e.Name) continue;
            facts.Entities.Remove(e.Id);
            if (id != e.Id) renamed[e.Id] = id;
            if (facts.Entities.ContainsKey(id)) continue;
            var n = new Entity { Id = id, Kind = e.Kind, Name = name, File = e.File, LineStart = e.LineStart, LineEnd = e.LineEnd, Provenance = e.Provenance };
            foreach (var (k, v) in e.Attrs) n.Attrs[k] = v;
            facts.Entities[id] = n;
        }
        if (renamed.Count > 0)
        {
            foreach (var e in facts.Edges.Values.ToList())
            {
                string src = renamed.GetValueOrDefault(e.Src, e.Src), dst = renamed.GetValueOrDefault(e.Dst, e.Dst);
                if (src == e.Src && dst == e.Dst) continue;
                facts.Edges.Remove(e.Id);
                var id = Facts.Sha(src, e.Rel, dst, e.Disc, e.Provenance);
                if (facts.Edges.ContainsKey(id)) continue;
                var n = new Edge { Id = id, Src = src, Rel = e.Rel, Dst = dst, Disc = e.Disc, Provenance = e.Provenance, Origin = e.Origin, File = e.File, Line = e.Line };
                foreach (var (k, v) in e.Attrs) n.Attrs[k] = v;
                facts.Edges[id] = n;
            }
            foreach (var g in facts.Gaps.Values.Where(g => g.Entity != null && renamed.ContainsKey(g.Entity)).ToList())
            {
                var n = new Gap { Id = g.Id, Entity = renamed[g.Entity!], Reason = g.Reason, File = g.File, Line = g.Line };
                foreach (var (k, v) in g.Attrs) n.Attrs[k] = v;
                facts.Gaps[g.Id] = n;
            }
        }
        bool Clean(SortedDictionary<string, object?> attrs)
        {
            var hit = false;
            foreach (var key in attrs.Keys.ToList())
            {
                switch (attrs[key])
                {
                    case string s:
                        var t = Flat(Cards(Text(s, root)));
                        if (!ReferenceEquals(t, s) && t != s) attrs[key] = t;
                        hit |= t.Contains(Mark, StringComparison.Ordinal);
                        break;
                    case List<string> list:
                        for (var i = 0; i < list.Count; i++)
                        {
                            list[i] = Flat(Cards(Text(list[i], root)));
                            hit |= list[i].Contains(Mark, StringComparison.Ordinal);
                        }
                        break;
                }
            }
            return hit;
        }
        foreach (var e in facts.Entities.Values.ToList())
            if (Clean(e.Attrs) | e.Name.Contains(Mark, StringComparison.Ordinal))
            {
                masked++;
                facts.Gap(Reason, e.Id, e.File, e.LineStart, e.Kind);
            }
        foreach (var e in facts.Edges.Values.ToList())
            if (Clean(e.Attrs))
            {
                masked++;
                facts.Gap(Reason, e.Src, e.File, e.Line, e.Rel.Replace('_', ' '));
            }
        foreach (var g in facts.Gaps.Values) Clean(g.Attrs);
        return masked;
    }
}
