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
  return out;
}

/** The body of a reply as markdown, whichever form Atlassian gave it in. */
export const asMarkdown = (body: string, format: string | undefined) => (format === 'html' || /^\s*<(p|h\d|div|ul|ol|table|span|pre)\b/i.test(body) ? htmlToMarkdown(body) : unescapeMarkdown(body));
