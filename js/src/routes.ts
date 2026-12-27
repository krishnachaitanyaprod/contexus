// Route keys: the verb and path in lower case, each variable part as {} and a catch-all as {*}.
// The same keys as the .NET version, so link can match a route across languages.

/**
 * A route template as JavaScript frameworks write it, in the form the keys are made from:
 *   Express, NestJS, Fastify   /orders/:id   /files/:name?   /assets/*   /x/(.*)
 *   Next.js folders            [id]   [...slug]   [[...slug]]
 */
export function template(path: string): string {
  const out: string[] = [];
  for (const raw of path.split('/')) {
    if (raw.length === 0) continue;
    let seg = raw;
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(seg)) seg = `{*${seg.slice(5, -2)}?}`;            // optional catch-all
    else if (/^\[\.\.\.[^\]]+\]$/.test(seg)) seg = `{*${seg.slice(4, -1)}}`;            // catch-all
    else if (/^\[\[[^\].]+\]\]$/.test(seg)) seg = `{${seg.slice(2, -2)}?}`;              // optional segment: [[lang]]
    else if (/^\[[^\]]+\]$/.test(seg)) seg = `{${seg.slice(1, -1)}}`;                   // dynamic segment
    else if (seg === '*' || seg === '(.*)' || seg.startsWith('*') || /^:\w+\*$/.test(seg) || seg.includes('(.*)')) seg = '{*}';
    else if (/^:\w+\?$/.test(seg)) seg = `{${seg.slice(1, -1)}?}`;
    else if (seg.includes(':')) seg = `{${seg.replace(/^.*?:(\w+).*$/, '$1')}}`;
    else if (seg.includes('${') || seg.includes('{}') || /\[[^\]]+\]/.test(seg)) seg = '{}';   // also part of a segment: @[user]
    out.push(seg);
  }
  return '/' + out.join('/');
}

/** The keys a route template answers to: one, or several when its last parts are optional. */
export function serveKeys(verb: string, tmpl: string): string[] {
  const segments: string[] = [];
  let firstOptional = -1;
  let optionalCatchAll = false;
  for (const raw of tmpl.replace(/^~/, '').split('/').filter(s => s.length > 0)) {
    if (!raw.includes('{')) { segments.push(raw.toLowerCase()); firstOptional = -1; continue; }
    if (raw.includes('{*')) {
      if (raw.endsWith('?}')) optionalCatchAll = true;
      segments.push('{*}');
      break;
    }
    const optional = raw.endsWith('?}') || raw.includes('=');
    if (!optional) firstOptional = -1;
    else if (firstOptional < 0) firstOptional = segments.length;
    segments.push('{}');
  }
  const keys = [key(verb, segments)];
  if (optionalCatchAll) keys.push(key(verb, segments.slice(0, -1)));
  if (firstOptional >= 0)
    for (let n = segments.length - 1; n >= firstOptional; n--) keys.push(key(verb, segments.slice(0, n)));
  return [...new Set(keys)];
}

function key(verb: string, segments: string[]): string {
  return `${verb} /${segments.join('/')}`;
}

