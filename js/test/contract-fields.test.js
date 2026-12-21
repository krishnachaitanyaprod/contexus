// What the JavaScript reader records of the content of a contract: the fields a call sends and reads of the answer,
// the fields a handler takes and answers with. A small repository is written, read with the built command, and its store asked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', CONTEXUS_NO_BACKGROUND: '1' } });

const files = {
  'package.json': `{ "name": "orders", "dependencies": { "express": "^4.19.0", "axios": "^1.7.0", "bullmq": "^5.0.0" } }
`,
  'src/client.ts': `import axios from 'axios';

export async function createOrder(sku: string, qty: number) {
  const res = await fetch('/api/orders', { method: 'POST', body: JSON.stringify({ sku, qty, 'gift-note': 'x' }) });
  const data = await res.json();
  return data.total + data.id;
}

export async function pay(order: any) {
  const { data } = await axios.post('/api/payments', { orderId: order.id, amount: order.total });
  const { status, receipt: slip } = data;
  return status + slip;
}

export async function refund(id: string, extra: object) {
  const res = await axios({ method: 'post', url: '/api/refunds', data: { id, ...extra } });
  return res.data;
}

export async function update(body: unknown) {
  await fetch('/api/orders/1', { method: 'PUT', body: JSON.stringify(body) });
}

export function list() {
  return fetch('/api/orders').then(r => r.json()).then(d => d.items);
}

export async function ping() {
  await fetch('/api/ping');
}

export async function cancel(id: string) {
  const payload = { id, reason: 'asked' };
  const res = await fetch('/api/cancellations', { method: 'POST', body: JSON.stringify(payload) });
  const done = await res.json();
  show(done);
  return done.at;
}

function send(path: string, data: object) {
  return fetch('/api' + path, { method: 'POST', body: JSON.stringify(data) });
}
export function rate(id: string) { return send('/ratings', { id, stars: 5 }); }
declare function show(x: unknown): void;
`,
  'src/server.js': `const express = require('express');
const { charge } = require('./charge');
const app = express();
app.use(express.json());

app.post('/api/orders', (req, res) => {
  const { sku, qty } = req.body;
  const note = req.body['gift-note'];
  res.status(201).json({ id: sku + note, total: qty * 2 });
});

app.post('/api/payments', async (req, res) => {
  const result = await charge(req.body);
  if (!result) return res.status(400).json({ error: 'declined' });
  res.json(result);
});

app.post('/api/refunds', (req, res) => {
  res.send({ refunded: req.body.id, ...req.body });
});

app.get('/api/ping', (req, res) => res.send('pong'));
app.listen(3000);
`,
  'src/charge.js': `exports.charge = async function charge(body) { return body; };
`,
  'src/events.js': `const { EventEmitter } = require('events');
const { Queue, Worker } = require('bullmq');
const bus = new EventEmitter();
const mail = new Queue('mail');

function place(order) {
  bus.emit('order.placed', { orderId: order.id, total: order.total });
}

async function remind(user, more) {
  await mail.add('reminder', { userId: user.id, ...more });
}

bus.on('order.placed', (msg) => {
  console.log(msg.orderId);
});

new Worker('mail', async (job) => {
  const { userId } = job.data;
  return userId;
});

module.exports = { place, remind };
`,
};

let work, dir;
// The attrs of the one edge of a relation to a target.
const edge = (rel, dst) => {
  const r = run(dir, 'sql', `select attrs from edges where rel = '${rel}' and dst = '${dst}'`);
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').slice(1);
  assert.equal(rows.length, 1, `${rel} ${dst}: ${r.stdout}`);
  return JSON.parse(rows[0]);
};
const content = a => Object.fromEntries(Object.entries(a).filter(([k]) => /^(sends|reads|takes|answers)/.test(k)));

