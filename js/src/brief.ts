// brief: a few plain sentences about a route or a function, put together from the facts in the index
// (no model, nothing leaves the machine), then the list of the things they come from, each with its place.
import { posix } from 'node:path';
import { ordinal } from './facts.js';
import { Ctx, Row, EdgeRow, attrs, isTest, waysIn } from './query.js';

interface Item { label: string; name: string; file: string | null; line: number | null }

// Names that say a function checks something: canDeleteWebsite, checkAuth, hasPermission, authorize.
const CheckName = /^(can|check|verify|authori[sz]e|ensure|require|assert|guard)[A-Z_]|^has\w*(Permission|Access|Role)|Permission|Authori[sz]/;
const Runs = new Set(['function', 'method', 'constructor']);
// Called from this many places or more: shared code, named but not followed.
const SharedCallers = 15;

export function brief(c: Ctx, target: Row): number {
  // The function behind one route: the route is what a person asks about.
  let route: Row | null = target.kind === 'http_route' ? target : null;
  if (!route && Runs.has(target.kind)) {
    const serves = c.edges("src = ? AND rel = 'serves_http'", target.id).filter(e => !attrs(e).test);
    if (serves.length === 1) route = c.row(serves[0].dst) ?? null;
  }
  if (!route && !Runs.has(target.kind)) {
    c.err(`contexus: brief tells about a route or a function; ${target.name} is a ${target.kind.replace('_', ' ')} (try: contexus show ${target.name})`);
    return 1;
  }
  const items: Item[] = [];
  const text: string[] = [];
  let title: string;
  let starts: string[];
  let changeWord = true;
  let page = false;

  if (route) {
    title = titleOf(route.name);
    changeWord = !route.name.startsWith('GET ') && !route.name.startsWith('HEAD ');
    // An API handler before a page of the same address; a page when that is all there is.
    const serving = c.edges("dst = ? AND rel = 'serves_http'", route.id).filter(e => !attrs(e).test);
    const api = serving.filter(e => !String(attrs(e).via ?? '').endsWith('page'));
    const handlers = api.length > 0 ? api : serving;
    const senders = c.edges("dst = ? AND rel = 'calls_http'", route.id).filter(e => !attrs(e).test && !isTestRow(c, e.src));
    const pageOf = pages(c);
    const sent = [...new Map(senders.map(e => [e.src, e])).values()].sort((x, y) => ordinal(c.name(x.src), c.name(y.src)));
    const named = sent.map(e => ({ e, page: e.evidence_file ? pageOf(e.evidence_file) : null }));
    if (named.length === 1) text.push(named[0].page ? `${show(c, named[0].e.src)}, on the page ${named[0].page}, sends this request.` : `${show(c, named[0].e.src)} sends this request.`);
    else if (named.length > 1) text.push(`${named.length} places send this request, among them ${list(named.slice(0, 2).map(n => show(c, n.e.src) + (n.page ? ` (page ${n.page})` : '')))}.`);
    for (const n of named.slice(0, 4)) items.push({ label: n.page ? 'page' : 'from', name: show(c, n.e.src), file: n.e.evidence_file, line: n.e.evidence_line });
    if (named.length > 4) items.push({ label: 'from', name: `+ ${named.length - 4} more`, file: null, line: null });
    if (handlers.length === 0) {
      text.push('Nothing in this repository answers it: the service that does is elsewhere (contexus link finds it).');
      return print(c, target, title, text, items);
    }
    page = api.length === 0;
    // A form action (Remix, SvelteKit) is sent by the page at the same address when its form is submitted.
    const form = api.some(e => String(attrs(e).via ?? '').endsWith('action'));
    if (page) text.push('A page people open in the browser.');
    else if (named.length === 0 && form) text.push(`The page ${String(attrs(api[0]).text ?? route.name).replace(/^\S+ /, '')} sends it when its form is submitted.`);
    else if (named.length === 0) text.push('The reader found no page or code in this repository that sends it.');
    for (const h of handlers) items.push({ label: api.length > 0 ? 'route' : 'page', name: (attrs(h).text as string) ?? route.name, file: h.evidence_file, line: h.evidence_line });
    starts = handlers.map(h => h.src);
    for (const h of handlers) for (const m of (attrs(h).middleware as string[] | undefined) ?? []) items.push({ label: 'check', name: m, file: h.evidence_file, line: h.evidence_line });
  } else {
    title = `${target.name} (${target.kind})`;
    starts = [target.id];
    const ways = waysIn(c, target).paths.map(p => p[0]);
    const doors = [...new Set(ways)].slice(0, 3);
    if (doors.length > 0) text.push(`It runs when ${list(doors)} ${doors.length === 1 ? 'is' : 'are'} called${ways.length > doors.length ? ', among others' : ''}.`);
    const direct = [...new Map(c.edges("dst = ? AND rel IN ('calls', 'references', 'creates')", target.id).filter(e => !isTestRow(c, e.src)).map(e => [e.src, e])).values()];
    const callers = direct.map(e => show(c, e.src));
    for (const d of doors.filter(d => !callers.includes(d))) items.push({ label: 'route', name: d, file: null, line: null });
    for (const e of direct.slice(0, 4)) items.push({ label: 'from', name: show(c, e.src), file: e.evidence_file, line: e.evidence_line });
  }

  const depth = reach(c, starts, page);
  const ids = [...depth.keys()];

  // Checks: those the handler calls itself, else one call further in.
  const checksAt = (d: number) => ids.filter(id => depth.get(id) === d && CheckName.test(short(c.name(id))));
  const checks = (checksAt(1).length > 0 ? checksAt(1) : checksAt(2)).slice(0, 3);
  if (checks.length > 0) text.push(`It runs the check${checks.length === 1 ? '' : 's'} ${list(checks.map(id => short(c.name(id))))}.`);
  for (const id of checks) items.push({ label: 'check', name: short(c.name(id)), file: c.row(id)?.file ?? null, line: c.row(id)?.line_start ?? null });

  // What it changes in the database, and what it only reads.
  const writes = ids.flatMap(id => c.edges("src = ? AND rel = 'writes_table'", id));
  const reads = ids.flatMap(id => c.edges("src = ? AND rel = 'reads_table'", id));
  const byOp = new Map<string, Set<string>>();
  for (const e of writes) { const w = opWord(attrs(e).op as string | undefined); (byOp.get(w) ?? byOp.set(w, new Set()).get(w)!).add(c.name(e.dst)); }
  const phrases = ['deletes rows from', 'adds rows to', 'changes rows in', 'writes to'].filter(w => byOp.has(w)).map(w => `${w} ${tables([...byOp.get(w)!])}`);
  // POST /notes/{} that only deletes is deleting a note, whatever the method says.
  if (/^Changing /.test(title) && byOp.size === 1 && byOp.has('deletes rows from')) title = title.replace(/^Changing /, 'Deleting ');
  if (phrases.length > 0) text.push(`It ${phrases.length <= 2 ? phrases.join(', and ') : `${phrases.slice(0, -1).join(', ')}, and ${phrases[phrases.length - 1]}`}.`);
  else if (reads.length > 0) text.push(`It reads ${tables([...new Set(reads.map(e => c.name(e.dst)))])}${changeWord ? ', and the reader found no table it changes' : ''}.`);
  const noTable = phrases.length === 0 && reads.length === 0 && changeWord ? (c.rows("kind = 'db_table'").length > 0 ? 'The reader found no table it reads or changes.'
    : 'Tables are read only from Prisma schemas, and this repository has none, so what it stores is not known here.') : null;
  // Where no table is known, the functions the handler hands the work to.
  if (writes.length === 0 && !page) {
    const work = ids.filter(id => depth.get(id) === 1 && !checks.includes(id)).slice(0, 3);
    if (work.length > 0) text.push(`It hands the work to ${list(work.map(id => short(c.name(id))))}.`);
    for (const id of work) items.push({ label: 'does', name: short(c.name(id)), file: c.row(id)?.file ?? null, line: c.row(id)?.line_start ?? null });
  }
  if (noTable) text.push(noTable);
  const writers = [...new Set(writes.map(e => e.src))].sort((a, b) => (depth.get(a)! - depth.get(b)!) || ordinal(c.name(a), c.name(b)));
  for (const w of writers.filter(w => !starts.includes(w)).slice(0, 3)) {
    const ops = new Set(writes.filter(e => e.src === w).map(e => opWord(attrs(e).op as string | undefined)));
    items.push({ label: ops.size === 1 ? [...ops][0].split(' ')[0] : 'changes', name: short(c.name(w)), file: c.row(w)?.file ?? null, line: c.row(w)?.line_start ?? null });
  }
  const written = [...new Set(writes.map(e => e.dst))], readOnly = [...new Set(reads.map(e => e.dst))].filter(t => !written.includes(t));
  if (written.length > 0) items.push({ label: 'tables', name: tableList(c, written), file: schemaOf(c, written), line: null });
  if (readOnly.length > 0) items.push({ label: 'reads', name: tableList(c, readOnly), file: schemaOf(c, readOnly), line: null });

  // Settings read where the work is done: by the functions that change tables, else by the handler.
  const near = writers.length > 0 ? writers : starts;
  const settings = near.flatMap(id => c.edges("src = ? AND rel = 'reads_config'", id).map(e => ({ who: id, e })));
  const settingNames = [...new Set(settings.map(s => c.name(s.e.dst)))];
  if (settingNames.length > 0) {
    const who = [...new Set(settings.map(s => s.who))];
    text.push(`${who.length === 1 && !starts.includes(who[0]) ? short(c.name(who[0])) : 'It'} also reads the setting${settingNames.length === 1 ? '' : 's'} ${list(settingNames.slice(0, 4))}.`);
  }
  for (const s of [...new Map(settings.map(s => [s.e.dst, s])).values()].slice(0, 4)) items.push({ label: 'setting', name: c.name(s.e.dst), file: s.e.evidence_file, line: s.e.evidence_line });

  // A page: the requests its parts send to this repository.
  if (page) {
    const sends = ids.flatMap(id => c.edges("src = ? AND rel = 'calls_http'", id)).filter(e => !attrs(e).test && c.edges("dst = ? AND rel = 'serves_http'", e.dst).length > 0);
    const keys = [...new Map(sends.map(e => [e.dst, e])).values()].sort((x, y) => ordinal(c.name(x.dst), c.name(y.dst)));
    if (keys.length > 0) text.push(`From it people can send ${list([...keys.slice(0, 3).map(e => c.name(e.dst)), ...(keys.length > 3 ? [`${keys.length - 3} more requests`] : [])])}.`);
    for (const e of keys.slice(0, 8)) items.push({ label: 'sends', name: c.name(e.dst), file: e.evidence_file, line: e.evidence_line });
    if (keys.length > 8) items.push({ label: 'sends', name: `+ ${keys.length - 8} more`, file: null, line: null });
  }

  // Calls to services outside this repository.
  const out = ids.flatMap(id => c.edges("src = ? AND rel = 'calls_http'", id)).filter(e => !attrs(e).test && c.edges("dst = ? AND rel = 'serves_http'", e.dst).length === 0);
  const outNames = [...new Set(out.map(e => (attrs(e).text as string) ?? c.name(e.dst)))];
  // {}/x: what comes in front is only known when the program runs, so it may go anywhere.
  const somewhere = outNames.filter(n => /^\S+ \{\}/.test(n)), elsewhere = outNames.filter(n => !somewhere.includes(n));
  const some = (xs: string[]) => list([...xs.slice(0, 2), ...(xs.length > 2 ? [`${xs.length - 2} more`] : [])]);
  if (elsewhere.length > 0) text.push(`It calls ${some(elsewhere)} outside this repository.`);
  if (somewhere.length > 0) text.push(`It also calls ${some(somewhere)}: the start of ${somewhere.length === 1 ? 'that address' : 'those addresses'} is only known when it runs.`);
  for (const e of [...new Map(out.map(e => [(attrs(e).text as string) ?? e.dst, e])).values()].slice(0, 3)) items.push({ label: 'calls', name: (attrs(e).text as string) ?? c.name(e.dst), file: e.evidence_file, line: e.evidence_line });

  // Other ways to the same change.
  const also: EdgeRow[] = [];
  for (const w of writers.filter(w => w !== target.id).slice(0, 3))
    for (const e of c.edges("dst = ? AND rel IN ('calls', 'references', 'creates')", w))
      if (!depth.has(e.src) && !isTestRow(c, e.src) && !also.some(a => a.src === e.src)) also.push(e);
  if (also.length > 0) {
    const by = [...new Set(also.map(e => show(c, e.src)))];
    const names = by.length <= 2 ? list(by) : `${by[0]} and ${by.length - 1} more`;
    // One function called from elsewhere, or several parts of the work each called from somewhere else.
    text.push(new Set(also.map(e => e.dst)).size === 1 ? `${short(c.name(also[0].dst))} is also called by ${names}.` : `Part of this work also runs from ${names}.`);
  }
  for (const e of also.slice(0, 3)) items.push({ label: 'also', name: show(c, e.src), file: e.evidence_file, line: e.evidence_line });

  return print(c, target, title, text, items);
}

