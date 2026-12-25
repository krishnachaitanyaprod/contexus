// contexus sources status|sign-in|sign-out|sync [--in <folder>] [--json]
// The only commands that reach the network. sign-in asks the person to approve read-only access in their browser;
// sync reads the configured scopes; sign-out takes the access back and deletes everything kept for the identity.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import * as home from './home.js';
import * as overlay from './overlay.js';
import * as auth from './auth.js';
import { lastSyncs, due } from './sync.js';
import { open, openForReading, noteSync, claim, claimedElsewhere } from './db.js';
import { Mcp } from './mcp.js';
import { syncScopes, dropUnconfigured } from './engine.js';
import { connectorFor } from './connectors.js';
import * as disk from './disk.js';

export const Usage = `contexus sources status [--in <folder>] [--json]   what is configured, who is signed in, what was synced
contexus sources sign-in [--in <folder>] [--port <n>] [--auto-sync | --no-auto-sync]
                                                       approve read-only access in the browser, and say whether
                                                       documents are synced by themselves before a question
contexus sources sync [--in <folder>]                  read what changed in the configured scopes
contexus sources sign-out [--in <folder>]              take the access back and delete every document kept for it`;

/** What `sources sync --auto` leaves with when another sync of the same documents is running: nothing was read by this one. */
export const Busy = 4;

/**
 * Whether documents are synced by themselves before a question is the person's to say, once, at sign-in: a file that
 * does not state "sync.auto" is a newly configured one, and the answer is written into it. A file that states it is
 * never asked about and never changed, unless a flag says otherwise. Where nobody can be asked, nothing is turned on.
 */
