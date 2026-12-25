// A sync killed at a random point, twenty times over a source that keeps changing (plan criterion 7): after every
// kill the store opens, is whole and holds no version without its text; carried on to the end it holds exactly what
// a sync that was never stopped holds, and nothing of a document deleted along the way. Every value is made up.
//
// This file is also the process that gets killed: run with CONTEXUS_KILL_CHILD set, it syncs once and exits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const Tenant = 'brightleaf.atlassian.net', Scope = 'jira:project:SHOP', Docs = 40, Rounds = 20;
const versionsAt = (i, round) => 2 + Math.floor((round + (i % 5)) / 5);
const goneAt = (i, round) => i < Math.floor(round / 4);
const word = (i, v) => `CHECK${i}V${v}WORD`;
const pause = (ms) => new Promise(r => setTimeout(r, ms));

/** The source as it stands at a round: documents gain versions and the first ones are deleted, round by round. */
function source(round) {
  const live = () => Array.from({ length: Docs }, (_, i) => i).filter(i => !goneAt(i, round));
  const n = (id) => Number(id.split(':')[2]);
  const view = (i, v) => ({ doc: { id: `jira:k:${i}`, source: 'jira', key: `SHOP-${i}`, title: `Issue ${i}`, url: `https://${Tenant}/browse/SHOP-${i}` },
    version: { number: v, source_time: new Date(Date.UTC(2026, 0, 1 + v, 10)).toISOString(), how: 'observed' },
    sections: [{ anchor: 'description', title: 'Description', text: `Issue ${i} as of version ${v}. ${word(i, v)}\n\n${'More of the same text. '.repeat(40)}` }],
    entities: [{ id: `jira:k:${i}`, kind: 'jira:issue', name: `Issue ${i}` }], edges: [] });
  return {
    source: 'jira',
    async list(_scope, cursor) {
      await pause(2);
      const all = live(), start = cursor ? Number(cursor) : 0;
      return { items: all.slice(start, start + 7).map(i => ({ id: `jira:k:${i}`, version: versionsAt(i, round), updated: view(i, versionsAt(i, round)).version.source_time })), next: start + 7 < all.length ? String(start + 7) : null };
    },
    async read(id) { await pause(2); const i = n(id); return goneAt(i, round) ? { gone: 'not-found' } : view(i, versionsAt(i, round)); },
    async history(id) { await pause(1); const i = n(id); return Array.from({ length: versionsAt(i, round) }, (_, x) => ({ number: versionsAt(i, round) - x, time: view(i, versionsAt(i, round) - x).version.source_time })); },
    async readVersion(id, v) { await pause(1); return view(n(id), v); },
  };
}

if (process.env.CONTEXUS_KILL_CHILD) {
  const k = await import('../dist/knowledge/db.js');
  const engine = await import('../dist/knowledge/engine.js');
  const db = k.open(process.env.CONTEXUS_KILL_CHILD, Tenant, 'acct-k');
  process.stdout.write('started\n');
  const [o] = await engine.syncScopes(db, source(Number(process.env.CONTEXUS_KILL_ROUND)), [Scope], [Scope]);
  db.close();
  process.stdout.write(`${o.outcome}\n`);
  process.exit(0);
}

let dir, k, engine;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-killed-'));
  process.env.CONTEXUS_HOME = dir;
  k = await import('../dist/knowledge/db.js');
  engine = await import('../dist/knowledge/engine.js');
});
after(() => rmSync(dir, { recursive: true, force: true }));

// The limits below are for the slowest machine these run on: a Windows runner starts a process and writes a file some
// 25 times slower than Linux (70 s and 40 s here, where Linux takes 3 s and 1.5 s).
/** Runs one sync in its own process; with `after` set, kills it that many milliseconds after it has opened the store. */
function child(path, round, killAfter) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, CONTEXUS_HOME: dir, CONTEXUS_KILL_CHILD: path, CONTEXUS_KILL_ROUND: String(round) } });
    let out = '', err = '', timer;
    p.stdout.on('data', d => { out += d; if (killAfter !== undefined && !timer && out.includes('started')) timer = setTimeout(() => p.kill('SIGKILL'), killAfter); });
    p.stderr.on('data', d => { err += d; });
    p.on('close', (status, signal) => { clearTimeout(timer); done({ status, signal, out, err }); });
  });
}

/** What the store holds: every held version's text by document and number. */
const held = (db) => db.prepare('SELECT s.doc, s.version, s.text FROM sections s JOIN versions v ON v.doc = s.doc AND v.number = s.version WHERE v.held = 1 ORDER BY s.doc, s.version, s.ord').all().map(r => `${r.doc}@${r.version}:${r.text.slice(0, 50)}`);