function print(c: Ctx, target: Row, title: string, text: string[], items: Item[]): number {
  if (c.json) {
    c.out(JSON.stringify({ asked: target.name, title, text: text.join(' '), items: items.map(i => ({ what: i.label, name: i.name, file: i.file, line: i.line })) }, null, 2));
    return 0;
  }
  c.out(title);
  for (const l of wrap(text.join(' '), 100)) c.out(l);
  if (items.length > 0) {
    c.out('');
    c.out('Where it happens');
    const width = Math.min(Math.max(...items.map(i => i.name.length)), 40);
    for (const i of items) {
      const at = i.file ? `${i.file}${i.line ? `:${i.line}` : ''}` : '';
      c.out(`  ${i.label.padEnd(8)} ${at ? i.name.padEnd(width) + '  ' + at : i.name}`);
    }
  }
  return 0;
}

/**
 * The functions a start reaches, each with the fewest calls it takes to get there. A function called from many
 * places (parseRequest, a logger) is named but not followed: what it does is common to much of the code, not
 * part of this one action.
 */
function reach(c: Ctx, starts: string[], page = false): Map<string, number> {
  const depth = new Map<string, number>(starts.map(s => [s, 0]));
  let level = starts;
  for (let d = 1; d <= 15 && level.length > 0 && depth.size < 400; d++) {
    const next: string[] = [];
    for (const id of level)
      for (const e of c.edges(`src = ? AND rel IN ('calls', 'references', 'creates'${page ? ", 'renders'" : ''})`, id)) {
        let to = c.row(e.dst);
        if (to?.kind === 'class') to = c.rows("kind = 'constructor' AND id IN (SELECT dst FROM edges WHERE src = ? AND rel = 'has_member')", to.id)[0];
        if (!to || !Runs.has(to.kind) || depth.has(to.id)) continue;
        depth.set(to.id, d);
        const callers = (c.db.prepare("SELECT COUNT(DISTINCT src) AS n FROM edges WHERE dst = ? AND rel IN ('calls', 'references', 'creates')").get(to.id) as { n: number }).n;
        if (callers < SharedCallers) next.push(to.id);
      }
    level = next;
  }
  return depth;
}

