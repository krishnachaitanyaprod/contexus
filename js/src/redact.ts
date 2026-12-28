import { homedir } from 'node:os';
import type { Facts, Attrs } from './facts.js';
import { sha } from './facts.js';

// Keeps secrets and personal data out of .ctx: what looks like a credential or identifies a person becomes [masked]
// and is listed in gaps.md. The same rules as the .NET version.
export const Mark = '[masked]';
/** What stands where a path named a person's home folder (/Users/jane, /home/jane, C:\Users\jane). In brackets like Mark, so that it is not read as text of the code: a path that starts with ~ in a reply is one the code itself writes that way. */
export const Home = '[home folder]';

/** The note for lines shown otherwise than the file has them: says each mark that is in them, and that the mark is not the code's. */
export function hiddenNote(count: number, shown: string[], what: 'file' | 'document'): string {
  const home = shown.some(t => t.includes(Home)), mark = shown.some(t => t.includes(Mark));
  const as = home && !mark ? `a person's home folder in a path: it is shown as ${Home}`
    : `a value that looks like a secret or personal data: it is shown as ${Mark}${home ? `, and a person's home folder in a path as ${Home}` : ''}`;
  return `${count === 1 ? '1 line holds' : `${count} lines hold`} ${as}. The ${what} itself has it${home ? `, written out: ${Home} is not text of the ${what}, and does not stand for a ~ in it` : ''}.`;
}
export const Reason = 'value left out: it looked like a secret or personal data';

const SecretWords = [
  'password', 'passwd', 'pwd', 'passphrase', 'secret', 'token', 'apikey', 'accountkey', 'accesskey', 'sharedaccesskey',
  'privatekey', 'subscriptionkey', 'sharedaccesssignature', 'credential', 'connectionstring', 'encryptionkey',
  'signingkey', 'licensekey', 'clientkey', 'authkey', 'masterkey', 'instrumentationkey', 'sastoken',
];

// A name that contains a secret word but describes it: PasswordMinLength, TokenEndpoint, ApiKeyHeaderName.
const DescribingTails = [
  'name', 'names', 'publickeytoken', 'url', 'uri', 'endpoint', 'path', 'file', 'type', 'lifetime', 'expiry',
  'expiration', 'expires', 'minutes', 'seconds', 'hours', 'days', 'length', 'size', 'header', 'enabled', 'required',
  'format', 'policy', 'provider', 'validation', 'issuer', 'audience', 'scheme', 'timeout', 'count', 'source',
];

export function secretName(name: string | null | undefined): boolean {
  if (!name) return false;
  const n = name.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  if (n.includes('cancellationtoken')) return false;
  return SecretWords.some(w => n.includes(w)) && !DescribingTails.some(t => n.endsWith(t));
}