function whole(db, where) {
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(r => Object.values(r)[0]), ['ok'], where);
  assert.equal(db.prepare('SELECT count(*) AS n FROM versions v WHERE v.held = 1 AND NOT EXISTS (SELECT 1 FROM sections s WHERE s.doc = v.doc AND s.version = v.number)').get().n, 0, `${where}: a held version without its text`);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sections s WHERE NOT EXISTS (SELECT 1 FROM versions v WHERE v.doc = s.doc AND v.number = s.version AND v.held = 1)').get().n, 0, `${where}: text without its version`);
  assert.equal(db.prepare('SELECT count(*) AS n FROM documents d WHERE NOT EXISTS (SELECT 1 FROM versions v WHERE v.doc = d.id)').get().n, 0, `${where}: a document without a version`);
  assert.equal(db.prepare('SELECT count(*) AS n FROM versions v WHERE NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = v.doc)').get().n, 0, `${where}: a version without its document`);
  assert.equal(db.prepare('SELECT count(*) AS n FROM k_entities e WHERE NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = e.doc)').get().n, 0, `${where}: an entity without its document`);
  for (const r of db.prepare('SELECT s.doc, s.version, s.text FROM sections s').all()) {
    const i = Number(r.doc.split(':')[2]);
    assert.ok(r.text.includes(word(i, r.version)), `${where}: ${r.doc} version ${r.version} holds another version's text`);
  }
}

test('a sync killed at a random point, twenty times: the store is whole after each, and ends as one never stopped', { timeout: 300_000 }, async () => {
  const path = join(dir, 'killed', 'knowledge.db');
  let killed = 0, finished = 0;
  for (let attempt = 1; killed < Rounds && attempt <= 100; attempt++) {
    const round = Math.min(Rounds, attempt);
    const r = await child(path, round, 1 + Math.floor(Math.random() * 90));
    if (r.signal === 'SIGKILL') killed++; else { finished++; assert.equal(r.status, 0, r.err); }
    const db = k.open(path, Tenant, 'acct-k');
    whole(db, `after attempt ${attempt}`);
    db.close();
  }
  assert.equal(killed, Rounds, `${killed} runs were killed before their end (${finished} finished first)`);

  // Carried on with nothing killing it: complete, by a sync that reads less than everything.
  const last = await child(path, Rounds);
  assert.equal(last.status, 0, last.err);
  assert.match(last.out, /complete/);
  const db = k.open(path, Tenant, 'acct-k');
  whole(db, 'at the end');

  const clean = k.open(join(dir, 'clean', 'knowledge.db'), Tenant, 'acct-k');
  const [o] = await engine.syncScopes(clean, source(Rounds), [Scope], [Scope]);
  assert.equal(o.outcome, 'complete', o.problems.join('; '));
  { const a = held(db), b = held(clean); assert.deepEqual({ onlyKilled: a.filter(x => !b.includes(x)), onlyClean: b.filter(x => !a.includes(x)) }, { onlyKilled: [], onlyClean: [] }, 'the same documents, versions and text as a sync that was never stopped'); }
  assert.equal(db.prepare('SELECT count(*) AS n FROM documents').get().n, Docs - Math.floor(Rounds / 4));
  assert.equal(db.prepare('SELECT count(*) AS n FROM versions WHERE held = 0').get().n, 0, 'every version the source keeps was read in the end');
  db.close(); clean.close();

  // Nothing of the documents deleted along the way is left in any file of the store.
  const folder = join(dir, 'killed');
  for (const f of readdirSync(folder)) {
    const bytes = readFileSync(join(folder, f)).toString('latin1');
    for (let i = 0; i < Math.floor(Rounds / 4); i++) assert.ok(!bytes.includes(`CHECK${i}V`), `${f} still holds text of deleted issue ${i}`);
  }
});

test('questions asked of the store while a sync writes to it are answered, each from a whole state', { timeout: 180_000 }, async () => {
  const path = join(dir, 'busy', 'knowledge.db');
  const first = await child(path, 1);
  assert.equal(first.status, 0, first.err);
  const writing = child(path, Rounds);
  let asked = 0, done = false;
  writing.then(() => { done = true; });
  while (!done) {
    const db = k.openForReading(path);
    assert.ok(db, 'the store opens for reading while it is written');
    try {
      whole(db, `question ${asked} during the sync`);
      asked++;
    } finally { db.close(); }
    await pause(3);
  }
  assert.equal((await writing).status, 0);
  assert.ok(asked >= 5, `${asked} questions were asked while the sync ran`);
});
