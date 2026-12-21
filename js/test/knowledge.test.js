// A check of the schema, not a feature: can the store hold knowledge that is not code (a requirement, a decision,
// a business rule, a document), tied to code, without a change to its tables? No reader of such knowledge exists.
// A part is written here by hand, as a third reader would write one, and put together with the JavaScript reader's.
// What works is asserted; what does not is asserted too, and written down in docs/knowledge-schema.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, cpSync, rmSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Facts, fileHash } from '../dist/facts.js';
import * as store from '../dist/store.js';
import * as harvest from '../dist/harvest.js';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });
const ask = (dir, tool, ...args) => { const r = run(dir, 'retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
let dir;
const AddToCart = 'js:function:web/src/cart.ts#addToCart';

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'ctx-knowledge-'));
  cpSync(join(here, 'fixtures', 'tests'), dir, { recursive: true });
  mkdirSync(join(dir, 'docs', 'adr'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'requirements.md'), '# Requirements\n\n## REQ-12\nA cart total is the sum of its lines, doubled (see addToCart).\n');
  writeFileSync(join(dir, 'docs', 'adr', '0003-totals.md'), '# ADR-0003: totals are computed by the cart\n\nStatus: accepted. Supersedes ADR-0001.\nPOST /cart answers with the total.\n');
  assert.equal(run(dir, 'index', '.').status, 0);

  const f = new Facts();
  for (const p of ['docs/requirements.md', 'docs/adr/0003-totals.md']) f.files.set(p, fileHash(join(dir, p)));
  const req = f.entity('doc:requirement:REQ-12', 'requirement', 'REQ-12', 'docs/requirements.md', 3, 4);
  req.attrs.text = 'A cart total is the sum of its lines, doubled';
  const adr = f.entity('doc:decision:ADR-0003', 'decision', 'ADR-0003 totals are computed by the cart', 'docs/adr/0003-totals.md', 1, 4);
  adr.attrs.status = 'accepted';
  f.entity('doc:decision:ADR-0001', 'decision', 'ADR-0001');
  f.entity('doc:rule:cart-total', 'business_rule', 'cart total is doubled', 'docs/requirements.md', 4, 4);
  // Stated by the document's own text (it names the symbol); tied by a rule, so said as inferred.
  Object.assign(f.edge('doc:requirement:REQ-12', 'specifies', AddToCart, 'docs/requirements.md', 4, 'inferred').attrs, { rule: 'doc.names-symbol', how: 'the text names addToCart' });
  Object.assign(f.edge('doc:decision:ADR-0003', 'decides', 'http:route:POST /cart', 'docs/adr/0003-totals.md', 4, 'inferred').attrs, { rule: 'doc.names-route' });
  f.edge('doc:decision:ADR-0003', 'supersedes', 'doc:decision:ADR-0001', 'docs/adr/0003-totals.md', 3);
  f.edge('doc:rule:cart-total', 'stated_in', 'doc:requirement:REQ-12', 'docs/requirements.md', 4);
  const part = join(dir, '.ctx', 'parts', 'docs.db');
  store.write(part, f, { schema_version: store.SchemaVersion, engine: 'docs', pipeline_version: '0.0.0-check', fingerprint: 'check', reading: 'source', read_seconds: '0', records: '',
    covers: JSON.stringify({ source: '\\.md$', skip: ['node_modules', '.git', '.ctx'] }), summary: '{}', snapshot: '', branch: '', uncommitted: '[]', watched: '{}', environment: '[]' }, '');
  // The reader's own file is kept packed: unpacked here to be put together with the documents' part.
  const js = join(dir, '.ctx', 'parts', 'js.db');
  writeFileSync(js, gunzipSync(readFileSync(js + '.gz')));
  harvest.merge([{ engine: 'js', path: js }, { engine: 'docs', path: part }], join(dir, '.ctx', 'store.db'));
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('holds: things that are not code, tied to code, each with its file, line, reader and how it was arrived at', () => {
  assert.equal(harvest.metaOf(join(dir, '.ctx', 'store.db')).engine, 'js+docs');
  // From the code's side: what is written about it comes back with the code's own facts.
  const into = ask(dir, 'neighbours', 'entity=addToCart', 'direction=in');
  const spec = into.items.find(i => i.rel === 'specifies');
  assert.deepEqual([spec.src, spec.dst, spec.file, spec.line, spec.basis, spec.rule, spec.dst_kind], ['REQ-12', 'addToCart', 'docs/requirements.md', 4, 'inferred', 'doc.names-symbol', 'function']);
  // The code's own facts are untouched by the other part.
  assert.ok(into.items.some(i => i.rel === 'tests' && i.src === "test('cart > adds one')"));
  // From the knowledge's side: found by name, and what it is tied to, code or not.
  const found = ask(dir, 'resolve', 'entity=REQ-12');
  assert.deepEqual(found.items.filter(i => i.section === 'match').map(i => [i.dst_kind, i.dst, i.file, i.line]), [['requirement', 'REQ-12', 'docs/requirements.md', 3]]);
  const adr = ask(dir, 'neighbours', 'entity=doc:decision:ADR-0003');
  assert.deepEqual(adr.items.map(i => [i.rel, i.dst]).sort(), [['decides', 'POST /cart'], ['supersedes', 'ADR-0001']]);
  // Evidence is the document's own lines.
  const ev = ask(dir, 'evidence', `id=${spec.id}`);
  assert.equal(ev.file, 'docs/requirements.md');
  assert.ok(ev.lines.some(l => /see addToCart/.test(l.text)), JSON.stringify(ev.lines));
  // A document that changed after it was read: its facts are stale like any other, and left out unless asked for.
  appendFileSync(join(dir, 'docs', 'requirements.md'), '\nChanged.\n');
  const after_ = ask(dir, 'neighbours', 'entity=addToCart', 'direction=in');
  assert.ok(!after_.items.some(i => i.rel === 'specifies'));
  assert.ok(after_.stale_left_out.files.includes('docs/requirements.md'));
  assert.equal(ask(dir, 'neighbours', 'entity=addToCart', 'direction=in', 'include_stale=true').items.find(i => i.rel === 'specifies').state, 'stale');
});

test('does not hold yet: said here so that it is known, and written down in docs/knowledge-schema.md', () => {
  // 1. The tools that walk (impact, slice, context) follow relations listed in their code: a relation of another
  //    reader is given by `neighbours` only. A change to addToCart does not bring up the requirement that specifies it.
  assert.ok(!ask(dir, 'impact', 'entity=addToCart', 'include_stale=true').items.some(i => i.rel === 'specifies'));
  // 2. A statement a person wrote and a fact a compiler resolved have one basis between them: a `supersedes` the
  //    document states is "resolved", the word used for code that was parsed.
  assert.equal(ask(dir, 'neighbours', 'entity=doc:decision:ADR-0003').items.find(i => i.rel === 'supersedes').basis, 'resolved');
  // 3. Something with no file in the repository (ADR-0001, known only by its number) has no state and no evidence.
  const old = ask(dir, 'resolve', 'entity=ADR-0001').items.find(i => i.section === 'match');
  assert.deepEqual([old.file, old.state], [null, 'unknown']);
  // 4. Nothing runs such a reader: the next read puts together the readers the core knows, and the part is not in it.
  assert.equal(run(dir, 'index', '.').status, 0);
  assert.equal(harvest.metaOf(join(dir, '.ctx', 'store.db')).engine, 'js');
});
