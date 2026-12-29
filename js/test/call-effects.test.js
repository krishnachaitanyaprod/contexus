// What a caller does on the line of a call is given beside that call, and only that: asked who uses a function, the
// store is asked once for what each caller does, however many calls the caller makes, and each call still gets the
// facts of its own line. Every value is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env, timeout: 60000 });
let dir;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'contexus-call-effects-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { express: '^4.18.0' } }));
  // b calls a on lines 4 and 5, c on line 7.
  writeFileSync(join(dir, 'app.js'), "const app = require('express')();\nfunction a(q, s) { s.send('a'); }\nfunction b() {\n  a(1, 2);\n  a(3, 4);\n}\nfunction c() { a(5, 6); }\napp.get('/a', a);\n");
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  // Facts as a reader places them on the line of a call (a setting read through the called function): b reads K1 on
  // line 4 and K2 on line 5, and K3 on line 6, where it calls nothing; c reads K1 on line 7.
  const db = new DatabaseSync(join(dir, '.ctx', 'store.db'));
  try {
    const thing = db.prepare("SELECT * FROM entities WHERE kind = 'variable' LIMIT 1").get(), tc = Object.keys(thing);
    const addThing = db.prepare(`INSERT INTO entities(${tc.join(', ')}) VALUES (${tc.map(() => '?').join(', ')})`);
    for (const k of ['K1', 'K2', 'K3']) addThing.run(...tc.map(c => c === 'id' ? `config:${k}` : c === 'kind' ? 'config_key' : c === 'name' ? k : ['file', 'line_start', 'line_end'].includes(c) ? null : thing[c]));
    const call = db.prepare("SELECT * FROM edges WHERE rel = 'calls' LIMIT 1").get(), ec = Object.keys(call);
    const addFact = db.prepare(`INSERT INTO edges(${ec.join(', ')}) VALUES (${ec.map(() => '?').join(', ')})`);
    [['b', 'K1', 4], ['b', 'K2', 5], ['b', 'K3', 6], ['c', 'K1', 7]].forEach(([src, k, line], n) =>
      addFact.run(...ec.map(c => c === 'id' ? `placed:${n}` : c === 'src' ? `js:function:app.js#${src}` : c === 'rel' ? 'reads_config' : c === 'dst' ? `config:${k}` : c === 'evidence_line' ? line : c === 'disc' ? `p${n}` : call[c])));
  } finally { db.close(); }
});
after(() => { rmSync(dir, { recursive: true, force: true }); });

test('each call of one caller gets what the caller does on that call\'s line, and nothing of its other lines', () => {
  const r = run(dir, 'retrieve', 'impact', 'entity=a', 'format=json');
  assert.equal(r.status, 0, r.stderr);
  const items = JSON.parse(r.stdout).items;
  const users = items.filter(i => i.section === 'direct users' && i.rel === 'calls').map(i => `${i.src} ${i.file}:${i.line}`).sort();
  assert.deepEqual(users, ['b app.js:4', 'b app.js:5', 'c app.js:7']);
  const placed = items.filter(i => i.rel === 'reads_config').map(i => `${i.section} ${i.src} ${i.dst} ${i.file}:${i.line}`).sort();
  assert.deepEqual(placed, ['effects b K1 app.js:4', 'effects b K2 app.js:5', 'effects c K1 app.js:7']);
});

test('the same question asked again in one session of the server gives the same facts', () => {
  const ask = id => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'impact', arguments: { entity: 'a', format: 'json' } } });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
  const r = spawnSync(process.execPath, [bin, 'mcp'], { cwd: dir, encoding: 'utf8', env, timeout: 60000, input: [init, { jsonrpc: '2.0', method: 'notifications/initialized' }, ask(2), ask(3)].map(m => JSON.stringify(m)).join('\n') + '\n' });
  const out = r.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l));
  const facts = id => { const t = out.find(o => o.id === id).result.content[0].text; return JSON.parse(t.slice(t.indexOf('{'))).items.map(i => `${i.section} ${i.rel} ${i.src} ${i.dst} ${i.file}:${i.line}`); };
  assert.ok(facts(2).includes('effects reads_config b K2 app.js:5'));
  assert.deepEqual(facts(3), facts(2));
});