/** A function that serves a route is shown as the route (POST /api/websites), others by their name. */
function show(c: Ctx, id: string): string {
  const s = c.edges("src = ? AND rel = 'serves_http'", id)[0];
  return s ? String(attrs(s).text ?? c.name(s.dst)) : short(c.name(id));
}

/** The page a file belongs to: the page served from its folder or the nearest folder above it. */
function pages(c: Ctx): (file: string) => string | null {
  const byDir = new Map<string, string>();
  for (const e of c.edges("rel = 'serves_http'")) {
    const via = String(attrs(e).via ?? '');
    if (!via.endsWith('page') || !e.evidence_file) continue;
    const text = String(attrs(e).text ?? c.name(e.dst)).replace(/^[A-Z]+ /, '');
    byDir.set(posix.dirname(e.evidence_file), text);
  }
  return (file: string) => {
    for (let d = posix.dirname(file); ; d = posix.dirname(d)) {
      const p = byDir.get(d);
      if (p) return p;
      if (d === '.' || d === '/' || d === '') return null;
    }
  };
}

/** DELETE /api/websites/{} -> Deleting a website. */
export function titleOf(key: string): string {
  const sp = key.indexOf(' ');
  const verb = key.slice(0, sp);
  const parts = key.slice(sp + 1).split('/').filter(p => p.length > 0).filter((p, i) => !(i === 0 && p === 'api') && !/^v\d+$/.test(p));
  let last = parts.length - 1;
  // /notes/new and /notes/{}/edit: the form to make or change a note, and what it sends.
  const action = last >= 1 && /^(new|create|add|edit|update)$/.test(parts[last]) && !parts[last - 1].startsWith('{') || last >= 2 && /^(edit|update)$/.test(parts[last]) && parts[last - 1] === '{}';
  if (action) {
    const making = /^(new|create|add)$/.test(parts[last]);
    const thing = singular(words(parts[making ? last - 1 : last - 2]));
    if (verb === 'GET') return making ? `The form for ${a('new ' + thing).replace(/^an? /, 'a ')}` : `The form to change ${a(thing)}`;
    return making ? `Creating ${a(thing)}` : `Changing ${a(thing)}`;
  }
  const item = last >= 0 && parts[last] === '{}';
  if (item) last--;
  while (last >= 0 && parts[last].startsWith('{')) last--;
  if (last < 0) return key;
  const noun = words(parts[last]);
  const owner = !item && last >= 2 && parts[last - 1] === '{}' && !parts[last - 2].startsWith('{') ? singular(words(parts[last - 2])) : null;
  const one = singular(noun), many = isPlural(noun);
  const of = owner ? ` of ${a(owner)}` : '';
  switch (verb) {
    case 'DELETE': return item ? `Deleting ${a(one)}` : `Deleting the ${noun}${of}`;
    case 'GET': return item ? `Getting ${a(one)}` : many && !Whole.test(noun) ? `Listing the ${noun}${of}` : `Getting the ${noun}${of}`;
    case 'POST': if (!item && !owner && last >= 1 && ActionWords.test(parts[last]) && !parts[last - 1].startsWith('{')) return cap(`${noun} ${a(singular(words(parts[last - 1])))}`);
      return item ? `Changing ${a(one)}` : many ? owner ? `Adding ${a(one)} to ${a(owner)}` : `Creating ${a(one)}` : cap(`${noun}${owner ? ` ${a(owner)}` : ''}`);
    case 'PUT': case 'PATCH': return item ? `Changing ${a(one)}` : `Changing the ${noun}${of}`;
    default: return key;
  }
}

