// The rows of a store as a sorted list of strings, for comparing two stores row by row. Usage: import { rows, diff }.
import { DatabaseSync } from 'node:sqlite';
export function rows(path, views = null) {
  const db = typeof path === 'string' ? new DatabaseSync(path, { readOnly: true }) : path;
  const p = views ?? '';
  const out = [];
  for (const r of db.prepare(`select id,kind,name,file,line_start,line_end,provenance,attrs from ${p}entities`).all()) out.push('n' + JSON.stringify(Object.values(r)));
  for (const r of db.prepare(`select id,src,rel,dst,disc,attrs,provenance,origin,evidence_file,evidence_line from ${p}edges`).all()) out.push('e' + JSON.stringify(Object.values(r)));
  for (const r of db.prepare(`select id,entity,reason,file,line,attrs from ${p}gaps`).all()) out.push('g' + JSON.stringify(Object.values(r)));
  for (const r of db.prepare(`select id,words,context,role,line from ${p}search`).all()) out.push('s' + JSON.stringify(Object.values(r)));
  for (const r of db.prepare(`select path,hash from ${p}files`).all()) out.push('f' + JSON.stringify(Object.values(r)));
  if (typeof path === 'string') db.close();
  return out.sort();
}
export function diff(a, b) {
  const A = new Set(a), B = new Set(b);
  return { a: a.length, b: b.length, onlyA: a.filter(x => !B.has(x)), onlyB: b.filter(x => !A.has(x)) };
}
