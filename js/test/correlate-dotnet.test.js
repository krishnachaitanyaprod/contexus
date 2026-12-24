// Ties between documents and C# code, on a project read by the .NET reader itself (as text, nothing built or run):
// the reader names a class Shop.Orders.OrderService and a method Shop.Orders.OrderService.Place, and a document writes
// OrderService or OrderService.Place. Skipped where the .NET reader is not built. Every value is made up.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'contexus.js');
const reader = ['Release', 'Debug'].flatMap(c => ['net8.0', 'net10.0'].map(f => join(here, '..', '..', 'src', 'Ctx', 'bin', c, f, 'Ctx.dll'))).find(existsSync);
const skip = !reader || spawnSync('dotnet', ['--version'], { encoding: 'utf8' }).status !== 0 ? 'the .NET reader is not built here (dotnet build src/Ctx)' : false;
let dir, homeDir, k, text, kh;
const Site = 'https://acme.atlassian.net', Tenant = 'acme.atlassian.net';
const env = () => ({ ...process.env, CONTEXUS_NO_BACKGROUND: '1', CONTEXUS_DOTNET: reader, CONTEXUS_HOME: homeDir, CONTEXUS_ATLASSIAN_MCP: 'http://127.0.0.1:9/v2/mcp' });
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env: env() });
const ask = (tool, ...args) => { const r = run('retrieve', tool, 'format=json', ...args); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout); };
const write = (p, s) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), s); };
const git = (...a) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };

before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'ctx-correlate-cs-'));
  homeDir = mkdtempSync(join(tmpdir(), 'ctx-correlate-cs-home-'));
  write('src/Shop.Api/Shop.Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>\n</Project>\n');
  write('src/Shop.Api/OrderService.cs', ['namespace Shop.Orders;', '', 'public interface IOrderService { void Place(int id); }', '', 'public class OrderService : IOrderService', '{',
    '    // KAN-2: stock is checked before placing', '    public void Place(int id) { }', '    public void Place(string code) { }', '    public decimal CartTotal(decimal[] items) => items.Sum();', '}', ''].join('\n'));
  write('src/Shop.Api/OrdersController.cs', ['using Microsoft.AspNetCore.Mvc;', 'using Shop.Orders;', '', 'namespace Shop.Api;', '', '[ApiController]', '[Route("api/orders")]', 'public class OrdersController : ControllerBase', '{',
    '    private readonly IOrderService _orders;', '    public OrdersController(IOrderService orders) { _orders = orders; }', '', '    [HttpGet("{id}")]', '    public IActionResult Get(int id) => Ok(id);', '',
    '    [HttpPost]', '    public IActionResult Create() { _orders.Place(1); return Ok(); }', '}', ''].join('\n'));
  write('src/Shop.Api/Program.cs', 'using Shop.Orders;\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllers();\nbuilder.Services.AddScoped<IOrderService, OrderService>();\nvar app = builder.Build();\napp.MapControllers();\napp.Run();\n');
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'KAN-1: cart total');
  const read = run('index', '.');
  assert.equal(read.status, 0, read.stderr + read.stdout);
  process.env.CONTEXUS_HOME = homeDir;
  k = await import('../dist/knowledge/db.js');
  text = await import('../dist/knowledge/text.js');
  const home = await import('../dist/knowledge/home.js');
  mkdirSync(home.tenantDir(Tenant), { recursive: true });
  writeFileSync(join(home.tenantDir(Tenant), 'identity'), 'acct-1\n');
  kh = k.open(home.storePath(Tenant, 'acct-1'), Tenant, 'acct-1');
  const issue = (n, key, summary, md) => k.putVersion(kh, { id: `jira:${n}`, source: 'jira', scope: 'jira:project:KAN', key, title: summary, url: `${Site}/browse/${key}` }, { number: 1, source_time: '2026-03-01T09:00:00Z', how: 'observed' },
    text.sections(md, 'description', 'Description', 'description-').flatMap(text.split), [{ id: `jira:${n}`, kind: 'jira:issue', name: summary, attrs: { key, project: 'KAN' } }], []);
  issue(1, 'KAN-1', 'Cart total', 'The total comes from `OrderService.CartTotal`, in src/Shop.Api/OrderService.cs. It is shown by OrdersController at GET /api/orders/{id}. The Order and the Service are plain words.');
  issue(2, 'KAN-2', 'Place an order', 'OrderService.Place() must check stock. Callers use IOrderService. Served at POST /api/orders, not at DELETE /api/orders/{id}. Shop.Orders.OrderService is the class.');
  k.noteSync(kh, 'jira', 'jira:project:KAN', new Date().toISOString(), 'complete');
  writeFileSync(join(dir, '.ctx', 'sources.json'), JSON.stringify({ atlassian: { site: Site, jira: { projects: ['KAN'] } } }));
});
after(() => { kh?.close(); for (const d of [dir, homeDir]) if (d) rmSync(d, { recursive: true, force: true }); });

