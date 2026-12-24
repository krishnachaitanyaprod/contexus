// The text of a Jira issue or Confluence page, as the readers keep it: plain markdown, split into sections at its
// headings. Atlassian returns markdown when asked, but Jira falls back to HTML for a body that holds a mention, a panel
// or a status (and says so in appliedContentFormat), so HTML is turned into the same markdown here. Nothing is
// summarised or reworded: tags go, the words stay, and a mention of a person becomes [person].
import type { Section } from './db.js';

const Entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return Entities[e.toLowerCase()] ?? m;
});

/** HTML from Jira or Confluence as markdown: headings, paragraphs, lists, tables and code kept; every other tag dropped. */
export function htmlToMarkdown(html: string): string {
  let s = html.replace(/\r/g, '');
  // A mention names a person: only the fact of a mention is kept.
  s = s.replace(/<(span|a)\b[^>]*data-type="mention"[^>]*>[\s\S]*?<\/\1>/gi, '[person]');
  s = s.replace(/<a\b[^>]*href="[^"]*\/(?:people|jira\/people)\/[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '[person]');
  // Code keeps its text as written.
  const code: string[] = [];
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, body: string) => {
    const lang = /<code\b[^>]*class="[^"]*language-([\w+-]+)/i.exec(body)?.[1] ?? '';
    code.push('```' + lang + '\n' + decode(body.replace(/<[^>]+>/g, '')).replace(/\n$/, '') + '\n```');
    return `\n\n\u0000${code.length - 1}\u0000\n\n`;
  });
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, b: string) => '`' + b.replace(/<[^>]+>/g, '') + '`');
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').trim()}\n\n`);
  // Tables: one line a row, cells between bars.
  s = s.replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_m, row: string) => {
    const cells = [...row.matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/gi)].map(c => c[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    return `\n| ${cells.join(' | ')} |`;
  });
  s = s.replace(/<\/(table|thead|tbody)>/gi, '\n\n');
  s = s.replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/li>/gi, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/?(p|div|ul|ol|blockquote|section|article|h\d)\b[^>]*>/gi, '\n\n');
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**').replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  s = s.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, t: string) => { const text = t.replace(/<[^>]+>/g, ''); return text && text !== href ? `${text} (${href})` : href; });
  s = s.replace(/<[^>]+>/g, '');
  s = decode(s);
  s = s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => code[Number(i)]);
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Markdown with the escapes Atlassian adds (\[, \*, \_ …) taken out, outside code. */
export function unescapeMarkdown(md: string): string {
  let fenced = false;
  return md.replace(/\r/g, '').split('\n').map(line => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return line; }
    if (fenced) return line;
    return line.split(/(`[^`]*`)/).map((part, i) => (i % 2 === 1 ? part : part.replace(/\\([\\`*_{}[\]()#+\-.!|>~<])/g, '$1'))).join('');
  }).join('\n');
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'section';

/**
 * Splits markdown at its headings. The text before the first heading is the section `first` (its title `firstTitle`);
 * each heading starts a section whose anchor is `prefix` and the heading's slug, made unique.
 */
export function sections(md: string, first: string, firstTitle: string | null, prefix = ''): Section[] {
  const out: Section[] = [];
  const used = new Set<string>();
  let cur: { anchor: string; title: string | null; lines: string[] } = { anchor: first, title: firstTitle, lines: [] };
  used.add(first);
  let fenced = false;
  const flush = () => { const text = cur.lines.join('\n').trim(); if (text || cur.anchor !== first) out.push({ anchor: cur.anchor, title: cur.title, text }); };
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const h = fenced ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!h) { cur.lines.push(line); continue; }
    flush();
    let a = prefix + slug(h[2]);
    for (let n = 2; used.has(a); n++) a = `${prefix}${slug(h[2])}-${n}`;
    used.add(a);
    cur = { anchor: a, title: h[2], lines: [] };
  }
  flush();
  return out.flatMap(split);
}

/** The most characters a section holds; a longer one (a page with no headings, a long comment) is cut into parts. */
export const MaxSection = 6000;

/**
 * A section longer than MaxSection, cut into parts at paragraph breaks, else at line breaks, else at a space; never
 * inside a fenced block unless the block alone is too long. The first part keeps the anchor; part n is `<anchor>-part-n`.
 */
