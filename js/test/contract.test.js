// The fields two ends of a connection were seen to send, take, answer and read, laid side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, sentences } from '../dist/contract.js';
import * as boundary from '../dist/boundary.js';

const base = { kind: 'http', key: 'POST /orders', text: 'POST /orders', member: 'm', file: 'a.ts', line: 1, via: '', host: null, partial: false, inferred: false };
const call = (x) => ({ ...base, dir: 'calls', ...x });
const serve = (x) => ({ ...base, dir: 'serves', ...x });

test('a difference is given as what each side has, and names of two languages are compared loosely and said so', () => {
  const c = compare(call({ sends: ['order_id', 'total', 'note'], sends_named: 'wire', reads: ['id', 'state'] }),
    serve({ reads_recorded: true, carries: ['PlaceOrder.OrderId', 'PlaceOrder.Total', 'PlaceOrder.Coupon'], wire: { OrderId: 'order_id' },
      does: [{ what: 'uses', name: 'PlaceOrder.OrderId' }, { what: 'uses', name: 'PlaceOrder.Coupon' }], answers: ['Id', 'Status'], answers_named: 'declared' }));
  assert.equal(c.compared, 'loose');
  assert.deepEqual(c.sent_not_taken, ['note']);
  assert.deepEqual(c.taken_not_sent, ['Coupon']);
  assert.deepEqual(c.read_not_answered, ['state']);
  assert.match(sentences(c).join('\n'), /without regard to capitals, _ and -/);
});

test('a side that was not seen whole takes nothing away: the difference is listed as not compared', () => {
  const c = compare(call({ sends: ['a'], sends_named: 'wire', sends_open: true }), serve({ takes: ['a', 'b'] }));
  assert.equal(c.compared, 'wire');
  assert.equal(c.taken_not_sent, undefined);
  assert.match(c.not_compared.join(' '), /b\) is not in the part of the body that was seen/);
});

test('two JavaScript sides are compared as on the wire; nothing recorded gives nothing', () => {
  const c = compare(call({ sends: ['title', 'Done'], sends_named: 'wire', reads: ['id'] }), serve({ takes: ['title', 'done'], answers: ['id'] }));
  assert.equal(c.compared, 'wire');
  assert.deepEqual(c.sent_not_taken, ['Done']);
  assert.deepEqual(c.taken_not_sent, ['done']);
  assert.equal(compare(call({}), serve({})), null);
  assert.deepEqual(sentences(null), []);
});

test('fields survive the boundary file, and a name that is not a word of code is dropped from a file read', () => {
  const doors = [call({ sends: ['b', 'a'], sends_named: 'wire', sends_open: true, reads: ['id'] }), serve({ takes: ['a'], answers: ['id'], wire: { A: 'a' } })];
  const back = boundary.parse(boundary.json(doors));
  const c = back.find(d => d.dir === 'calls'), s = back.find(d => d.dir === 'serves');
  assert.deepEqual([c.sends, c.sends_named, c.sends_open, c.reads], [['a', 'b'], 'wire', true, ['id']]);
  assert.deepEqual([s.takes, s.answers, s.wire], [['a'], ['id'], { A: 'a' }]);
  const odd = boundary.parse(JSON.stringify({ format: 1, serves: [], calls: [{ kind: 'http', key: 'GET /x', text: 'GET /x', member: 'm', sends: ['ok', '<b>no</b>', 'a\nb', 7], takes: ['not-for-a-call'] }] }));
  assert.deepEqual(odd[0].sends, ['ok']);
  assert.equal(odd[0].takes, undefined);
});
