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
    serve({ reads_recorded: true, top: ['PlaceOrder'], carries: ['PlaceOrder.OrderId', 'PlaceOrder.Total', 'PlaceOrder.Coupon'], wire: { OrderId: 'order_id' },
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

// A handler uses more classes than the one the body is read into: the services it is handed, a command it makes from
// the request, the classes of the body's members. Only the body's own members are compared with what a caller sends.
const order = {
  reads_recorded: true, top: ['CreateOrderRequest'],
  carries: ['OrderServices.Logger', 'OrderServices.Mediator', 'CreateOrderCommand.OrderItems', 'BasketItem.ProductId', 'BasketItem.Quantity',
    'CreateOrderRequest.City', 'CreateOrderRequest.Items', 'CreateOrderRequest.UserId', 'OrderItemDTO.Discount'],
  does: [{ what: 'uses', name: 'OrderServices.Logger' }, { what: 'uses', name: 'CreateOrderRequest.UserId' }, { what: 'uses', name: 'CreateOrderRequest.City' },
    { what: 'uses', name: 'OrderServices.Mediator' }, { what: 'uses', name: 'CreateOrderCommand.OrderItems' }, { what: 'uses', name: 'OrderItemDTO.Discount' }, { what: 'uses', name: 'BasketItem.ProductId' }],
};

test('services handed to a handler, what it makes from the request and members one level down are not fields of the body', () => {
  const c = compare(call({ sends: ['City', 'Items', 'UserId'], sends_named: 'declared' }), serve(order));
  assert.equal(c.taken_not_sent, undefined);
  assert.equal(c.sent_not_taken, undefined);
  assert.deepEqual(c.agree, { body: 3 });
  assert.deepEqual(sentences(c).slice(0, 1), ['the fields seen on both sides agree (3 in the body)']);
});

test('a field of the body that the handler reads and the caller does not send is still said, and so is one sent that the body does not have', () => {
  const c = compare(call({ sends: ['City', 'Items', 'Coupon'], sends_named: 'declared' }), serve(order));
  assert.deepEqual(c.taken_not_sent, ['UserId']);
  assert.deepEqual(c.sent_not_taken, ['Coupon']);
});

test('a route whose door does not say which class the body is read into is not compared', () => {
  const { top, ...old } = order;
  const c = compare(call({ sends: ['City', 'Items', 'UserId'], sends_named: 'declared' }), serve(old));
  assert.equal(c.taken_not_sent, undefined);
  assert.equal(c.sent_not_taken, undefined);
  assert.deepEqual(c.not_compared, ['what the receiving side takes from the body was not seen']);
  // The class named is not among what was carried: nothing to compare with, and nothing said to differ.
  const none = compare(call({ sends: ['City'], sends_named: 'declared' }), serve({ ...order, top: ['Other'] }));
  assert.equal(none.sent_not_taken, undefined);
  assert.deepEqual(none.not_compared, ['what the receiving side takes from the body was not seen']);
});

test('a message is its own class, also in a door written before the class was named: members one level down are left out', () => {
  const door = { kind: 'message', key: 'Shop.Events.OrderPaid', reads_recorded: true, carries: ['OrderPaid.OrderId', 'OrderPaid.Buyer', 'Buyer.Email'],
    does: [{ what: 'uses', name: 'OrderPaid.OrderId' }, { what: 'uses', name: 'Buyer.Email' }] };
  const c = compare({ ...call({ sends: ['OrderId', 'Buyer'], sends_named: 'declared' }), kind: 'message', key: 'Other.Events.OrderPaid' }, { ...serve({}), ...door });
  assert.equal(c.taken_not_sent, undefined);
  assert.deepEqual(c.agree, { body: 2 });
  const missing = compare({ ...call({ sends: ['Buyer'], sends_named: 'declared' }), kind: 'message', key: 'Other.Events.OrderPaid' }, { ...serve({}), ...door });
  assert.deepEqual(missing.taken_not_sent, ['OrderId']);
});
