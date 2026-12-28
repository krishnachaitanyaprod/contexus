// Where a message is consumed, asked from the repository that sends it: the handlers in linked repositories, each with
// where it is registered, from the links alone and with nothing else. A link made before registrations were read says
// that none is recorded, and `impact` answers whole, as before, with the registration beside the handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'contexus.js');
const env = { ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: 'none', GIT_TERMINAL_PROMPT: '0' };
const run = (cwd, ...args) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env });

test('asked who consumes a message, the handlers elsewhere are given from the links with their registration and nothing else', () => {
  const work = mkdtempSync(join(tmpdir(), 'ctx-consumers-'));
  try {
    mkdirSync(join(work, 'src'), { recursive: true });
    writeFileSync(join(work, 'package.json'), '{ "name": "orders" }\n');
    writeFileSync(join(work, 'src', 'app.js'), "const { EventEmitter } = require('node:events');\nconst bus = new EventEmitter();\nfunction pay(order) { bus.emit('order.paid', { id: order.id }); }\nmodule.exports = { pay };\n");
    assert.equal(run(work, 'index', '.').status, 0);
    const there = (service, more) => ({ dir: 'out', kind: 'message', exact: service !== 'webapp', here: { key: 'order.paid', text: 'order.paid', member: 'pay', file: 'src/app.js', line: 3 },
      there: { service, key: 'order.paid', text: 'order.paid', member: `${service}.Handling.OrderPaidHandler.Handle`, file: `src/${service}/OrderPaidHandler.cs`, line: 8, inferred: true,
        does: [{ what: 'uses', name: 'OrderPaid.Id', file: `src/${service}/OrderPaidHandler.cs`, line: 10 }, { what: 'writes', name: 'Stock', op: 'update', file: `src/${service}/OrderPaidHandler.cs`, line: 17 }],
        reads_recorded: true, carries: ['OrderPaid.Id', 'OrderPaid.Total'], handed_on: [{ to: 'Logger.Log', line: 9 }], ...more } });
    const write = links => writeFileSync(join(work, '.ctx', 'links.json'), JSON.stringify({ format: 1, made_from: null, services: ['catalog', 'webapp', 'legacy'].map(name => ({ name, source: `https://example.com/${name}`, at: 'commit abc1234' })), links, unmatched: [] }));
    write([
      there('catalog', { registrations_recorded: true, registered: [{ in: 'Extensions.AddServices', file: 'src/catalog/Extensions.cs', line: 33, how: 'AddSubscription' }] }),
      there('webapp', { registrations_recorded: true }),
      there('legacy', {}),
    ]);
    const ask = (...args) => { const r = run(work, 'retrieve', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; };
    const json = JSON.parse(ask('neighbours', 'entity=order.paid', 'relations=consumes', 'direction=in', 'format=json'));
    const found = json.items.filter(i => i.section === 'consumed in other repositories');
    assert.deepEqual(found.map(i => i.other_repository.service).sort(), ['catalog', 'legacy', 'webapp']);
    const of = s => found.find(i => i.other_repository.service === s).other_repository;
    assert.deepEqual(of('catalog').registered, [{ in: 'Extensions.AddServices', file: 'src/catalog/Extensions.cs', line: 33, how: 'AddSubscription' }]);
    assert.equal(of('catalog').file, 'src/catalog/OrderPaidHandler.cs');
    assert.equal(of('catalog').line, 8);
    assert.equal(of('catalog').exact, true);
    assert.equal(of('webapp').exact, false);
    assert.equal(of('catalog').context_at, 'commit abc1234');
    assert.equal(of('webapp').registrations_recorded, true);
    assert.equal(of('webapp').registered, undefined);
    assert.equal(of('legacy').registrations_recorded, false);
    // What the handlers read, write and hand on is not in this reply.
    for (const i of found) for (const k of ['does', 'carries', 'handed_on', 'fields']) assert.equal(i.other_repository[k], undefined, k);

    const text = ask('neighbours', 'entity=order.paid', 'relations=consumes', 'direction=in');
    // Each consumer on lines of its own: the handler, where it is registered, what its context is of.
    assert.match(text, /\n {2}catalog {2}OrderPaidHandler\.Handle\n {4}handler {8}src\/catalog\/OrderPaidHandler\.cs:8\n {4}registered at {2}src\/catalog\/Extensions\.cs:33 \(AddSubscription\)\n {4}context {8}commit abc1234/);
    assert.match(text, /\n {2}webapp {2}OrderPaidHandler\.Handle\n.*\n {4}registered at {2}none seen there\n/);
    assert.match(text, /\n {2}legacy {2}OrderPaidHandler\.Handle\n.*\n {4}registered at {2}not recorded\n/);
    // What a registration line is, why one is not recorded and how sure each match is are said once, the matches by what they share.
    assert.equal(text.split("the registration call in that repository's code").length, 2);
    assert.equal(text.split('from before registrations were read').length, 2);
    assert.match(text, /match of handler to this message \(catalog, legacy\): the same message; handler inferred\n/);
    assert.match(text, /match of handler to this message \(webapp\): possible, by the name of the message class; handler inferred\n/);
    assert.equal(text.split('handler inferred').length, 3);
    assert.doesNotMatch(text, /members read there|Stock|OrderPaid\.Total|Logger\.Log/);
    assert.match(text, /Sent from here at src\/app\.js:3\..*`impact entity=order\.paid`/);
    // Asked for everything one step away, they are there too, beside the fact of the sending itself.
    const all = ask('neighbours', 'entity=order.paid');
    assert.match(all, /consumed in other repositories \(3\)/);
    assert.match(all, /in: publishes \(1\)/);
    assert.doesNotMatch(all, /Sent from here at/);
    // Another relation, or the other direction, is not about them.
    assert.doesNotMatch(ask('neighbours', 'entity=order.paid', 'relations=publishes'), /consumed in other repositories/);
    assert.doesNotMatch(ask('neighbours', 'entity=order.paid', 'relations=consumes', 'direction=out'), /consumed in other repositories/);

    // impact is whole, as it was, with the registration beside the handler where one is recorded.
    const impact = ask('impact', 'entity=order.paid');
    assert.match(impact, /received by catalog: catalog\.Handling\.OrderPaidHandler\.Handle src\/catalog\/OrderPaidHandler\.cs:8; registered src\/catalog\/Extensions\.cs:33 \(AddSubscription\) \(same address/);
    assert.match(impact, /received by webapp: .*OrderPaidHandler\.cs:8; registration: none seen there \(possible match/);
    assert.match(impact, /received by legacy: legacy\.Handling\.OrderPaidHandler\.Handle src\/legacy\/OrderPaidHandler\.cs:8 \(same address/);
    assert.match(impact, /members read there: OrderPaid\.Id:10/);
    assert.match(impact, /writes Stock \(update\):17/);

    // A link whose registration is not of the right shape: nothing is said to be registered.
    write([there('catalog', { registrations_recorded: 'yes', registered: [{ file: 7, line: 'x' }, 'src/x.cs:3'] })]);
    const odd = JSON.parse(ask('neighbours', 'entity=order.paid', 'relations=consumes', 'direction=in', 'format=json')).items[0].other_repository;
    assert.deepEqual(odd.registered, []);
    assert.equal(odd.registrations_recorded, false);
    const oddText = ask('neighbours', 'entity=order.paid', 'relations=consumes', 'direction=in');
    assert.match(oddText, /registered at {2}not recorded\n/);
    assert.match(oddText, /match of handler to this message: the same message; handler inferred/);
    // A registration the other reader worked out says so, on its line and once under the list.
    write([there('catalog', { registrations_recorded: true, registered: [{ in: 'X.Y', file: 'src/catalog/Extensions.cs', line: 33, how: 'AddSubscription', inferred: true, when: 'options.Enabled' }] }), there('webapp', { exact: true, registrations_recorded: true, registered: [{ in: 'X.Y', file: 'src/webapp/Extensions.cs', line: 12 }] })]);
    const worked = ask('neighbours', 'entity=order.paid', 'relations=consumes', 'direction=in');
    assert.match(worked, /registered at {2}src\/catalog\/Extensions\.cs:33 \(AddSubscription, inferred, when options\.Enabled\)\n/);
    assert.match(worked, /registered at {2}src\/webapp\/Extensions\.cs:12\n/);
    assert.match(worked, /registered at: the registration call in that repository's code; \(inferred\) where/);
  } finally { rmSync(work, { recursive: true, force: true }); }
});
