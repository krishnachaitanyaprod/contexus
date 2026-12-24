// contexus sources status|sign-in|sign-out|sync [--in <folder>] [--json]
// The only commands that reach the network. sign-in asks the person to approve read-only access in their browser;
// sync reads the configured scopes; sign-out takes the access back and deletes everything kept for the identity.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as home from './home.js';
import * as overlay from './overlay.js';
import * as auth from './auth.js';
import { lastSyncs, due } from './sync.js';
import { open, openForReading, noteSync } from './db.js';
import { Mcp } from './mcp.js';
import { syncScopes, dropUnconfigured } from './engine.js';
import { connectorFor } from './connectors.js';
import * as disk from './disk.js';

export const Usage = `contexus sources status [--in <folder>] [--json]   what is configured, who is signed in, what was synced
contexus sources sign-in [--in <folder>] [--port <n>]   approve read-only access in the browser
contexus sources sync [--in <folder>]                  read what changed in the configured scopes
contexus sources sign-out [--in <folder>]              take the access back and delete every document kept for it`;

export async function run(args: string[], say: (s: string) => void, tell: (s: string) => void): Promise<number> {
  const sub = args[0];
  const at = args.indexOf('--in');
  const root = resolve(at >= 0 && args[at + 1] ? args[at + 1] : '.');
  let c: overlay.Config | null;
  try { c = overlay.config(root); } catch (e) { tell(`contexus sources: ${(e as Error).message}`); return 1; }
  if (sub === 'status') return status(root, c, args.includes('--json'), say);
  if (sub !== 'sign-in' && sub !== 'sign-out' && sub !== 'sync') { tell(Usage); return 1; }
  if (!c) { tell(`contexus sources ${sub}: no documents are configured in ${root}/.ctx/${overlay.ConfigName}`); return 1; }

  if (sub === 'sign-in') {
    const p = args.indexOf('--port');
    const port = p >= 0 ? Number(args[p + 1]) : auth.DefaultPort;
    try {
      const r = await auth.signIn(c.tenant, s => tell(s), port);
      say(`Signed in to ${c.tenant} as ${r.identity} (an opaque id; no name or email is kept), to read only: ${r.scope ?? 'scopes not stated by Atlassian'}.`);
      if (r.replaced) say(`The identity signed in before (${r.replaced}) was signed out: its access was ${r.revokedReplaced ? 'taken back at Atlassian' : 'not confirmed as taken back at Atlassian'}, and every document kept for it was deleted.`);
      const w = disk.warning(home.storePath(c.tenant, r.identity));
      if (w) tell(w);
      return 0;
    } catch (e) { tell(`contexus sources sign-in: ${(e as Error).message}`); return 3; }
  }
  if (sub === 'sign-out') {
    const r = await auth.signOut(c.tenant);
    say(r.identity ? `Signed out ${r.identity}: the access was ${r.revoked ? 'taken back at Atlassian' : 'not confirmed as taken back at Atlassian (remove "Contexus" under your Atlassian account\'s connected apps)'}, and its tokens and every document kept for it were deleted.`
      : `No identity was signed in for ${c.tenant}.`);
    return 0;
  }

  // sync
  const identity = home.identityOf(c.tenant);
  if (!identity) { tell(`contexus sources sync: ${auth.signedOutReason(c.tenant) ? `signed out: ${auth.signedOutReason(c.tenant)}` : 'no identity is signed in'}; run contexus sources sign-in`); return 3; }
  const quiet = args.includes('--auto');
  // One sync of a store at a time: a second one started meanwhile (two questions with automatic sync on, a person and
  // an agent) would read the same documents again and number the same Jira states twice. It leaves, and says why.
  const lock = join(dirname(home.storePath(c.tenant, identity)), 'sync.lock');
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  const mine = () => { try { writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); return true; } catch { return false; } };
  if (!mine()) {
    let pid = NaN;
    try { pid = Number(readFileSync(lock, 'utf8').trim()); } catch { /* gone meanwhile */ }
    let alive = false;
    try { if (Number.isInteger(pid) && pid > 0) { process.kill(pid, 0); alive = true; } } catch (e) { alive = (e as NodeJS.ErrnoException).code === 'EPERM'; }
    // Left by a sync that was killed: taken over.
    if (!alive) { rmSync(lock, { force: true }); if (!mine()) alive = true; }
    if (alive) { if (!quiet) tell(`contexus sources sync: another sync of these documents is running${Number.isInteger(pid) ? ` (process ${pid})` : ''}; this one was not started`); return quiet ? 0 : 1; }
  }
  const db = open(home.storePath(c.tenant, identity), c.tenant, identity);
  let lost = false;
  try {
    const drop = () => { const n = dropUnconfigured(db, c.scopes); if (n > 0 && !quiet) say(`Removed ${n} documents whose scope is no longer configured.`); };
    // Renewed at the start of every sync: an access token outlives the removal of the app's access (Atlassian kept
    // answering one for its 8 hours), so the renewal is what finds out, at the next sync and not hours later.
    try { await auth.access(c.tenant, true); }
    catch (e) {
      tell(`contexus sources sync: ${e instanceof auth.SignedOut ? `${(e as Error).message}; everything kept for the account was deleted` : `renewing the access: ${(e as Error).message}; nothing was read or removed`}`);
      if (e instanceof auth.SignedOut) { lost = true; return 3; }
      for (const s of c.scopes) noteSync(db, s.split(':')[0], s, new Date().toISOString(), 'failed', `renewing the access: ${(e as Error).message}`.slice(0, 500));
      drop();
      return 1;
    }
    const mcp = new Mcp(c.tenant);
    let failed = false, unbuilt = 0;
    for (const source of ['jira', 'confluence'] as const) {
      const scopes = c.scopes.filter(s => s.startsWith(`${source}:`));
      if (scopes.length === 0) continue;
      const conn = connectorFor(source, mcp, c);
      if (!conn) { unbuilt++; tell(`contexus sources sync: the ${source} reader is not built in this version; nothing was read for ${scopes.join(', ')}`); continue; }
      const started = new Date().toISOString();
      try {
        for (const o of await syncScopes(db, conn, scopes, c.scopes)) {
          noteSync(db, source, o.scope, started, o.outcome, JSON.stringify({ listed: o.listed, read: o.read, versions: o.versions, not_held: o.not_held, removed: o.removed, problems: o.problems.slice(0, 20) }));
          if (o.outcome !== 'complete') failed = true;
          if (!quiet) say(`${o.scope}: ${o.outcome}; ${o.listed} listed, ${o.read} read, ${o.versions} earlier versions read, ${o.not_held} known but not held, ${o.removed} removed${o.problems.length ? `\n  ${o.problems.slice(0, 5).join('\n  ')}` : ''}`);
        }
      } catch (e) {
        failed = true;
        tell(`contexus sources sync: ${(e as Error).message}`);
        // Signed out: the store was deleted, so nothing more is written to it.
        if (e instanceof auth.SignedOut) { lost = true; return 3; }
        for (const s of scopes) noteSync(db, source, s, started, 'failed', (e as Error).message.slice(0, 500));
      }
    }
    // After the reads: what a scope still configured also holds was moved to it above, with its history; the rest goes.
    drop();
    if (unbuilt > 0 && !failed) return 2;
    return failed ? 1 : 0;
  } finally {
    db.close();
    rmSync(lock, { force: true });
    // Signed out during the sync: what is kept for the identity was deleted then, except a file still open (Windows).
    if (lost || home.identityOf(c.tenant) !== identity) auth.removeIdentity(c.tenant, identity);
  }
}