export function split(s: Section): Section[] {
  if (s.text.length <= MaxSection) return [s];
  const parts: string[] = [];
  let rest = s.text;
  while (rest.length > MaxSection) {
    const window = rest.slice(0, MaxSection);
    let cut = -1;
    for (const re of [/\n\s*\n/g, /\n/g, / /g]) {
      let m: RegExpExecArray | null, last = -1;
      while ((m = re.exec(window)) !== null) if (m.index > MaxSection / 3 && !insideFence(window.slice(0, m.index))) last = m.index;
      if (last > 0) { cut = last; break; }
    }
    if (cut <= 0) cut = MaxSection;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  if (rest.trim()) parts.push(rest.trim());
  return parts.map((text, i) => ({
    anchor: i === 0 ? s.anchor : `${s.anchor}-part-${i + 1}`,
    title: `${s.title ?? s.anchor} (part ${i + 1} of ${parts.length})`, text,
  }));
}
const insideFence = (before: string) => ((before.match(/^\s*```/gm) ?? []).length % 2) === 1;

/** A reference in a document's text that may name code or another document, found by fixed patterns only. */
export interface Ref { kind: 'key' | 'path' | 'route' | 'name' | 'page'; ref: string }

const Methods = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS';
/** Words that look like code only by their shape and name nothing in practice. */
const NotCode = new Set(['JavaScript', 'TypeScript', 'GitHub', 'GitLab', 'PostgreSQL', 'MySQL', 'iOS', 'macOS', 'iPhone', 'iPad', 'YouTube', 'LinkedIn', 'PowerPoint', 'OAuth', 'GraphQL', 'NuGet', 'DevOps', 'README']);

/**
 * The references in a text: issue keys (KAN-12), file paths (web/src/cart.ts, cart.ts), routes (GET /api/orders/{id})
 * and names that are written as code: in backticks or a fenced block, or shaped like code outside them (camelCase,
 * PascalCase of two words or more, snake_case, SCREAMING_CASE, a dotted name, or a name followed by "("). A plain word
 * ("cart", "Order") is never a reference. The address of a Confluence page (…atlassian.net/wiki/…/pages/<id>/…, or
 * …?pageId=<id>) is a reference to that page, kept as "<site>/<id>". At most `limit` distinct ones, in the order found.
 */
export function refs(text: string, limit = 300): Ref[] {
  const out = new Map<string, Ref>();
  const add = (kind: Ref['kind'], ref: string) => { if (out.size < limit && ref.length <= 200) out.set(`${kind}\u0000${ref}`, { kind, ref }); };
  for (const m of text.matchAll(/(?<![A-Za-z0-9_-])([A-Z][A-Z0-9_]{1,9}-[1-9]\d{0,6})(?![A-Za-z0-9_-])/g)) add('key', m[1]);
  for (const m of text.matchAll(/https:\/\/([a-z0-9-]+\.atlassian\.net)\/wiki\/[^\s)<>\]"']*/gi)) {
    const id = /[?&]pageId=(\d+)/.exec(m[0])?.[1] ?? /\/pages\/(?:viewpage\.action\/)?(\d+)(?:[/?#]|$)/.exec(m[0])?.[1];
    if (id) add('page', `${m[1].toLowerCase()}/${id}`);
  }
  for (const m of text.matchAll(new RegExp(`(?<![A-Za-z])(${Methods})\\s+(/[\\w\\-./{}:<>]*)`, 'g'))) add('route', `${m[1]} ${route(m[2].replace(/[.,;:]+$/, ''))}`);
  for (const m of text.matchAll(/(?<![\w@/.:-])((?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:ts|tsx|js|jsx|mjs|cjs|cs|vb|fs|cshtml|razor|json|ya?ml|sql|prisma|graphql|proto|config|props|csproj|xml|env|md|py|java|kt|go|rb|php|vue|svelte))(?![\w/-])/gi)) {
    if (!/^https?:/i.test(m[1]) && !/^\.{1,2}$/.test(m[1])) add('path', m[1].replace(/^\.\//, ''));
  }
  // Names written as code.
  const named = (t: string, anyShape: boolean) => {
    for (const m of t.matchAll(/(?<![\w$.#/-])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(\s*\()?/g)) {
      const n = m[1].replace(/\.$/, '');
      if (NotCode.has(n) || /\.(ts|tsx|js|jsx|cs|json|md)$/i.test(n)) continue;
      if (anyShape ? n.length >= 2 : codeShaped(n) || (m[2] !== undefined && n.length >= 3 && /[a-z]/.test(n) && !/^[A-Z][a-z]+$/.test(n))) add('name', n);
    }
  };
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    // A fenced block is not always code: Jira's own first issues hold prompts in plain English in one. A line of six
    // words or more with nothing of code in it is read as a sentence, so only what is shaped as a name is taken.
    if (fenced) { named(line, !(line.trim().split(/\s+/).length >= 6 && !/[(){}\[\];=<>]/.test(line))); continue; }
    line.split(/(`[^`]+`)/).forEach((part, i) => named(i % 2 === 1 ? part.slice(1, -1) : part, i % 2 === 1));
  }
  return [...out.values()];
}

function codeShaped(n: string): boolean {
  if (n.includes('.')) return n.split('.').every(p => p.length > 0) && n.split('.').some(codeShaped) && !/^[A-Z][a-z]+\.[A-Z][a-z]+$/.test(n);
  return /^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/.test(n)          // camelCase
    || /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+$/.test(n)            // PascalCase of two words or more
    || /^[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+$/.test(n);          // snake_case, SCREAMING_CASE
}

/** A route as the code store writes it: each parameter ({id}, :id, <id>) as {}, no query, no trailing slash. */
export function route(path: string): string {
  const p = path.split('?')[0].replace(/\{[^}]*\}|<[^>]*>|(?<=\/):[A-Za-z_]\w*/g, '{}').replace(/\/+$/, '');
  return p === '' ? '/' : p;
}

/** The body of a reply as markdown, whichever form Atlassian gave it in. */
export const asMarkdown = (body: string, format: string | undefined) => (format === 'html' || /^\s*<(p|h\d|div|ul|ol|table|span|pre)\b/i.test(body) ? htmlToMarkdown(body) : unescapeMarkdown(body));
