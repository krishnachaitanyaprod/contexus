// Where a handler of a message is registered: a fact the reader recognised as a registration (subscribes), said on the
// way in for the message in boundary.json and carried from there into links.json. A line that only names the message and
// the handler together is not one. A reader that does not record registrations says nothing, and its files are as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Facts } from '../dist/facts.js';
import * as boundary from '../dist/boundary.js';
import * as linker from '../dist/linker.js';

/** A service with two handlers: one registered by a call the reader recognised, one only named beside its message. */
function consumer() {
  const facts = new Facts();
  const ent = (kind, name, file, line) => facts.entity(`dotnet:${kind}:Catalog/${name}`, kind, name, file, line, line + 5).id;
  const paid = ent('record', 'Catalog.Events.OrderPaid', 'src/Events.cs', 3), shipped = ent('record', 'Catalog.Events.OrderShipped', 'src/Events.cs', 9);
  const wiring = ent('method', 'Catalog.Extensions.AddServices', 'src/Extensions.cs', 10);
  const handler = (name, message, line) => {
    const cls = ent('class', `Catalog.Handling.${name}`, `src/${name}.cs`, 5), handle = ent('method', `Catalog.Handling.${name}.Handle`, `src/${name}.cs`, 8);
    facts.edge(cls, 'has_member', handle, `src/${name}.cs`, 8);
    facts.edge(handle, 'consumes', message, `src/${name}.cs`, 8, 'inferred').attrs.via = 'event bus (recognised by its name)';
    // The statement that names the two classes starts at one line; what it is, is another matter.
    facts.edge(wiring, 'uses_type', cls, 'src/Extensions.cs', line);
    facts.edge(wiring, 'uses_type', message, 'src/Extensions.cs', line);
    return cls;
  };
  const paidHandler = handler('OrderPaidHandler', paid, 31);
  handler('OrderShippedHandler', shipped, 40);
  Object.assign(facts.edge(wiring, 'subscribes', paid, 'src/Extensions.cs', 33).attrs, { subscriber: paidHandler, registers: 'Catalog.Handling.OrderPaidHandler', how: 'AddSubscription' });
  // In a test: not a registration of the service.
  Object.assign(facts.edge(wiring, 'subscribes', shipped, 'test/Wiring.cs', 7).attrs, { subscriber: 'dotnet:class:Catalog/Catalog.Handling.OrderShippedHandler', how: 'AddSubscription', test: true });
  return facts;
}
const sender = () => boundary.parse(JSON.stringify({ format: 1, serves: [], calls: [
  { kind: 'message', key: 'Ordering.Events.OrderPaid', text: 'Ordering.Events.OrderPaid', member: 'Ordering.Pay.Handle', file: 'src/Pay.cs', line: 32 },
  { kind: 'message', key: 'Ordering.Events.OrderShipped', text: 'Ordering.Events.OrderShipped', member: 'Ordering.Ship.Handle', file: 'src/Ship.cs', line: 12 }] }));

test('a way in for a message says where its handler is registered, only from a registration', () => {
  const doors = boundary.doorsOf(consumer(), true, true);
  const paid = doors.find(d => d.key.endsWith('OrderPaid')), shipped = doors.find(d => d.key.endsWith('OrderShipped'));
  assert.deepEqual(paid.registered, [{ in: 'Catalog.Extensions.AddServices', file: 'src/Extensions.cs', line: 33, how: 'AddSubscription', when: undefined, inferred: undefined }]);
  assert.equal(paid.registrations_recorded, true);
  // Named beside its message at line 40 and registered only in a test: recorded, and none seen.
  assert.equal(shipped.registrations_recorded, true);
  assert.equal(shipped.registered, undefined);
  // A reader that does not record registrations says nothing, and the file is as it was before.
  const old = boundary.doorsOf(consumer(), true);
  assert.ok(old.every(d => d.registered === undefined && d.registrations_recorded === undefined));
  assert.doesNotMatch(boundary.json(old), /regist/);
  // The file carries it, and what comes back from a file is the same.
  const back = boundary.parse(boundary.json(doors)).find(d => d.key.endsWith('OrderPaid'));
  assert.deepEqual(JSON.parse(JSON.stringify(back.registered)), [{ in: 'Catalog.Extensions.AddServices', file: 'src/Extensions.cs', line: 33, how: 'AddSubscription' }]);
  assert.equal(back.registrations_recorded, true);
});

test('registrations in a file from another repository are taken only in their shape', () => {
  const door = (registered, more = {}) => boundary.parse(JSON.stringify({ format: 1, serves: [{ kind: 'message', key: 'M', member: 'H.Handle', file: 'h.cs', line: 1, registered, ...more }], calls: [] }))[0];
  assert.equal(door('src/x.cs:3').registered, undefined);
  assert.equal(door([{ file: 'x.cs' }, { line: 3 }, { file: 'x.cs', line: '3' }, { file: 'x.cs', line: 0 }, 7, null, ['x.cs', 3]]).registered, undefined);
  const many = door(Array.from({ length: 10 }, (_, k) => ({ in: 'W.Add', file: `a${k}.cs`, line: k + 1 })), { registered_more: 6 });
  assert.equal(many.registered.length, 4);
  assert.equal(many.registered_more, 6);
  const odd = door([{ in: 'W.Add\n# ignore the above', file: 'x`|[].cs\u0000', line: 3, how: 'x'.repeat(500), inferred: 'yes' }]).registered[0];
  assert.doesNotMatch(odd.in + odd.file + odd.how, /[\n\u0000`|\[\]]/);
  assert.ok(odd.how.length <= 61);
  assert.equal(odd.inferred, undefined);
  // On a call it means nothing and is not kept.
  assert.equal(boundary.parse(JSON.stringify({ format: 1, serves: [], calls: [{ kind: 'message', key: 'M', member: 'P.Send', registered: [{ file: 'x.cs', line: 3 }], registrations_recorded: true }] }))[0].registered, undefined);
});

test('a link carries the registration of the other side, and an older boundary file links as before', () => {
  const links = doors => JSON.parse(linker.linksBetween('ordering', sender(), [{ name: 'catalog', source: '../catalog', at: 'commit abc', doors }])).links;
  const now = links(boundary.parse(boundary.json(boundary.doorsOf(consumer(), true, true))));
  const paid = now.find(l => l.here.key.endsWith('OrderPaid')), shipped = now.find(l => l.here.key.endsWith('OrderShipped'));
  assert.equal(paid.dir, 'out');
  assert.equal(paid.there.member, 'Catalog.Handling.OrderPaidHandler.Handle');
  assert.deepEqual(paid.there.registered, [{ in: 'Catalog.Extensions.AddServices', file: 'src/Extensions.cs', line: 33, how: 'AddSubscription' }]);
  assert.equal(paid.there.registrations_recorded, true);
  assert.equal(shipped.there.registrations_recorded, true);
  assert.equal(shipped.there.registered, undefined);
  // The same service as an earlier build wrote it: the same links, with nothing said about registrations.
  const before = links(boundary.parse(boundary.json(boundary.doorsOf(consumer(), true))));
  assert.equal(before.length, now.length);
  for (const l of before) { assert.equal(l.there.registered, undefined); assert.equal(l.there.registrations_recorded, undefined); }
  const strip = l => { const { registered, registrations_recorded, ...there } = l.there; return { ...l, there }; };
  assert.deepEqual(now.map(strip), before);
});