function status(root: string, c: overlay.Config | null, json: boolean, say: (s: string) => void): number {
  if (!c) { say(json ? JSON.stringify({ configured: false }) : `No documents are configured for ${root}: .ctx/${overlay.ConfigName} names none.`); return 0; }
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
  const reason = identity ? null : auth.signedOutReason(c.tenant);
  const report = { configured: true, tenant: c.tenant, site: c.site, identity_signed_in: identity !== null, identity, signed_out: reason, store: path, store_problem: outside,
    disk_encryption: path ? disk.encryption(path) : null,
    sync: c.sync, due: identity ? due(root) : [], scopes: syncs.map(s => ({ ...s, documents: counts.get(s.scope) ?? 0 })),
    readers: { jira: 'issues, comments and change log', confluence: 'pages and their kept versions; no comments or attachments' } };
  if (json) { say(JSON.stringify(report, null, 2)); return 0; }
  say(`Documents for ${root}: ${c.site}`);
  say(identity ? `Signed in: ${identity}, to read only.` : `Signed in: no one${reason ? ` (signed out: ${reason})` : ''}; documents are not answered. Run contexus sources sign-in.`);
  if (path) say(`Kept in: ${path} (outside every repository${outside ? `: NOT, ${outside}` : ''}; disk encryption ${report.disk_encryption === 'on' ? 'on' : report.disk_encryption === 'off' ? 'OFF' : 'not known'}).`);
  for (const s of report.scopes) say(`  ${s.scope}: ${s.documents} documents; ${s.at ? `last synced ${s.at}${s.outcome && s.outcome !== 'complete' ? ` (${s.outcome})` : ''}` : 'never synced'}`);
  say(`Sync: ${c.sync.auto ? `automatic before a question, when a scope is older than ${c.sync.freshness_minutes} minutes (stopped after ${c.sync.timeout_seconds} s)` : 'by hand only (contexus sources sync)'}.`);
  say('Readers: Jira issues with their comments and change log; Confluence pages with the versions Confluence keeps (no comments or attachments).');
  return 0;
}
