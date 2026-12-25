// One sync of the configured scopes into the knowledge store, the same for every source. A connector (jira.ts,
// confluence.ts) says what a scope holds and reads a document; this decides what to read, what to keep and what to
// remove, and records how far it got so that a sync that stops is carried on, not started again.
//
// Each sync:
// 1. Lists every document in each scope, ids and current versions only, page by page, saving the place after each page.
//    Only a full list can show what went: a document missing from it is not taken for changed.
// 2. Reads the documents that are new or changed, and the versions of them the source still keeps that are not held.
// 3. Asks the source again about each document held but no longer listed. One it says cannot be read (not found or
//    not allowed, which Atlassian does not always tell apart), or one in the trash, is removed with all its history. One it still shows but
//    outside every configured scope is removed too. One it gives no clear answer about is kept, and the sync is partial.
// A request that fails (no reply, a refusal to renew, too many requests) never removes anything.
import { createHash } from 'node:crypto';
import type { Database } from '../sqlite.js';
import * as k from './db.js';
import { SignedOut } from './auth.js';

export interface Listed { id: string; version: number; updated: string }
/** The source's answer that a document or scope cannot be read by this identity. */
export interface Gone { gone: 'not-found' | 'forbidden' | 'not-readable'; detail?: string }
export interface Read {
  doc: Omit<k.Doc, 'scope'>; version: k.Version; sections: k.Section[]; entities: k.KEntity[]; edges: k.KEdge[];
  /** Put aside by the source but still readable (a page in the trash): removed with its history, as if deleted. */
  trashed?: string;
}
export interface Connector {
  source: 'jira' | 'confluence';
  /**
   * 'source' (the default): the source numbers its versions, and Listed.version is that number. 'observed': it does not
   * (Jira); Listed.updated says when it last changed, to `precisionMs`, and each different text read is a new version
   * numbered here in the order read. One read again with the text held is not a new version.
   */
  numbering?: 'source' | 'observed';
  precisionMs?: number;
  /** One page of a scope's documents. */
  list(scope: string, cursor: string | null): Promise<{ items: Listed[]; next: string | null } | Gone>;
  /** The document as it is now. */
  read(id: string): Promise<Read | Gone>;
  /** The versions the source keeps, newest first; [] when it keeps none apart from the current one. */
  history(id: string): Promise<{ number: number; time: string }[]>;
  /** One kept version, or null when the source lists it but gives no text for it. */
  readVersion(id: string, number: number): Promise<Read | Gone | null>;
}
const isGone = (x: unknown): x is Gone => typeof x === 'object' && x !== null && 'gone' in x;

export interface Outcome { scope: string; outcome: 'complete' | 'partial' | 'failed'; listed: number; read: number; versions: number; not_held: number; removed: number; problems: string[] }

const Tables = `
CREATE TABLE IF NOT EXISTS doc_scopes (doc TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY (doc, scope));
CREATE TABLE IF NOT EXISTS checkpoints (scope TEXT PRIMARY KEY, run TEXT NOT NULL, phase TEXT NOT NULL, cursor TEXT, started_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_seen (run TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL, version INT NOT NULL, updated TEXT NOT NULL, done INT NOT NULL DEFAULT 0,
  PRIMARY KEY (run, scope, id));
CREATE TABLE IF NOT EXISTS sync_pending (id TEXT PRIMARY KEY);`;

/** A run older than this starts again from the list, rather than carrying on from a list that may be stale. */
const StaleRunMs = 24 * 3600_000;

/**
 * Personal data is kept out of everything stored: an email address becomes [email], and a mention of a person, or an
 * Atlassian account id, becomes [person], wherever it is written. The readers turn mentions they parse into [person]
 * too; this catches the forms that come through as text. A name written as plain words is not recognised.
 */
const Email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const Person = [
  /\[~(?:accountid:)?[^\]\s]+\]/g,                                    // Jira wiki markup: [~accountid:…], [~username]
  /<ri:user\b[^>]*\/?>(?:\s*<\/ri:user>)?/g,                                 // Confluence storage format
  /\b(?:qm:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f-]{36}\b/g, // qm:… account ids
  /\b\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,  // 557058:… account ids
  /\b[0-9a-f]{24}\b/g,                                                  // older 24-hex account ids
];
export const scrub = (s: string) => Person.reduce((t, re) => t.replace(re, '[person]'), s.replace(Email, '[email]'));

export interface Options { maxVersions?: number; now?: () => string; /** Set by the engine itself for the second pass over a scope carried on. */ again?: boolean }

/**
 * Removes what no scope of any repository asks for any more. `scopes` is every scope some repository still chooses
 * (db.claim), not only those of the repository that started the sync: a scope taken out of one .ctx/sources.json takes
 * a document with it only when no other scope, of this or another repository, holds the document too. Called after the
 * sync, so that what a scope still chosen also holds was recorded as held by it first and keeps its history.
 */
