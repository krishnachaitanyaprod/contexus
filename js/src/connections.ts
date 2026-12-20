import * as contract from './contract.js';
import { writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { Facts, Entity, ordinal } from './facts.js';
import { Door, doorOf } from './boundary.js';
import * as graph from './graph.js';
import * as linker from './linker.js';
import * as outside from './outside.js';
import * as redact from './redact.js';

export interface ConnectionsResult { inside: number; outside: number; targets: string[] }

interface Placed { door: Door; project: string }

/** .ctx/connections.md: calls between the projects of this repository, and the calls nothing in it answers. */
export function write(outDir: string, facts: Facts): ConnectionsResult {
  const projectOf = graph.projects(facts);
  const projects = new Map([...facts.entities.values()].filter(e => e.kind === 'project').map(e => [e.id, e]));
  // Where a project is: the folder it says (a package), or the folder of its project file.
  const folder = (p: Entity) => (typeof p.attrs.folder === 'string' ? p.attrs.folder : p.file && p.file.includes('/') ? p.file.slice(0, p.file.lastIndexOf('/')) : '');
  const placedOne = (p: Entity) => typeof p.attrs.folder === 'string' || p.file !== null;
  const twice = new Set([...projects.values()].map(p => p.name).filter((n, i, all) => all.indexOf(n) !== i));
  const label = (p: Entity) => (twice.has(p.name) ? `${p.name} (${folder(p) || '.'})` : p.name);
  const dirs = [...projects.values()].filter(placedOne).map(p => ({ dir: folder(p), id: p.id })).sort((a, b) => b.dir.length - a.dir.length);
  const projectOfEdge = (src: string, file: string | null): string => {
    const id = projectOf.get(src);
    if (id) return label(projects.get(id)!);
    const f = facts.entities.get(src)?.file ?? file;
    const found = f === null ? undefined : dirs.find(d => d.dir.length === 0 || f.startsWith(d.dir + '/'));
    return found ? label(projects.get(found.id)!) : '(no project)';
  };
  const names = new Map<string, string[]>([['(no project)', []]]);
  for (const p of projects.values())
    names.set(label(p), [p.name, posix.basename(folder(p))].map(linker.letters).filter(n => n.length >= 3));
  const where = new Map([...projects.values()].map(p => [label(p), folder(p)]));

  const placed: Placed[] = [];
  const seen = new Set<string>();
  for (const e of facts.edges.values()) {
    const d = doorOf(facts, e);
    if (!d) continue;
    const p = { door: d, project: projectOfEdge(e.src, e.file) };
    const k = JSON.stringify(p);
    if (!seen.has(k)) { seen.add(k); placed.push(p); }
  }
  const serves = new Map<string, Placed[]>();
  for (const p of placed.filter(x => x.door.dir === 'serves')) (serves.get(p.door.kind) ?? serves.set(p.door.kind, []).get(p.door.kind)!).push(p);

  const inside: { call: Placed; serve: Placed; exact: boolean }[] = [];
  const outsideCalls: Placed[] = [];
  for (const call of placed.filter(p => p.door.dir === 'calls')) {
    const candidates = serves.get(call.door.kind) ?? [];
    let scored = candidates.map(s => ({ serve: s, score: linker.score(call.door, s.door) })).filter(x => x.score >= 0);
    if (scored.some(x => x.serve.project === call.project)) continue;
    const exact = scored.length > 0;
    if (!exact) scored = candidates.filter(s => s.project !== call.project && linker.possible(call.door, s.door)).map(s => ({ serve: s, score: 0 }));
    // A host written in the code that names one of the projects settles which one is meant.
    if (call.door.host !== null) {
      const host = linker.letters(call.door.host);
      if (host.length > 0) {
        const named = scored.filter(x => (names.get(x.serve.project) ?? []).some(n => host.includes(n)));
        if (named.length > 0) scored = named;
        else if (!exact) scored = []; // a host that names none of them, and only a loose match: somebody else's service
      }
    }
    const byProject = new Map<string, { serve: Placed; score: number }[]>();
    for (const x of scored) (byProject.get(x.serve.project) ?? byProject.set(x.serve.project, []).get(x.serve.project)!).push(x);
    let best = [...byProject.values()].flatMap(g => { const max = Math.max(...g.map(y => y.score)); return g.filter(y => y.score === max); });
    if (new Set(best.map(x => x.serve.project)).size > 1) {
      const from = (where.get(call.project) ?? '').split('/').filter(s => s);
      const shared = (project: string) => {
        const to = (where.get(project) ?? '').split('/').filter(s => s);
        let n = 0;
        while (n < from.length && n < to.length && from[n].toLowerCase() === to[n].toLowerCase()) n++;
        return n;
      };
      const most = Math.max(...best.map(x => shared(x.serve.project)));
      best = best.filter(x => shared(x.serve.project) === most);
    }
    for (const b of best) inside.push({ call, serve: b.serve, exact });
    if (best.length === 0) outsideCalls.push(call);
  }

  const lines: string[] = ['# Connections', ''];
  lines.push('How the projects of this repository reach each other over the network (HTTP, messages, queues, gRPC, WCF), and which of its calls nothing in this repository answers. Worked out by matching every call in `boundary.md` with what is served. Calls made by tests are left out.', '');
  const site = (d: Door) => `\`${d.member.length > 0 ? d.member : '?'}\`` + (d.file === null ? '' : ` (\`${d.file}:${d.line}\`)`);
  lines.push('## Between the projects of this repository', '');
  const groups = new Map<string, typeof inside>();
  for (const x of inside) {
    const k = `${x.call.project}\u0000${x.serve.project}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(x);
  }
  const keys = [...groups.keys()].sort(ordinal);
  if (keys.length === 0) lines.push('None found: no project calls a route, message, queue or service that another project of this repository serves.');
  for (const k of keys) {
    const [from, to] = k.split('\u0000');
    lines.push(`### ${from} → ${to}`, '');
    const list = groups.get(k)!.sort((a, b) => ordinal(a.call.door.kind, b.call.door.kind) || ordinal(a.call.door.key, b.call.door.key) || ordinal(a.call.door.file, b.call.door.file) || (a.call.door.line ?? 0) - (b.call.door.line ?? 0));
    const out = [...new Set(list.map(x => `- ${linker.label(x.call.door)} from ${site(x.call.door)} → handled by ${site(x.serve.door)}${x.exact ? '' : ' (**possible**: only the end of the path agrees)'}${contract.sentences(contract.compare(x.call.door, x.serve.door)).map(f => `\n  - fields: ${f}`).join('')}`))];
    lines.push(...out.slice(0, 300), '');
  }

  lines.push('## Calls that nothing in this repository answers', '');
  const targets: string[] = [];
  if (outsideCalls.length === 0) lines.push('None.');
  else {
    lines.push('The other end of these is not in this repository. If it is a service in another repository, name that repository once with `contexus link <git address or folder>` and the two are matched in `neighbours.md`. If it is somebody else\'s service (a payment provider, say), nothing more can be read.', '');
    const group = (o: Placed) => o.door.kind === 'http' ? (o.door.host !== null ? `HTTP calls to host \`${o.door.host}\`` : 'HTTP calls whose host is not in the code')
      : o.door.kind === 'message' ? 'Messages published that nothing here consumes' : o.door.kind === 'queue' ? 'Queues and topics written that nothing here reads'
      : o.door.kind === 'grpc' ? 'gRPC services called' : 'WCF services called';
    const byGroup = new Map<string, Placed[]>();
    for (const o of outsideCalls) (byGroup.get(group(o)) ?? byGroup.set(group(o), []).get(group(o))!).push(o);
    for (const g of [...byGroup.keys()].sort(ordinal)) {
      lines.push(`### ${g}`, '');
      const list = byGroup.get(g)!.sort((a, b) => ordinal(a.door.key, b.door.key) || ordinal(a.door.file, b.door.file) || (a.door.line ?? 0) - (b.door.line ?? 0));
      const out = [...new Set(list.map(o => `- ${linker.label(o.door)} from ${site(o.door)} in ${o.project}`))];
      lines.push(...out.slice(0, 300));
      if (out.length > 300) lines.push(`- … and ${out.length - 300} more`);
      lines.push('');
      targets.push(`${g.replace(/`/g, '')}: ${new Set(list.map(o => o.door.key)).size}`);
    }
  }
  writeFileSync(join(outDir, 'connections.md'), redact.text(lines.join('\n') + '\n'));
  outside.write(outDir, dedupe(outsideCalls.map(o => o.door)));
  return {
    inside: new Set(inside.map(x => JSON.stringify([x.call.project, x.serve.project, x.call.door.kind, x.call.door.key]))).size,
    outside: new Set(outsideCalls.map(o => JSON.stringify([o.door.kind, o.door.key, o.door.host]))).size,
    targets,
  };
}

function dedupe(doors: Door[]): Door[] {
  const seen = new Map<string, Door>();
  for (const d of doors) seen.set(JSON.stringify(d), d);
  return [...seen.values()];
}