const Pair = /(?<key>[A-Za-z0-9_.\-]{2,60})(?<eq>\s*!?={1,3}(?!>)\s*)(?<value>"[^"\n]*"|'[^'\n]*'|(?:[^;&\s"'|,()\]}]|\([^()\s;]*\))+)/g;
const UserInfo = /(?<=:\/\/)[^/\s:@"']+:[^/\s@"']+(?=@)/g;
const Jwt = /eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{4,}/g;
const Pem = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;
// Tokens that announce themselves: AWS, GitHub, Slack, Stripe, OpenAI-style, Google.
const KnownToken = /\b(AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bxox[baprs]-[A-Za-z0-9\-]{10,}|\b[sr]k[-_](live|test|proj)?[-_]?[A-Za-z0-9]{20,}|\bAIza[0-9A-Za-z_\-]{35}/g;
const AuthHeader = /\b(bearer|basic)\s+[A-Za-z0-9._~+/\-]{16,}=*/gi;
// The last part has to be letters, so "checkout@v2.1" (a version) is not taken for an address.
const Email = /[A-Za-z0-9._%+\-]+@(?:[A-Za-z0-9\-]+\.)+[A-Za-z]{2,}(?![A-Za-z0-9\-]|\.[A-Za-z0-9])/g;
const Ssn = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const Phone = /(?<![\w.])(\+?1[-. ])?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}(?![\w.])/g;
const CardLike = /(?<!\d)(?:\d[ \-]?){12,18}\d(?!\d)/g;
const LongToken = /[A-Za-z0-9+/_\-]{24,}={0,2}/g;
// A folder that carries a person's account name: /Users/jane, /home/jane, C:\Users\jane. Not a route (POST /Users/Password,
// https://host/home/x, /Users/{id}): this machine's own home folder is masked wherever it is.
const HomeDir = /(?<!\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY) )(?<!:\/\/[^\s/]*)(?:\/Users\/|\/home\/|[A-Za-z]:[\\/]+Users[\\/]+)(?![{:[])[^/\\\s"'`)\]]+/g;
const OwnHome = (() => { try { const h = homedir().replace(/[\\/]+$/, ''); return h.length > 3 ? h : null; } catch { return null; } })();

const Trivial = new Set(['null', 'default', 'true', 'false', 'string.empty', '""', "''", 'new()', 'nothing', 'undefined']);
const Numeric = /^\s*[+-]?(\d[\d,]*)?\.?\d+\s*$/;

/** Safe for any text: masks only what is never part of a name or an ordinary sentence. */
export function text(s: string | null | undefined, root?: string): string {
  if (!s) return s ?? '';
  if (root) {
    // A path inside the repository says where; the folder the repository sits in says whose machine.
    const prefix = root.replace(/[\\/]+$/, '');
    s = s.split(prefix + '/').join('').split(prefix + '\\').join('').split(prefix).join('.');
  }
  if (s.includes('PRIVATE KEY')) s = s.replace(Pem, Mark);
  if (s.includes('=')) {
    s = s.replace(Pair, (whole, ...args) => {
      const groups = args[args.length - 1] as { key: string; eq: string; value: string };
      const value = groups.value;
      const bare = value.replace(/^["']+|["']+$/g, '');
      // A comparison (token == null) holds a value only when it compares with one written in quotes.
      if ((groups.eq.includes('==') || groups.eq.includes('!')) && value[0] !== '"' && value[0] !== "'") return whole;
      if (!secretName(groups.key) || Trivial.has(value.toLowerCase()) || bare.length === 0 || Numeric.test(bare) ||
          '{<$%#'.includes(bare[0]) || Mark.startsWith(bare) || value.includes(Mark) ||
          bare.startsWith('default') || bare.startsWith('new ') || bare.startsWith('nameof') || bare.startsWith('process.env'))
        return whole;
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
      return groups.key + groups.eq + quote + Mark + quote;
    });
  }
  if (s.includes('://')) s = s.replace(UserInfo, Mark);
  if (s.includes('eyJ')) s = s.replace(Jwt, Mark);
  s = s.replace(KnownToken, Mark);
  s = s.replace(AuthHeader, (_m, scheme: string) => scheme + ' ' + Mark);
  if (s.includes('@')) s = s.replace(Email, Mark);
  if (s.includes('-')) s = s.replace(Ssn, Mark);
  if (OwnHome && s.includes(OwnHome)) s = s.split(OwnHome).join(Home);
  if (s.includes('Users') || s.includes('/home/')) s = s.replace(HomeDir, Home);
  return s;
}

/** For a value written in code: also long random-looking tokens, phone and card numbers. */
export function value(s: string | null | undefined, root?: string): string {
  if (!s) return s ?? '';
  s = text(s, root);
  s = s.replace(Phone, Mark);
  s = s.replace(CardLike, (m, at: number, all: string) => (luhn(m) && !stamp(m, all, at) ? Mark : m));
  return s.replace(LongToken, m => (randomLooking(m) ? Mark : afterStamp(m)));
}

const StampInToken = /(?<!\d)(19|20)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])([01]\d|2[0-3])[0-5]\d[0-5]\d(?=_[A-Za-z])/;

/** What is written straight after the time at the front of a migration id is judged by itself, as it was when the time
 * was masked and no longer part of it: keeping the time must not carry a token behind it through. */
function afterStamp(token: string): string {
  const m = StampInToken.exec(token);
  if (!m) return token;
  const rest = token.slice(m.index + 14);
  return rest.length >= 24 && randomLooking(rest) ? token.slice(0, m.index + 14) + Mark : token;
}

/** For a value that has a name. A secret-sounding name hides the value unless it is plainly not a secret. */
export function named(name: string | null | undefined, v: string | null | undefined, root?: string): string {
  if (!v) return v ?? '';
  const masked = value(v, root);
  if (!secretName(name) || masked.includes(Mark) || plain(v)) return masked;
  return Mark;
}

function plain(v: string): boolean {
  v = v.trim();
  if (v.length === 0 || v === 'true' || v === 'false' || Numeric.test(v)) return true;
  if (/^[A-Za-z][A-Za-z0-9+.\-]*:\/\//.test(v)) return true;
  if (v.includes('=') && v.length > 3) return true;
  return '<{%#'.includes(v[0]) || v.startsWith('$(') || v.startsWith('${') || v.startsWith('__');
}

/**
 * The time a migration was made, at the front of its id: 14 digits that read as a date and a time (yyyyMMddHHmmss), with
 * `_` and the migration's name straight after them (20231026091055_Outbox). One in ten of these passes the check card
 * numbers pass. No card number is written this way: digits spaced or in groups, or with anything else after them, are
 * still masked.
 */
function stamp(m: string, all: string, at: number): boolean {
  if (!/^(19|20)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])([01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(m)) return false;
  return all[at + m.length] === '_' && /[A-Za-z]/.test(all[at + m.length + 1] ?? '');
}

function luhn(t: string): boolean {
  const digits = [...t].filter(c => c >= '0' && c <= '9').map(Number);
  if (digits.length < 13 || digits.length > 19 || new Set(digits).size < 2) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits[digits.length - 1 - i];
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

const Guid = /^[{(]?[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}[)}]?$/;

function randomLooking(token: string): boolean {
  const t = token.replace(/=+$/, '');
  if (Guid.test(t)) return false;
  let digits = 0, upper = 0, lower = 0;
  for (const c of t) {
    if (c >= '0' && c <= '9') digits++;
    else if (c >= 'A' && c <= 'Z') upper++;
    else if (c >= 'a' && c <= 'z') lower++;
  }
  if (/^[0-9a-fA-F]+$/.test(t)) return t.length >= 32 && digits >= 4 && upper + lower >= 4;
  if (digits < 3 || upper < 2 || lower < 2) return false;
  const kind = (c: string) => (c >= '0' && c <= '9' ? 0 : c >= 'A' && c <= 'Z' ? 1 : c >= 'a' && c <= 'z' ? 2 : 3);
  let switches = 0;
  for (let i = 1; i < t.length; i++) if (kind(t[i]) !== kind(t[i - 1])) switches++;
  return switches >= t.length * 0.45;
}

/** Code is words, not values: only what is written between quotes can be a secret, so only that is looked at. */
export function maskCode(line: string): string {
  line = line.replace(/(["'`])((?:[^"'`\\]|\\.)*)\1/g, (m, q: string, inner: string) => (inner.length > 0 ? q + value(inner) + q : m));
  return line.replace(/[A-Za-z_$][A-Za-z0-9_$]*\s*[=:]\s*(["'])[^"']*\1/g, m => text(m));
}

/** The same for a line of C#, as the .NET tool does it: only double quotes hold text there. */
export function maskCodeDotnet(line: string): string {
  line = line.replace(/"(?:[^"\\]|\\.)*"/g, m => (m.length > 2 ? '"' + value(m.slice(1, -1)) + '"' : m));
  return line.replace(/[A-Za-z_][A-Za-z0-9_]*\s*[=:]\s*"[^"]*"/g, m => text(m));
}

/**
 * A name on one line. Text of the repository is printed inside replies and pages line by line: a route path or a
 * string with line breaks in it could otherwise write lines that look like the tool's own (a heading, a note).
 * A line break is shown as the two characters \\n, any other control character as a space.
 */
export function oneLine(s: string): string {
  return /[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(s) ? s.replace(/\r\n|[\n\r\u0085\u2028\u2029]/g, '\\n').replace(/[\u0000-\u001f\u007f]/g, ' ') : s;
}

/**
 * Text of a document (a Jira issue, a Confluence page) as a reply shows it. A document is written by anyone who can
 * edit it, so what cannot be seen and can move, hide or reorder what is shown becomes a space: control characters
 * other than the line break and the tab (a carriage return starts a line over, an escape drives a terminal), marks of
 * direction, characters of no width, the line separators that are not a line break. The two joiners (U+200C, U+200D) stay:
 * scripts and emoji are written with them, and they move nothing. Secrets are masked as in any
 * other text. The text kept in the knowledge store, and its hash, are as they were read.
 */
export function ofDocument(s: string): string {
  return text(s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, ' '));
}
/** A name a document gives (a title, a heading, a value of a field) on one line with single spaces: it cannot be set out like a line or a mark of the tool's own. */
export function nameOfDocument(s: string): string {
  return ofDocument(s).replace(/\s+/g, ' ').trim();
}

/** The same for a value kept beside a fact: line breaks become spaces. */
function flat(s: string): string {
  return /[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(s) ? s.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ') : s;
}

/** A card number wherever it stands: digits that pass the check every card number passes. */
function cards(s: string): string {
  return /\d{4}/.test(s) ? s.replace(CardLike, (m, at: number, all: string) => (luhn(m) && !stamp(m, all, at) ? Mark : m)) : s;
}

/** For a name or an id: only what is a secret whatever stands around it (a token, a card or social security number, an address of a person). */
export function inName(s: string): string {
  if (s.includes('eyJ')) s = s.replace(Jwt, Mark);
  s = s.replace(KnownToken, Mark);
  if (s.includes('@')) s = s.replace(Email, Mark);
  if (s.includes('-')) s = s.replace(Ssn, Mark);
  return cards(s);
}

/** A line of a file shown to a person or an agent: what code holds between quotes, and what is a secret wherever it stands. */
export function shown(line: string, file: string | null): string {
  const code = /\.(cs|vb|cshtml|razor)$/i.test(file ?? '') ? maskCodeDotnet(line) : maskCode(line);
  return cards(text(code));
}

const KeyBegin = /-----BEGIN [A-Z ]*PRIVATE KEY-----/, KeyEnd = /-----END [A-Z ]*PRIVATE KEY-----/;
const keyLinesOf = new WeakMap<string[], Uint8Array>();
/** Which lines of a file lie inside a private key written over several lines: 1 for a line of the key's body, 2 for its last line. */
function keyLines(all: string[]): Uint8Array {
  let k = keyLinesOf.get(all);
  if (k) return k;
  k = new Uint8Array(all.length);
  for (let i = 0; i < all.length; i++) {
    const b = KeyBegin.exec(all[i]);
    if (!b || KeyEnd.test(all[i].slice(b.index + b[0].length))) continue;
    // A key that never ends (a cut file) hides at most the 100 lines after its first: no real key is longer.
    let j = i + 1;
    for (; j < all.length && j <= i + 100; j++) { if (KeyEnd.test(all[j])) { k[j] = 2; break; } k[j] = 1; }
    i = Math.min(j, all.length - 1);
  }
  keyLinesOf.set(all, k);
  return k;
}

/**
 * Line n (from 1) of a file whose lines are `all`, as it is shown. A line is masked by what it holds; a private key
 * written over several lines is masked by where it stands, since its body is only letters and digits: every line
 * between the BEGIN and END lines is left out whole, whichever of them are asked for.
 */
export function shownOf(all: string[], n: number, file: string | null): string {
  const line = all[n - 1] ?? '';
  const k = keyLines(all)[n - 1];
  if (k === 1) return (/^\s*/.exec(line)?.[0] ?? '') + Mark;
  if (k === 2) { const e = KeyEnd.exec(line)!; return (/^\s*/.exec(line)?.[0] ?? '') + Mark + shown(line.slice(e.index + e[0].length), file); }
  return shown(line, file);
}

/** The last check before anything is written: each fact holding a masked value gets a line in the gaps. */
export function apply(facts: Facts, root: string): number {
  let masked = 0;
  // Names and ids first: a card number, a token or an address written into a route's path or a called URL
  // (/api/users/4111111111111111) would otherwise be kept as the name of the route.
  const renamed = new Map<string, string>();
  for (const e of [...facts.entities.values()]) {
    const id = oneLine(inName(e.id)), name = oneLine(inName(e.name));
    if (id === e.id && name === e.name) continue;
    facts.entities.delete(e.id);
    e.name = name;
    if (id !== e.id) { renamed.set(e.id, id); e.id = id; }
    const there = facts.entities.get(id);
    if (!there) facts.entities.set(id, e);
  }
  if (renamed.size > 0) {
    for (const e of [...facts.edges.values()]) {
      const src = renamed.get(e.src) ?? e.src, dst = renamed.get(e.dst) ?? e.dst;
      if (src === e.src && dst === e.dst) continue;
      facts.edges.delete(e.id);
      e.src = src; e.dst = dst;
      e.id = sha(src, e.rel, dst, e.disc, e.provenance);
      if (!facts.edges.has(e.id)) facts.edges.set(e.id, e);
    }
    for (const g of facts.gaps.values()) if (g.entity !== null && renamed.has(g.entity)) g.entity = renamed.get(g.entity)!;
  }
  const clean = (attrs: Attrs): boolean => {
    let hit = false;
    for (const key of Object.keys(attrs)) {
      const v = attrs[key];
      if (typeof v === 'string') {
        const t = flat(cards(text(v, root)));
        if (t !== v) attrs[key] = t;
        hit ||= t.includes(Mark);
      } else if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          if (typeof v[i] !== 'string') continue;
          v[i] = flat(cards(text(v[i] as string, root)));
          hit ||= (v[i] as string).includes(Mark);
        }
      }
    }
    return hit;
  };
  for (const e of [...facts.entities.values()]) {
    const hit = clean(e.attrs);
    if (hit || e.name.includes(Mark)) {
      masked++;
      facts.gap(Reason, e.id, e.file, e.lineStart, e.kind);
    }
  }
  for (const e of [...facts.edges.values()]) {
    if (clean(e.attrs)) {
      masked++;
      facts.gap(Reason, e.src, e.file, e.line, e.rel.replace(/_/g, ' '));
    }
  }
  for (const g of facts.gaps.values()) clean(g.attrs);
  return masked;
}