const Absolute = /^(?:[A-Za-z][A-Za-z0-9+.\-]*|\{\}):\/\/([^/?#]*)(.*)$/s;

/** Host (when written out) and path of an address, {} for a part known only when it runs. */
export function callPath(raw: string): { host: string | null; path: string | null } {
  let s = raw.trim();
  let host: string | null = null;
  const m = Absolute.exec(s);
  if (m) {
    host = m[1];
    host = host.slice(host.lastIndexOf('@') + 1);
    s = m[2];
  } else if (s.startsWith('{}')) s = s.slice(2);
  const cut = s.search(/[?#]|&[^/]*$/);   // &: a query part added after a path that already had one (path + '&' + search)
  if (cut >= 0) s = s.slice(0, cut);
  // {} is a part known only when the program runs; {id} is how generated clients (NSwag) write one.
  const segments = s.split('/').filter(x => x.length > 0).map(x => (x.includes('{}') || /\{[\w.-]+\}/.test(x) ? '{}' : x.toLowerCase()));
  if (host !== null && (host.length === 0 || host.includes('{}'))) host = null;
  return segments.some(x => x !== '{}') ? { host, path: '/' + segments.join('/') } : { host, path: null };
}

/** Said of a call whose address is written out and is the root of a host: the address is in the code, and it has no path a route could be matched by. */
export const RootCall = 'HTTP call to the root of a host: it has no path to match a route by';

/** The host of an address that is written out and has no path at all (http://localhost:3000, https://api.example.com/), else null:
 * not an address with a part known only when the program runs, and not a path without a host. */
export function rootHost(raw: string): string | null {
  const m = Absolute.exec(raw.trim());
  if (!m || raw.includes('{}')) return null;
  const host = m[1].slice(m[1].lastIndexOf('@') + 1);
  const rest = m[2].replace(/[?#].*$/s, '');
  return host.length > 0 && rest.split('/').every(x => x.length === 0) ? host : null;
}

function split(k: string): { verb: string; path: string[] } {
  const space = k.indexOf(' ');
  return space < 0 ? { verb: 'ANY', path: [] } : { verb: k.slice(0, space), path: k.slice(space + 1).split('/').filter(x => x.length > 0) };
}

function verbs(a: string, b: string): boolean {
  return a === b || a === 'ANY' || b === 'ANY';
}

/** -1 when the call does not reach the served route, else higher the more fixed parts agree.
 * partial: the route's prefix is not known, so only the end of the call is compared. */
export function match(call: string, serve: string, partial: boolean): number {
  const c = split(call), s = split(serve);
  if (!verbs(c.verb, s.verb)) return -1;
  let cp = c.path;
  const sp = s.path;
  if (partial) {
    if (cp.length < sp.length) return -1;
    cp = cp.slice(cp.length - sp.length);
  }
  let score = 0;
  for (let i = 0; i < sp.length; i++) {
    if (sp[i] === '{*}') return score;
    if (i >= cp.length) return -1;
    if (sp[i] === cp[i]) score += sp[i] !== '{}' ? 4 : 1;
    else if (sp[i] !== '{}' && cp[i] !== '{}') return -1;
  }
  return cp.length === sp.length ? score : -1;
}

/** A part of a request that reads as a value: a number, a UUID, a long hexadecimal id. */
const ValuePart = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,})$/i;

/** How many words of the call a served route takes as one of its values (`/_api/users` against `/{}/users`): a
 * value in the call (`/members/12` against `/members/{}`) is not counted. Compared at the end when partial, as match does. */
export function guessed(call: string, serve: string, partial: boolean): number {
  const c = split(call), s = split(serve);
  const cp = partial ? c.path.slice(Math.max(0, c.path.length - s.path.length)) : c.path;
  let n = 0;
  for (let i = 0; i < Math.min(cp.length, s.path.length); i++) if (s.path[i] === '{}' && cp[i] !== '{}' && !ValuePart.test(cp[i])) n++;
  return n;
}

/** How many fixed parts of a served route the call fills with a value it does not know (`/{}` against `/cache`). */
export function unnamed(call: string, serve: string, partial: boolean): number {
  const c = split(call), s = split(serve);
  const cp = partial ? c.path.slice(Math.max(0, c.path.length - s.path.length)) : c.path;
  let n = 0;
  for (let i = 0; i < Math.min(cp.length, s.path.length); i++) if (cp[i] === '{}' && s.path[i] !== '{}' && s.path[i] !== '{*}') n++;
  return n;
}

/** A looser test for a call whose base address is not in the code: the call's path is the end of the served path. */
export function endsWith(call: string, serve: string): boolean {
  const c = split(call), s = split(serve);
  if (!verbs(c.verb, s.verb) || c.path.length >= s.path.length || c.path.length === 0) return false;
  const tail = s.path.slice(s.path.length - c.path.length);
  let fixedParts = 0;
  for (let i = 0; i < c.path.length; i++) {
    if (tail[i] === '{*}') return false;
    if (tail[i] === c.path[i]) { if (c.path[i] !== '{}') fixedParts++; }
    else if (tail[i] !== '{}' && c.path[i] !== '{}') return false;
  }
  return fixedParts > 0;
}

export function join(...parts: (string | null | undefined)[]): string {
  const segs = parts.filter((p): p is string => !!p).flatMap(p => p.split('/')).filter(s => s.length > 0);
  return '/' + segs.join('/');
}
