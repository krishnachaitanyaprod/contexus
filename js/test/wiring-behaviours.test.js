// The wiring page lists, under its own heading, the asked-for types with more than one class registered, and says that
// which one is used depends on the order. Of MediatR's pipeline behaviours every one registered runs, so they are not
// in that list; their place in the order is said beside each in the table. Two ordinary registrations for one type
// still are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Facts } from '../dist/facts.js';
import { DotnetPages } from '../dist/pages-dotnet.js';

function wiring(make) {
  const facts = new Facts();
  const type = (name, kind = 'class') => facts.entity(`dotnet:${kind}:Shop/${name}`, kind, name, 'Shop/Types.cs', 1, 2).id;
  make(facts, type);
  const out = new Map(), into = new Map(), saved = new Map();
  for (const e of facts.edges.values()) { (out.get(e.src) ?? out.set(e.src, []).get(e.src)).push(e); (into.get(e.dst) ?? into.set(e.dst, []).get(e.dst)).push(e); }
  const sink = { out, into, projectPages: new Map(), slug: (_s, n) => n, save: (rel, text) => saved.set(rel, text) };
  const pages = new DotnetPages(facts, sink, new Map(), false);
  pages.write();
  return saved.get('wiring.md') ?? pages.extra.map(x => x[0]).join(',');
}

test('pipeline behaviours are in the table with their order and not among the types of which one class is used', () => {
  const page = wiring((facts, type) => {
    const asked = type('MediatR.IPipelineBehavior<TRequest, TResponse>', 'interface');
    for (const [k, name] of ['Logging', 'Validating'].entries()) {
      const e = facts.edge(type(`Shop.${name}<TRequest, TResponse>`), 'registered_as', asked, 'Shop/Setup.cs', 10 + k);
      Object.assign(e.attrs, { lifetime: 'transient', in: 'Setup.Add', behaviour: 'MediatR', order: k + 1, how: `MediatR pipeline behaviour, ${k + 1} of 2 in the order they are registered, the first outermost` });
    }
    const cache = type('Shop.ICache', 'interface');
    for (const [k, name] of ['RedisCache', 'MemoryCache'].entries())
      Object.assign(facts.edge(type(`Shop.${name}`), 'registered_as', cache, 'Shop/Setup.cs', 20 + k).attrs, { lifetime: 'singleton', in: 'Setup.Add' });
  });
  assert.match(page, /Logging<TRequest, TResponse>` \(MediatR pipeline behaviour, 1 of 2 in the order they are registered, the first outermost\) \| transient/);
  assert.match(page, /Validating<TRequest, TResponse>` \(MediatR pipeline behaviour, 2 of 2/);
  const several = page.slice(page.indexOf('## Asked-for types with more than one class registered'));
  assert.match(several, /ICache`: .*RedisCache.*MemoryCache|ICache`: .*MemoryCache.*RedisCache/);
  assert.doesNotMatch(several, /IPipelineBehavior/);
});
