import type { Facts, Edge } from './facts.js';

/** The project every module, class and function belongs to: entity id -> project id. */
export function projects(facts: Facts): Map<string, string> {
  const owner = new Map<string, string>();
  const members = new Map<string, string[]>();
  for (const e of facts.edges.values())
    if (e.rel === 'has_member') {
      const list = members.get(e.src);
      if (list) list.push(e.dst); else members.set(e.src, [e.dst]);
    }
  for (const d of facts.edges.values()) {
    if (d.rel !== 'declares') continue;
    const stack = [d.dst];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (owner.has(id)) continue;
      owner.set(id, d.src);
      for (const m of members.get(id) ?? []) stack.push(m);
    }
  }
  return owner;
}

export function index(facts: Facts): { out: Map<string, Edge[]>; in: Map<string, Edge[]> } {
  const out = new Map<string, Edge[]>(), into = new Map<string, Edge[]>();
  for (const e of facts.edges.values()) {
    (out.get(e.src) ?? out.set(e.src, []).get(e.src)!).push(e);
    (into.get(e.dst) ?? into.set(e.dst, []).get(e.dst)!).push(e);
  }
  return { out, in: into };
}