// /account/delete, /orders/{}/cancel: the last part says what is done.
const ActionWords = /^(delete|remove|cancel|close|archive|restore|verify|confirm|approve|reject|publish|unpublish|reset|send|invite|join|leave|follow|unfollow|favorite|unfavorite|lock|unlock|enable|disable|activate|deactivate|import|export|upload|download|refund|pay|checkout|transfer)$/;

// Words that name one thing although they end in s: GET /websites/{}/stats gets the stats, it does not list them.
const Whole = /(^| )(stats|metrics|settings|details|analytics|values|news|status)$/;

function opWord(op: string | undefined): string {
  if (!op) return 'writes to';
  if (/^delete/i.test(op)) return 'deletes rows from';
  if (/^(create|insert|add)/i.test(op)) return 'adds rows to';
  return 'changes rows in';
}

function tables(names: string[]): string {
  const sorted = [...names].sort(ordinal);
  if (sorted.length === 1) return `the table ${sorted[0]}`;
  if (sorted.length <= 4) return list(sorted);
  return `${sorted.slice(0, 3).join(', ')} and ${sorted.length - 3} more tables`;
}

function tableList(c: Ctx, ids: string[]): string {
  const names = ids.map(id => c.name(id)).sort(ordinal);
  return names.length <= 5 ? names.join(', ') : `${names.slice(0, 5).join(', ')} + ${names.length - 5} more`;
}