test('C#: a name, a route and a path written in a document are tied to what the .NET reader read; overloads are possible ties', { skip }, () => {
  const total = ask('impact', 'entity=Shop.Orders.OrderService.CartTotal');
  const ties = (r) => r.items.filter(i => i.source && i.rule).map(i => [i.rule, i.source.key, i.possible === true, i.dst]);
  assert.ok(ties(total).some(t => t[0] === 'doc.exact-symbol' && t[1] === 'KAN-1' && t[2] === false && /CartTotal$/.test(t[3])), JSON.stringify(ties(total)));
  // The class, written short and in full; its constructor is not a second thing of that name.
  const cls = ties(ask('impact', 'entity=Shop.Orders.OrderService'));
  assert.ok(cls.some(t => t[0] === 'doc.exact-symbol' && t[1] === 'KAN-2' && t[2] === false), JSON.stringify(cls));
  const ctl = ties(ask('impact', 'entity=Shop.Api.OrdersController'));
  assert.ok(ctl.some(t => t[0] === 'doc.exact-symbol' && t[1] === 'KAN-1' && t[2] === false), 'OrdersController is the class, not also its constructor: ' + JSON.stringify(ctl));
  // Place has two overloads: each is a possible tie. The interface's Place is another thing and is not tied by "OrderService.Place".
  const place = ask('context', 'symbols=Shop.Orders.OrderService.Place');
  const p = ties(place).filter(t => t[0] === 'doc.exact-symbol' && /OrderService\.Place$/.test(t[3]));
  assert.ok(p.length >= 1 && p.every(t => t[1] === 'KAN-2' && t[2] === true), JSON.stringify(ties(place)));
  assert.match(run('retrieve', 'context', 'symbols=Shop.Orders.OrderService.Place').stdout, /possible, inferred by doc\.exact-symbol: the text names OrderService\.Place, which 2 things in the code have/);
  const face = ties(ask('impact', 'entity=Shop.Orders.IOrderService'));
  assert.ok(face.some(t => t[0] === 'doc.exact-symbol' && t[1] === 'KAN-2' && t[2] === false), JSON.stringify(face));
  // Routes as ASP.NET attributes give them.
  const get = ties(ask('impact', 'entity=GET /api/orders/{id}'));
  assert.ok(get.some(t => t[0] === 'doc.exact-route' && t[1] === 'KAN-1'), JSON.stringify(get));
  const post = ties(ask('impact', 'entity=POST /api/orders'));
  assert.ok(post.some(t => t[0] === 'doc.exact-route' && t[1] === 'KAN-2'), JSON.stringify(post));
  // The file, the commit that names an issue and the line that names one: held by the first thing in the file, found from any thing in it.
  const file = ties(ask('impact', 'entity=Shop.Orders.OrderService.CartTotal'));
  for (const rule of ['doc.exact-path', 'git.issue-key']) assert.ok(file.some(t => t[0] === rule && t[1] === 'KAN-1'), `${rule}: ${JSON.stringify(file)}`);
  assert.ok(file.some(t => t[0] === 'code.issue-key' && t[1] === 'KAN-2'), JSON.stringify(file));
  // A route no code serves is listed as unresolved for the section that names it; plain words tie to nothing.
  const sec = ask('resolve', 'entity=KAN-2: Description').items.find(i => i.source);
  const out = ask('neighbours', `entity=${sec.dst_ref ?? sec.id}`);
  assert.ok(out.items.some(i => i.section === 'unresolved' && /names DELETE \/api\/orders\/\{\}, which the code read here does not have/.test(i.dst)), JSON.stringify(out.items.map(i => [i.section, i.dst])));
  const all = JSON.stringify([total, place].flatMap(r => r.items.filter(i => i.rule === 'doc.exact-symbol').map(i => i.how)));
  assert.ok(!/names (Order|Service)[,"]/.test(all));
  // The memory of the issue: intent the issue, knowledge the C# code.
  const mem = JSON.parse(run('retrieve', 'memory', 'about=KAN-1', 'format=json').stdout);
  assert.ok(mem.items.some(i => i.memory[0] === 'intent' && i.source?.key === 'KAN-1'));
  assert.ok(mem.items.some(i => i.memory[0] === 'knowledge' && !i.source && /CartTotal/.test(i.dst)), JSON.stringify(mem.items.map(i => [i.memory, i.section, i.dst])));
});
