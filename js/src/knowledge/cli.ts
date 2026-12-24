// contexus sources status|sync [--in <folder>] [--json]
// The only commands that will reach the network once a connector is built. In this build there is no connector:
// `sync` says so and changes nothing.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import * as home from './home.js';
import * as overlay from './overlay.js';
import { lastSyncs, due } from './sync.js';
import { openForReading } from './db.js';

export const Usage = 'contexus sources status [--in <folder>] [--json]\ncontexus sources sync [--in <folder>]';

export function run(args: string[], say: (s: string) => void, tell: (s: string) => void): number {
  const sub = args[0];
  const at = args.indexOf('--in');
  const root = resolve(at >= 0 && args[at + 1] ? args[at + 1] : '.');
  let c: overlay.Config | null;
  try { c = overlay.config(root); } catch (e) { tell(`contexus sources: ${(e as Error).message}`); return 1; }
  if (sub === 'status') {
    if (!c) { say(args.includes('--json') ? JSON.stringify({ configured: false }) : `No documents are configured for ${root}: .ctx/${overlay.ConfigName} names none.`); return 0; }
    const identity = home.identityOf(c.tenant);
    const path = identity ? home.storePath(c.tenant, identity) : null;
    let outside: string | null = null;
    if (path) try { home.checkOutsideRepositories(path, root); } catch (e) { outside = (e as Error).message; }
    const counts = new Map<string, number>();
    if (path && existsSync(path) && !outside) {
      const db = openForReading(path);
      try { for (const r of db?.prepare("SELECT scope, count(*) AS n FROM documents WHERE state = 'visible' GROUP BY scope").all() as { scope: string; n: number }[] ?? []) counts.set(r.scope, Number(r.n)); }
      finally { db?.close(); }
    }
    const syncs = lastSyncs(root) ?? c.scopes.map(scope => ({ scope, at: null, outcome: null }));
    const report = { configured: true, tenant: c.tenant, site: c.site, identity_signed_in: identity !== null, store: path, store_problem: outside,
      sync: c.sync, due: identity ? due(root) : [], scopes: syncs.map(s => ({ ...s, documents: counts.get(s.scope) ?? 0 })), connector: 'not built in this version' };
    if (args.includes('--json')) { say(JSON.stringify(report, null, 2)); return 0; }
    say(`Documents for ${root}: ${c.site}`);
    say(identity ? `Signed in: an identity is signed in for ${c.tenant} on this machine.` : `Signed in: no identity is signed in for ${c.tenant} on this machine; documents are not answered.`);
    if (path) say(`Kept in: ${path} (outside every repository${outside ? `: NOT, ${outside}` : ''}).`);
    for (const s of report.scopes) say(`  ${s.scope}: ${s.documents} documents; ${s.at ? `last synced ${s.at}${s.outcome && s.outcome !== 'complete' ? ` (${s.outcome})` : ''}` : 'never synced'}`);
    say(`Sync: ${c.sync.auto ? `automatic before a question, when a scope is older than ${c.sync.freshness_minutes} minutes (stopped after ${c.sync.timeout_seconds} s)` : 'by hand only (contexus sources sync)'}.`);
    say('Connector: not built in this version; nothing is read from Atlassian yet.');
    return 0;
  }
  if (sub === 'sync') {
    if (!c) { tell(`contexus sources sync: no documents are configured in ${root}/.ctx/${overlay.ConfigName}`); return 1; }
    tell('contexus sources sync: no connector is built in this version; nothing was read and nothing changed.');
    return 2;
  }
  tell(Usage);
  return 1;
}