function schemaOf(c: Ctx, ids: string[]): string | null {
  const files = new Set(ids.map(id => c.row(id)?.file ?? null));
  return files.size === 1 ? [...files][0] : null;
}

function isTestRow(c: Ctx, id: string): boolean {
  const r = c.row(id);
  return r ? isTest(r) : false;
}

const short = (name: string) => { const bare = name.replace(/\(.*$/, ''); return bare.slice(bare.lastIndexOf('/') + 1); };
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const a = (w: string) => (/^[aeio]/i.test(w) ? 'an ' : 'a ') + w;
const words = (seg: string) => seg.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ').toLowerCase();
const isPlural = (w: string) => /s$/.test(w) && !/(ss|us|is)$/.test(w);

function singular(phrase: string): string {
  const ws = phrase.split(' ');
  const w = ws.pop()!;
  const one = !isPlural(w) ? w : /ies$/.test(w) ? w.slice(0, -3) + 'y' : /(ss|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.slice(0, -1);
  return [...ws, one].join(' ');
}

function wrap(s: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of s.split(' ')) {
    if (line.length > 0 && line.length + 1 + w.length > width) { out.push(line); line = w; }
    else line = line.length > 0 ? `${line} ${w}` : w;
  }
  if (line.length > 0) out.push(line);
  return out;
}