export function dropUnconfigured(db: Database, scopes: string[]): number {
  db.exec(Tables);
  const marks = scopes.map(() => '?').join(',') || "''";
  db.prepare(`DELETE FROM doc_scopes WHERE scope NOT IN (${marks})`).run(...scopes);
  const docs = db.prepare('SELECT id FROM documents WHERE id NOT IN (SELECT doc FROM doc_scopes)').all() as { id: string }[];
  k.settle(db);
  for (const d of docs) { k.forget(db, d.id, 'its scope is no longer configured'); db.prepare('DELETE FROM sync_pending WHERE id = ?').run(d.id); }
  db.prepare(`DELETE FROM checkpoints WHERE scope NOT IN (${marks})`).run(...scopes);
  return docs.length;
}

const hold = (db: Database, doc: string, scope: string) => {
  if (db.prepare('SELECT 1 FROM documents WHERE id = ?').get(doc)) db.prepare('INSERT OR IGNORE INTO doc_scopes(doc, scope) VALUES (?, ?)').run(doc, scope);
};

export async function syncScopes(db: Database, connector: Connector, scopes: string[], all: string[], o: Options = {}): Promise<Outcome[]> {
  db.exec(Tables);
  const out: Outcome[] = [];
  const now = o.now ?? (() => new Date().toISOString());
  const listedNow = new Map<string, string>();
  const runs = new Map<string, string>();
  const listedOk = new Set<string>();
  // Scopes whose list was begun by an earlier sync that stopped. Their list is as old as that sync: once it is
  // finished they are listed again here, so that what this sync reports is true as of this sync.
  const carried: string[] = [];

  // 1. Lists.
  for (const scope of scopes) {
    const res: Outcome = { scope, outcome: 'complete', listed: 0, read: 0, versions: 0, not_held: 0, removed: 0, problems: [] };
    out.push(res);
    let cp = db.prepare('SELECT run, phase, cursor, started_at FROM checkpoints WHERE scope = ?').get(scope) as { run: string; phase: string; cursor: string | null; started_at: string } | undefined;
    if (!cp || cp.phase === 'done' || Date.now() - Date.parse(cp.started_at) > StaleRunMs) {
      if (cp) db.prepare('DELETE FROM sync_seen WHERE run = ?').run(cp.run);
      const run = createHash('sha1').update(`${scope}\u0000${now()}\u0000${Math.random()}`).digest('hex').slice(0, 12);
      cp = { run, phase: 'list', cursor: null, started_at: now() };
      db.prepare('INSERT OR REPLACE INTO checkpoints(scope, run, phase, cursor, started_at) VALUES (?, ?, ?, ?, ?)').run(scope, run, 'list', null, cp.started_at);
    } else if (!o.again) carried.push(scope);
    runs.set(scope, cp.run);
    try {
      while (cp.phase === 'list') {
        const page = await connector.list(scope, cp.cursor);
        if (isGone(page)) {
          // The source says the whole scope cannot be read by this identity: nothing of it is kept.
          // A document another scope holds too is asked for by itself: the source says whether this identity still reads it.
          const docs = db.prepare('SELECT doc AS id FROM doc_scopes WHERE scope = ?').all(scope) as { id: string }[];
          db.prepare('DELETE FROM doc_scopes WHERE scope = ?').run(scope);
          for (const d of docs) {
            let keep = false;
            if (db.prepare(`SELECT 1 FROM doc_scopes WHERE doc = ? AND scope IN (${all.map(() => '?').join(',') || "''"})`).get(d.id, ...all)) {
              try { const one = await connector.read(d.id); keep = !isGone(one) && !one.trashed; }
              catch (e) { if (e instanceof SignedOut) throw e; keep = true; res.outcome = 'partial'; res.problems.push(`${d.id}: the source gave no clear answer about it: ${(e as Error).message}; kept for now`); }
            }
            if (!keep) { k.forget(db, d.id, `the scope cannot be read (${page.gone})`); res.removed++; }
          }
          k.settle(db);
          db.prepare("UPDATE checkpoints SET phase = 'done' WHERE scope = ?").run(scope);
          db.prepare('DELETE FROM sync_seen WHERE run = ?').run(cp.run);
          res.problems.push(`${scope} cannot be read by this identity (${page.gone})`);
          cp.phase = 'gone';
          break;
        }
        db.exec('BEGIN');
        const put = db.prepare('INSERT OR REPLACE INTO sync_seen(run, scope, id, version, updated, done) VALUES (?, ?, ?, ?, ?, 0)');
        for (const it of page.items) put.run(cp.run, scope, it.id, it.version, it.updated);
        db.prepare('UPDATE checkpoints SET cursor = ?, phase = ? WHERE scope = ?').run(page.next, page.next ? 'list' : 'read', scope);
        db.exec('COMMIT');
        cp.cursor = page.next;
        if (!page.next) cp.phase = 'read';
      }
      if (cp.phase !== 'gone') listedOk.add(scope);
    } catch (e) {
      if (e instanceof SignedOut) throw e;
      res.outcome = 'partial'; res.problems.push(`listing ${scope} stopped: ${(e as Error).message}`);
    }
    // A document two configured scopes both hold (an issue named by key in a project also chosen, a page in a space
    // also chosen) is kept once, under the first of them in .ctx/sources.json.
    if (listedOk.has(scope)) for (const r of db.prepare('SELECT id FROM sync_seen WHERE run = ?').all(cp.run) as { id: string }[]) if (!listedNow.has(r.id)) listedNow.set(r.id, scope);
  }

  // 2. Reads.
  const max = o.maxVersions ?? 25;
  for (const res of out) {
    if (!listedOk.has(res.scope)) continue;
    const run = runs.get(res.scope)!;
    const todo = db.prepare('SELECT id, version, updated FROM sync_seen WHERE run = ? AND done = 0').all(run) as unknown as Listed[];
    res.listed = (db.prepare('SELECT count(*) AS n FROM sync_seen WHERE run = ?').get(run) as { n: number }).n;
    for (const it of todo) {
      try {
        if (listedNow.get(it.id) !== res.scope) { hold(db, it.id, res.scope); db.prepare('UPDATE sync_seen SET done = 1 WHERE run = ? AND scope = ? AND id = ?').run(run, res.scope, it.id); continue; }
        const held = db.prepare('SELECT max(number) AS n FROM versions WHERE doc = ? AND held = 1').get(it.id) as { n: number | null };
        const had = db.prepare('SELECT scope, checked_at FROM documents WHERE id = ?').get(it.id) as { scope: string; checked_at: string } | undefined;
        // A document whose earlier versions were being read when a sync stopped is read again, to finish them.
        const unfinished = db.prepare('SELECT 1 FROM sync_pending WHERE id = ?').get(it.id) !== undefined;
        // Held already under another scope (of this repository or of another): not read again, only recorded as held here too.
        if (held.n === null || !had || unfinished || changed(db, connector, it, held.n, had.checked_at)) {
          db.prepare('INSERT OR IGNORE INTO sync_pending(id) VALUES (?)').run(it.id);
          const cur = await connector.read(it.id);
          if (isGone(cur) || cur.trashed) {
            // Listed a moment ago, refused now: the access changed during the sync. Or put in the trash, which is taken
            // for deleted: it may never come back, and the person who trashed it meant it gone. Not kept, history included.
            if (had) { k.forget(db, it.id, isGone(cur) ? `it cannot be read (${cur.gone})` : 'it was put in the trash'); res.removed++; }
          } else {
            if (connector.numbering === 'observed') {
              // Numbered here: the text read is a new version only when it differs from the newest held.
              const last = db.prepare('SELECT number, body_hash FROM versions WHERE doc = ? ORDER BY number DESC LIMIT 1').get(it.id) as { number: number; body_hash: string | null } | undefined;
              const fresh = scrubbed(cur, res.scope);
              if (last?.body_hash !== k.bodyHash(fresh.sections)) {
                k.putVersion(db, fresh.doc, { ...cur.version, number: (last?.number ?? 0) + 1, how: 'observed', observed_at: now() }, fresh.sections, fresh.entities, cur.edges);
                res.read++;
              }
            } else { put(db, cur, res.scope, 'observed', now()); res.read++; }
            const hist = await connector.history(it.id);
            const have = new Set((db.prepare('SELECT number FROM versions WHERE doc = ?').all(it.id) as { number: number }[]).map(r => r.number));
            let n = 0;
            for (const h of hist) {
              if (have.has(h.number) || h.number === cur.version.number) continue;
              const doc = { ...cur.doc, scope: res.scope };
              if (n++ >= max) { k.knowVersion(db, doc, { number: h.number, source_time: h.time, how: 'recovered' }); res.not_held++; continue; }
              const v = await connector.readVersion(it.id, h.number);
              if (v === null || isGone(v)) { k.knowVersion(db, doc, { number: h.number, source_time: h.time, how: 'recovered' }); res.not_held++; }
              else { put(db, v, res.scope, 'recovered', null); res.versions++; }
            }
            // Set after the earlier versions, which may come without the current title.
            db.prepare('UPDATE documents SET key = ?, title = ?, url = ? WHERE id = ?').run(cur.doc.key, cur.doc.title === null ? null : scrub(cur.doc.title), cur.doc.url, it.id);
            k.setState(db, it.id, 'visible', now());
          }
          db.prepare('DELETE FROM sync_pending WHERE id = ?').run(it.id);
        }
        hold(db, it.id, res.scope);
        db.prepare('UPDATE sync_seen SET done = 1 WHERE run = ? AND scope = ? AND id = ?').run(run, res.scope, it.id);
      } catch (e) {
        if (e instanceof SignedOut) throw e;
        res.outcome = 'partial'; res.problems.push(`${it.id}: ${(e as Error).message}`);
      }
    }
  }

  // 3. What was held but is no longer listed in any scope.
  for (const res of out) {
    if (!listedOk.has(res.scope)) continue;
    if (res.outcome === 'partial') continue; // the reads did not all finish: carried on next time, nothing judged missing yet
    // Held by this scope and not in its list now. Listed in another scope of this sync: it is there, and only leaves
    // this scope. Otherwise the source is asked: gone or in the trash, it is removed whatever else holds it (a deletion
    // or a loss of access is for every repository); still readable, it stays while a scope some repository chooses
    // holds it, and is removed when none does.
    const mine = new Set((db.prepare('SELECT id FROM sync_seen WHERE run = ? AND scope = ?').all(runs.get(res.scope)!, res.scope) as { id: string }[]).map(r => r.id));
    const held = db.prepare('SELECT doc AS id FROM doc_scopes WHERE scope = ?').all(res.scope) as { id: string }[];
    const marks = all.map(() => '?').join(',') || "''";
    for (const d of held) {
      if (mine.has(d.id)) continue;
      try {
        if (!listedNow.has(d.id)) {
          const now2 = await connector.read(d.id);
          if (isGone(now2)) { k.forget(db, d.id, `it cannot be read (${now2.gone})`); res.removed++; continue; }
          if (now2.trashed) { k.forget(db, d.id, 'it was put in the trash'); res.removed++; continue; }
        }
        db.prepare('DELETE FROM doc_scopes WHERE doc = ? AND scope = ?').run(d.id, res.scope);
        if (!db.prepare(`SELECT 1 FROM doc_scopes WHERE doc = ? AND scope IN (${marks})`).get(d.id, ...all)) { k.forget(db, d.id, 'it is no longer in a configured scope'); res.removed++; }
        else k.settle(db);
      } catch (e) {
        if (e instanceof SignedOut) throw e;
        res.outcome = 'partial'; res.problems.push(`${d.id} is no longer listed and the source gave no clear answer about it: ${(e as Error).message}; kept for now`);
      }
    }
    if (res.outcome === 'complete') {
      db.prepare("UPDATE checkpoints SET phase = 'done' WHERE scope = ?").run(res.scope);
      db.prepare('DELETE FROM sync_seen WHERE run = ?').run(runs.get(res.scope)!);
    }
  }
  const again = carried.filter(s => out.find(r => r.scope === s)?.outcome === 'complete');
  if (again.length) {
    for (const second of await syncScopes(db, connector, again, all, { ...o, again: true })) {
      const first = out.find(r => r.scope === second.scope)!;
      Object.assign(first, { outcome: second.outcome, listed: second.listed, read: first.read + second.read, versions: first.versions + second.versions,
        not_held: first.not_held + second.not_held, removed: first.removed + second.removed, problems: [...first.problems, ...second.problems] });
    }
  }
  return out;
}