before(() => {
  work = mkdtempSync(join(tmpdir(), 'contexus-contract-'));
  dir = join(work, 'orders');
  mkdirSync(join(dir, 'src'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const r = run(dir, 'index', '.');
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

after(() => rmSync(work, { recursive: true, force: true }));

test('a call says the fields it sends: fetch with JSON.stringify, axios.post, axios({ data })', () => {
  assert.deepEqual(content(edge('calls_http', 'http:route:POST /api/orders')), { sends: ['gift-note', 'qty', 'sku'], sends_named: 'wire', reads: ['id', 'total'] });
  assert.deepEqual(content(edge('calls_http', 'http:route:POST /api/payments')), { sends: ['amount', 'orderId'], sends_named: 'wire', reads: ['receipt', 'status'] });
  // A spread: the names written are kept, and more may be there.
  const refund = edge('calls_http', 'http:route:POST /api/refunds');
  assert.deepEqual(refund.sends, ['id']);
  assert.equal(refund.sends_open, true);
});

test('a body the reader cannot see into is open, and no body leaves nothing', () => {
  assert.deepEqual(content(edge('calls_http', 'http:route:PUT /api/orders/1')), { sends: [], sends_named: 'wire', sends_open: true });
  assert.deepEqual(content(edge('calls_http', 'http:route:GET /api/ping')), {});
  // A variable set once to a literal and named nowhere else is seen in full.
  const cancel = edge('calls_http', 'http:route:POST /api/cancellations');
  assert.deepEqual(cancel.sends, ['id', 'reason']);
  assert.equal(cancel.sends_open, undefined);
});

test('a body given through a helper of the repository is read with the caller\'s own arguments', () => {
  const rate = edge('calls_http', 'http:route:POST /api/ratings');
  assert.deepEqual(content(rate), { sends: ['id', 'stars'], sends_named: 'wire' });
  assert.equal(rate.through, 'send');
});

test('a call says what it reads of the answer: members, destructuring, then chains; open when handed on whole', () => {
  assert.deepEqual(edge('calls_http', 'http:route:GET /api/orders').reads, ['items']);
  assert.equal(edge('calls_http', 'http:route:GET /api/orders').reads_open, undefined);
  // Returned whole to the callers.
  assert.deepEqual(content(edge('calls_http', 'http:route:POST /api/refunds')).reads, []);
  assert.equal(edge('calls_http', 'http:route:POST /api/refunds').reads_open, true);
  // Read in part and given whole to another function.
  const cancel = edge('calls_http', 'http:route:POST /api/cancellations');
  assert.deepEqual(cancel.reads, ['at']);
  assert.equal(cancel.reads_open, true);
});

test('a route says the fields it takes and the keys it answers with', () => {
  assert.deepEqual(content(edge('serves_http', 'http:route:POST /api/orders')), { takes: ['gift-note', 'qty', 'sku'], answers: ['id', 'total'] });
  // The body given whole to a function; one answer written out, one not.
  assert.deepEqual(content(edge('serves_http', 'http:route:POST /api/payments')), { takes: [], takes_open: true, answers: ['error'], answers_open: true });
  // A member read and a spread of the body, in an answer with a spread.
  assert.deepEqual(content(edge('serves_http', 'http:route:POST /api/refunds')), { takes: ['id'], takes_open: true, answers: ['refunded'], answers_open: true });
  // Text for an answer, no body read: nothing to say.
  assert.deepEqual(content(edge('serves_http', 'http:route:GET /api/ping')), {});
});

test('messages and jobs: what is published and queued, what the listener and the worker take', () => {
  assert.deepEqual(content(edge('publishes', 'event:order.placed')), { sends: ['orderId', 'total'], sends_named: 'wire' });
  assert.deepEqual(content(edge('handles_event', 'event:order.placed')), { takes: ['orderId'] });
  assert.deepEqual(content(edge('enqueues', 'job:mail:reminder')), { sends: ['userId'], sends_named: 'wire', sends_open: true });
  assert.deepEqual(content(edge('runs_job', 'job:mail:reminder')), { takes: ['userId'] });
});

test('only names are kept, never the values beside them', () => {
  const r = run(dir, 'sql', "select attrs from edges where rel in ('calls_http', 'serves_http', 'publishes', 'enqueues')");
  assert.doesNotMatch(r.stdout, /asked|declined/);
});

test('the reader says what it records, and two reads give the same attrs', () => {
  assert.match(run(dir, 'sql', "select value from meta where key = 'parts'").stdout, /"records":\["sends","takes"\]/);
  const all = () => run(dir, 'sql', 'select id, attrs from edges order by id').stdout;
  const first = all();
  assert.equal(run(dir, 'index', '.').status, 0);
  assert.equal(all(), first);
});