async function automatic(root: string, c: overlay.Config, asked: boolean | undefined, say: (s: string) => void, tell: (s: string) => void): Promise<void> {
  const stated = overlay.autoStated(root);
  let on = asked;
  if (on === undefined) {
    if (stated !== undefined) return;
    const can = (process.stdin.isTTY && process.stderr.isTTY) || process.env.CONTEXUS_ASK === '1';
    if (!can) {
      say('Automatic sync is off: nobody could be asked here. To have documents synced before a question, run contexus sources sign-in --auto-sync, or put "sync": { "auto": true } in .ctx/sources.json; until then, run contexus sources sync by hand.');
      return;
    }
    // Lines are taken as they come, also several at once; the input ending without an answer is no answer.
    const rl = createInterface({ input: process.stdin });
    const lines: string[] = [];
    let wake: (() => void) | null = null, ended = false;
    rl.on('line', l => { lines.push(l); wake?.(); });
    rl.on('close', () => { ended = true; wake?.(); });
    try {
      while (on === undefined) {
        process.stderr.write(`Sync these documents by themselves before a question, when they were last read more than ${c.sync.freshness_minutes} minutes ago? Atlassian is then asked at those times, read-only, without asking you again. Type y for yes or n for no: `);
        if (lines.length === 0 && !ended) await new Promise<void>(r => { wake = r; });
        wake = null;
        if (lines.length === 0) { process.stderr.write('\n'); break; }
        const a = lines.shift()!.trim().toLowerCase();
        // Only a typed yes turns it on. Enter alone is no answer: nothing is turned on and nothing is written.
        if (a === 'y' || a === 'yes') on = true;
        else if (a === 'n' || a === 'no') on = false;
        else if (a === '') break;
      }
    } finally { rl.close(); }
    if (on === undefined) { say('Automatic sync is off: the question was not answered with yes or no, and nothing was written. Run contexus sources sign-in --auto-sync to turn it on.'); return; }
  }
  if (stated !== on) overlay.setAuto(root, on);
  say(on ? `Automatic sync is on: a question first syncs a scope last read more than ${c.sync.freshness_minutes} minutes ago ("sync": { "auto": true } in .ctx/sources.json; false turns it off).`
    : 'Automatic sync is off: run contexus sources sync by hand ("sync": { "auto": false } in .ctx/sources.json; true turns it on).');
}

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
    if (args.includes('--auto-sync') && args.includes('--no-auto-sync')) { tell('contexus sources sign-in: give --auto-sync or --no-auto-sync, not both'); return 1; }
    const asked = args.includes('--auto-sync') ? true : args.includes('--no-auto-sync') ? false : undefined;
    try {
      const r = await auth.signIn(c.tenant, s => tell(s), port);
      say(`Signed in to ${c.tenant} as ${r.identity} (an opaque id; no name or email is kept), to read only: ${r.scope ?? 'scopes not stated by Atlassian'}.`);
      if (r.replaced) say(`The identity signed in before (${r.replaced}) was signed out: its access was ${r.revokedReplaced ? 'taken back at Atlassian' : 'not confirmed as taken back at Atlassian'}, and every document kept for it was deleted.`);
      const w = disk.warning(home.storePath(c.tenant, r.identity));
      if (w) tell(w);
      await automatic(root, c, asked, say, tell);
      const missing = auth.missingFrom(r.scope);
      if (missing && missing.length > 0) {
        tell(`contexus sources sign-in: Atlassian granted less than was asked for. Not granted:\n${missing.map(m => `  ${m.scope}: needed for ${m.needed_for}`).join('\n')}\nRun contexus sources sign-in again and leave every item on Atlassian's page ticked. Until then a sync reads only part, or nothing.`);
        return 1;
      }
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
    // The lock is made and then written: read in between it is empty, which is a sync starting, not one that was
    // killed. It is read again for a moment before it is taken for abandoned.
    let pid = NaN;
    for (let i = 0; i < 25; i++) {
      let text: string | null = null;
      try { text = readFileSync(lock, 'utf8').trim(); } catch { /* gone meanwhile */ }
      if (text === null) break;
      if (text !== '') { pid = Number(text); break; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    let alive = false;
    try { if (Number.isInteger(pid) && pid > 0) { process.kill(pid, 0); alive = true; } } catch (e) { alive = (e as NodeJS.ErrnoException).code === 'EPERM'; }
    // Left by a sync that was killed: taken over.
    if (!alive) { rmSync(lock, { force: true }); if (!mine()) alive = true; }
    if (alive) { if (!quiet) tell(`contexus sources sync: another sync of these documents is running${Number.isInteger(pid) ? ` (process ${pid})` : ''}; this one was not started`); return quiet ? Busy : 1; }
  }
  // An automatic sync that waited for the place of another finds its work done: nothing is read a second time.
  if (quiet && due(root).length === 0) { rmSync(lock, { force: true }); return 0; }
  const db = open(home.storePath(c.tenant, identity), c.tenant, identity);
  let lost = false;
  try {
    // The documents are kept for the account, not for this repository: what another repository on this machine chose
    // stays, and only what no repository chooses any more is removed.
    const live = claim(db, repoKey(root), c.scopes, other => {
      if (!existsSync(other)) return undefined;
      try { const o = overlay.config(other); return o && o.tenant === c.tenant ? o.scopes : null; } catch { return undefined; }
    });
    const drop = () => { const n = dropUnconfigured(db, live); if (n > 0 && !quiet) say(`Removed ${n} documents that no repository's configured scopes hold any more.`); };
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
        for (const o of await syncScopes(db, conn, scopes, live)) {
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
  const elsewhere = new Set<string>();
  if (path && existsSync(path) && !outside) {
    const db = openForReading(path);
    try {
      const shared = !!db?.prepare("SELECT 1 FROM sqlite_master WHERE name = 'doc_scopes'").get();
      const q = shared ? "SELECT s.scope, count(*) AS n FROM doc_scopes s JOIN documents d ON d.id = s.doc WHERE d.state = 'visible' GROUP BY s.scope" : "SELECT scope, count(*) AS n FROM documents WHERE state = 'visible' GROUP BY scope";
      for (const r of db?.prepare(q).all() as { scope: string; n: number }[] ?? []) counts.set(r.scope, Number(r.n));
      if (db) for (const r of claimedElsewhere(db, repoKey(root))) if (c.scopes.includes(r.scope)) elsewhere.add(r.scope);
    }
    finally { db?.close(); }
  }
  const syncs = lastSyncs(root) ?? c.scopes.map(scope => ({ scope, at: null, outcome: null }));
  const reason = identity ? null : auth.signedOutReason(c.tenant);
  const grant = identity ? auth.grantOf(c.tenant) ?? null : null;
  const missing = identity ? auth.missingFrom(grant) : null;
  const report = { configured: true, tenant: c.tenant, site: c.site, identity_signed_in: identity !== null, identity, signed_out: reason, granted: identity ? grant : undefined, not_granted: missing ?? undefined, store: path, store_problem: outside,
    disk_encryption: path ? disk.encryption(path) : null,
    sync: c.sync, due: identity ? due(root) : [], scopes: syncs.map(s => ({ ...s, documents: counts.get(s.scope) ?? 0, also_chosen_elsewhere: elsewhere.has(s.scope) })),
    readers: { jira: 'issues, comments and change log', confluence: 'pages and their kept versions; no comments or attachments' } };
  if (json) { say(JSON.stringify(report, null, 2)); return 0; }
  say(`Documents for ${root}: ${c.site}`);
  say(identity ? `Signed in: ${identity}, to read only.` : `Signed in: no one${reason ? ` (signed out: ${reason})` : ''}; documents are not answered. Run contexus sources sign-in.`);
  if (missing && missing.length > 0) say(`  NOT GRANTED at sign-in: ${missing.map(m => `${m.scope} (${m.needed_for})`).join('; ')}. Run contexus sources sign-in again and leave every item ticked.`);
  if (path) say(`Kept in: ${path} (outside every repository${outside ? `: NOT, ${outside}` : ''}; disk encryption ${report.disk_encryption === 'on' ? 'on' : report.disk_encryption === 'off' ? 'OFF' : 'not known'}).`);
  for (const s of report.scopes) say(`  ${s.scope}: ${s.documents} documents${s.also_chosen_elsewhere ? ' (another repository on this machine reads this scope too; they are kept once)' : ''}; ${s.at ? `last synced ${s.at}${s.outcome && s.outcome !== 'complete' ? ` (${s.outcome})` : ''}` : 'never synced'}`);
  say(`Sync: ${c.sync.auto ? `automatic before a question, when a scope is older than ${c.sync.freshness_minutes} minutes (stopped after ${c.sync.timeout_seconds} s)` : 'by hand only (contexus sources sync)'}.`);
  say('Readers: Jira issues with their comments and change log; Confluence pages with the versions Confluence keeps (no comments or attachments).');
  return 0;
}

/** How a repository is named in the store's claims: its folder, links resolved. */
export function repoKey(root: string): string { try { return realpathSync(resolve(root)); } catch { return resolve(root); } }
