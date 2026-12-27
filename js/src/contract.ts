// What two ends of one connection say about the fields that go over it, laid side by side. Each end is what its
// reader saw in the code (boundary.json): the fields a caller puts in a body and reads from the answer, the fields
// a handler takes and answers with. Nothing here says a side is wrong: a difference is given as what each side
// has, with how the names were compared and what was not seen.
import type { Door } from './boundary.js';

export interface Contract {
  /** How names were matched: "wire" when both sides give the names as they go over the wire, else "loose" (capitals, _ and - apart). */
  compared: 'wire' | 'loose';
  /** In the body or message the caller gives, and not among what the receiving side takes. */
  sent_not_taken?: string[];
  /** Read by the receiving code, and not in the body or message this caller gives. */
  taken_not_sent?: string[];
  /** Read from the answer by the caller, and not in what the handler answers with. */
  read_not_answered?: string[];
  /** What could not be compared, and why. */
  not_compared?: string[];
  /** How many names agree on each part that was compared. */
  agree?: { body?: number; answer?: number };
}

interface Side { names: string[]; wire: boolean; open: boolean }

const last = (n: string) => n.slice(n.lastIndexOf('.') + 1);
const loose = (n: string) => n.replace(/[_-]/g, '').toLowerCase();

/** Names as given, with the wire name where one is written. `named` says whether all of them are wire names. */
function side(names: string[] | undefined, named: string | undefined, wire: Record<string, string> | undefined, open: boolean): Side | null {
  if (!names) return null;
  const all = wire ? names.every(n => wire[last(n)] !== undefined) : false;
  return { names: [...new Set(names.map(n => wire?.[last(n)] ?? last(n)))], wire: named === 'wire' || all, open };
}

/** What the receiving side takes: the keys its handler reads (JavaScript), or the members of the type it takes (.NET). */
function takes(serve: Door): { has: Side | null; used: Side | null } {
  if (serve.takes) { const s = side(serve.takes, 'wire', undefined, serve.takes_open === true); return { has: s, used: s }; }
  if (!serve.reads_recorded || !serve.carries) return { has: null, used: null };
  // Only the members of what comes in itself are fields of the body or message: a member of the class of one of them is a
  // field one level down, which a caller's list does not hold. A message is its own class. A route whose door does not say
  // which class the body is read into (one written before that was recorded) is not compared: the classes a handler uses
  // are also the services it is handed and what it makes from the request.
  const top = serve.top ?? (serve.kind === 'message' ? [last(serve.key)] : null);
  if (!top) return { has: null, used: null };
  const own = (n: string) => top.includes(last(n.slice(0, Math.max(0, n.lastIndexOf('.')))));
  if (!serve.carries.some(own)) return { has: null, used: null };
  const has = side(serve.carries.filter(own), undefined, serve.wire, (serve.carries_more ?? 0) > 0);
  const uses = (serve.does ?? []).filter(a => a.what === 'uses' && own(a.name)).map(a => a.name);
  // A member read only by code the walk did not enter is not in the list: then the list is open.
  const used = side(uses, undefined, serve.wire, (serve.does_more ?? 0) > 0 || (serve.handed_on?.length ?? 0) > 0);
  return { has, used };
}

function diff(a: Side, b: Side, wire: boolean): { only: string[]; same: number } {
  const key = wire ? (n: string) => n : loose;
  const there = new Set(b.names.map(key));
  const only = a.names.filter(n => !there.has(key(n))).sort();
  return { only, same: a.names.length - only.length };
}

/** Null when neither end records anything about the fields. */
export function compare(call: Door, serve: Door): Contract | null {
  const sent = side(call.sends, call.sends_named, call.sends_wire, call.sends_open === true);
  const read = side(call.reads, 'wire', undefined, call.reads_open === true);
  const { has, used } = takes(serve);
  // An answer whose reader says nothing about how its names are given is a JavaScript object: its keys are the wire names.
  const answered = side(serve.answers, serve.answers_named ?? 'wire', serve.answers_wire, serve.answers_open === true);
  if (!sent && !read && !has && !answered) return null;
  const sides = [sent, has, read, answered].filter((s): s is Side => s !== null);
  const wire = sides.every(s => s.wire);
  const out: Contract = { compared: wire ? 'wire' : 'loose' };
  const not: string[] = [];
  const agree: { body?: number; answer?: number } = {};
  if (sent && has) {
    const d = diff(sent, has, wire);
    agree.body = d.same;
    if (d.only.length > 0) { if (has.open) not.push(`${d.only.length} sent ${d.only.length === 1 ? 'field is' : 'fields are'} not in the part of the receiving side that was seen (${d.only.slice(0, 8).join(', ')}): it was not seen whole`); else out.sent_not_taken = d.only; }
    if (used && used.names.length > 0) {
      const u = diff(used, sent, wire);
      if (u.only.length > 0) { if (sent.open) not.push(`${u.only.length} ${u.only.length === 1 ? 'field' : 'fields'} the receiving code reads (${u.only.slice(0, 8).join(', ')}) ${u.only.length === 1 ? 'is' : 'are'} not in the part of the body that was seen: it is built where the reader did not follow`); else out.taken_not_sent = u.only; }
    }
  } else if (sent || has) not.push(sent ? 'what the receiving side takes from the body was not seen' : 'no body was seen at the call');
  if (read && answered) {
    const d = diff(read, answered, wire);
    agree.answer = d.same;
    if (d.only.length > 0) { if (answered.open) not.push(`${d.only.length} ${d.only.length === 1 ? 'field' : 'fields'} read from the answer (${d.only.slice(0, 8).join(', ')}) ${d.only.length === 1 ? 'is' : 'are'} not in the part of the answer that was seen`); else out.read_not_answered = d.only; }
  } else if (read || answered) not.push(read ? 'what the handler answers with was not seen' : 'what the caller reads from the answer was not seen');
  if (not.length > 0) out.not_compared = not;
  if (agree.body !== undefined || agree.answer !== undefined) out.agree = agree;
  return out;
}

/** One or more plain sentences for a page or a reply; empty when there is nothing to say. */
export function sentences(c: Contract | null): string[] {
  if (!c) return [];
  const out: string[] = [];
  const list = (v: string[]) => v.slice(0, 12).map(n => `\`${n}\``).join(', ') + (v.length > 12 ? ` and ${v.length - 12} more` : '');
  if (c.sent_not_taken) out.push(`sent and not among what the receiving side takes: ${list(c.sent_not_taken)}`);
  if (c.taken_not_sent) out.push(`read by the receiving code and not sent here: ${list(c.taken_not_sent)}`);
  if (c.read_not_answered) out.push(`read from the answer and not in what is answered: ${list(c.read_not_answered)}`);
  const differs = out.length > 0;
  if (!differs && c.agree && (c.agree.body ?? 0) + (c.agree.answer ?? 0) > 0)
    out.push(`the fields seen on both sides agree (${[c.agree.body !== undefined ? `${c.agree.body} in the body` : null, c.agree.answer !== undefined ? `${c.agree.answer} in the answer` : null].filter(Boolean).join(', ')})`);
  if (out.length > 0) out.push(c.compared === 'wire' ? 'names compared as they go over the wire' : 'names compared without regard to capitals, _ and -: the wire form is set by a serialiser the reader does not see, so a difference in form alone is not listed and may still be one');
  for (const n of c.not_compared ?? []) out.push(`not compared: ${n}`);
  return out;
}
