// `contexus brief <name>`: one thing for a person to read, made of the same facts the retrieval tools give an agent.
// It is a rendering and nothing more: what the thing does is `slice` (or `neighbours`, for a table, a setting or a
// message, which do nothing themselves), and what depends on it is `impact`. Every line keeps its file, its line and
// the id that `evidence` takes; nothing is put into sentences, summed up or left out by a rule of this file.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as tools from './serve/tools.js';
import { NotAll } from './serve/retrieve.js';

interface ReplyJson { items: { section: string; dst_ref: string | null; dst: string | null; dst_kind: string | null; fit?: string }[]; candidates?: unknown[]; not_found?: string[]; notes?: string[]; totals: Record<string, number> }

export const Usage = 'contexus brief <a route, a method, a table or another name> [--kind <kind>] [--history] [--rev <commit>] [--budget <tokens>] [--in <folder>] [--json]';

/** A reply's text in its three parts: the lines about the revision, the facts, and the closing line about handles and ids. */
function parts(text: string): { revision: string[]; body: string[]; closing: string } {
  const lines = text.split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const closing = lines.length > 0 && lines[lines.length - 1].startsWith('e:… is a handle') ? lines.pop()! : '';
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const gap = lines.indexOf('');
  return gap < 0 ? { revision: [], body: lines, closing } : { revision: lines.slice(0, gap), body: lines.slice(gap + 1), closing };
}

export function run(argv: string[], say: (s: string) => void, tell: (s: string) => void): number {
  const args = [...argv];
  const flag = (name: string) => { const at = args.indexOf(name); if (at >= 0) args.splice(at, 1); return at >= 0; };
  const option = (name: string) => { const at = args.indexOf(name); if (at < 0) return null; const v = args[at + 1]; args.splice(at, v === undefined ? 1 : 2); return v ?? ''; };
  const json = flag('--json');
  // The last commits that changed it: only when asked for.
  const history = flag('--history');
  const folder = resolve(option('--in') ?? '.');
  const kind = option('--kind'), rev = option('--rev'), budgetText = option('--budget');
  const bad = args.find(a => a.startsWith('--'));
  if (bad) { tell(`contexus: unknown option ${bad}.\n  ${Usage}`); return 1; }
  if (budgetText !== null && !/^\d+$/.test(budgetText)) { tell('contexus: --budget takes a number of tokens'); return 1; }
  const budget = budgetText === null ? 2000 : Number(budgetText);
  const term = args.join(' ');
  if (term === '') {
    // No name: the repository as a whole is the pages, written from the same store.
    const page = join(tools.locate(folder).root, '.ctx', 'README.md');
    if (!existsSync(page)) { tell(`contexus: ${page} is not there: run \`contexus index\` in this repository first`); return 1; }
    if (json) { say(JSON.stringify({ about: 'the repository', page: '.ctx/README.md', text: readFileSync(page, 'utf8') })); return 0; }
    say(readFileSync(page, 'utf8').trimEnd());
    say(`\nFor one route, method, table or other name: ${Usage}`);
    return 0;
  }
  const common: Record<string, unknown> = { repo: folder, ...(rev ? { rev } : {}) };
  const ask = (tool: string, a: Record<string, unknown>) => tools.call(tool, { ...common, ...a }, folder);

  // What the name stands for. A name that fits several things, or none, is answered with that and nothing else.
  const found = ask('resolve', { entity: term, format: 'json', ...(kind ? { kind } : {}) });
  if (found.failed) { tell(`contexus: ${found.text}`); return 1; }
  const which = JSON.parse(found.text) as ReplyJson;
  const match = which.items.filter(i => i.section === 'match');
  if (match.length !== 1 || !match[0].dst_ref || (which.candidates ?? []).length > 0) {
    const shown = ask('resolve', { entity: term, ...(kind ? { kind } : {}), ...(json ? { format: 'json' } : {}) });
    say(shown.text);
    return 1;
  }
  const handle = match[0].dst_ref;
  // A route that fits what was asked only in part (read without its prefix) is answered, and said to be unconfirmed first.
  const partly = match[0].fit === 'partial' ? (which.notes ?? []).filter(n => n.includes('only in part')) : [];

  // What it does: the way down from it. Something that does nothing itself (a table, a setting, a message) has no
  // way down, and what is one step from it is given in its place.
  let does = ask('slice', { entity: handle, format: 'json', budget });
  if (does.failed) { tell(`contexus: ${does.text}`); return 1; }
  const down = JSON.parse(does.text) as ReplyJson;
  const tool = Object.keys(down.totals).some(s => s !== 'start') ? 'slice' : 'neighbours';
  if (tool === 'neighbours') does = ask('neighbours', { entity: handle, format: 'json', budget });
  const depends = ask('impact', { entity: handle, format: 'json', history, budget: Math.max(400, Math.floor(budget / 2)) });
  if (does.failed || depends.failed) { tell(`contexus: ${(does.failed ? does : depends).text}`); return 1; }
  if (json) {
    say(JSON.stringify({ about: { name: match[0].dst, kind: match[0].dst_kind, handle, ...(partly.length > 0 ? { fit: 'partial', note: partly[0] } : {}) }, [tool === 'slice' ? 'does' : 'one_step_from_it']: JSON.parse(does.text), depends_on_it: JSON.parse(depends.text),
      from: { [tool === 'slice' ? 'does' : 'one_step_from_it']: `contexus retrieve ${tool} entity=${handle}`, depends_on_it: `contexus retrieve impact entity=${handle}` } }));
    return 0;
  }
  const a = parts(ask(tool, { entity: handle, budget }).text);
  const b = parts(ask('impact', { entity: handle, history, budget: Math.max(400, Math.floor(budget / 2)) }).text);
  // The two replies end with the same sentence about what a reader does not see: once is enough, at the end.
  if (b.body.includes(`note: ${NotAll}`)) { a.body = a.body.filter(l => l !== `note: ${NotAll}`); while (a.body.length > 0 && a.body[a.body.length - 1] === '') a.body.pop(); }
  say([`${match[0].dst_kind ?? ''} ${match[0].dst ?? term}`.trim(), ...partly.map(n => `PARTIAL MATCH: ${n}`), ...a.revision, '',
    tool === 'slice' ? `WHAT IT DOES  (contexus retrieve slice entity=${handle})` : `ONE STEP FROM IT  (contexus retrieve neighbours entity=${handle})`, ...a.body, '',
    `WHAT DEPENDS ON IT  (contexus retrieve impact entity=${handle})`, ...b.body, '', a.closing || b.closing].join('\n'));
  return 0;
}