/**
 * Whether a listed document may have changed since the newest version held. With the source's own numbers: a higher
 * number. Without (Jira): another "updated" time than the one held, or the same one when the last check was made within
 * its precision of it, since a change later in that same minute shows the same time.
 */
function changed(db: Database, c: Connector, it: Listed, held: number, checkedAt: string): boolean {
  if (c.numbering !== 'observed') return it.version > held;
  const v = db.prepare('SELECT source_time FROM versions WHERE doc = ? AND number = ?').get(it.id, held) as { source_time: string } | undefined;
  const listed = Date.parse(it.updated);
  if (!v || Number.isNaN(listed) || listed !== Date.parse(v.source_time)) return true;
  return Date.parse(checkedAt) < listed + (c.precisionMs ?? 0);
}

function scrubbed(r: Read, scope: string) {
  return {
    sections: r.sections.map(s => ({ ...s, title: s.title === null ? null : scrub(s.title), text: scrub(s.text) })),
    entities: r.entities.map(e => ({ ...e, name: scrub(e.name) })),
    doc: { ...r.doc, title: r.doc.title === null ? null : scrub(r.doc.title), scope },
  };
}

function put(db: Database, r: Read, scope: string, how: 'observed' | 'recovered', observedAt: string | null): void {
  const { sections, entities, doc } = scrubbed(r, scope);
  k.putVersion(db, doc, { ...r.version, how, observed_at: observedAt ?? undefined }, sections, entities, r.edges);
}
