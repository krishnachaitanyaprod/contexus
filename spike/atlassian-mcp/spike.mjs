#!/usr/bin/env node
// Feasibility spike for preview.4, option A: Atlassian's Remote MCP server as an
// OAuth 2.1 public client (dynamic registration, PKCE, loopback redirect, no secret).
//
// Not product code. Nothing here is imported by the core, the CLI or the MCP server.
// Every reply is written to the output folder, which must be outside every repository.
// Tokens are written with mode 0600 and never printed.
//
//   node spike.mjs --out <dir> register
//   node spike.mjs --out <dir> login
//   node spike.mjs --out <dir> refresh
//   node spike.mjs --out <dir> token
//   node spike.mjs --out <dir> tools
//   node spike.mjs --out <dir> call <tool> '<json arguments>'
//   node spike.mjs --out <dir> forget

import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, appendFileSync, rmSync, realpathSync, chmodSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const Resource = 'https://mcp.atlassian.com/v2/mcp';
const Port = 33418;
const Redirect = `http://localhost:${Port}/callback`;
// Read and search only. No write, delete, manage, rovo search or teamwork graph scope.
const Scopes = [
  'read:jira:agent-interface', 'search:jira:agent-interface',
  'read:confluence:agent-interface', 'search:confluence:agent-interface',
  'offline_access',
];

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
if (outAt < 0 || !args[outAt + 1]) fail('give --out <dir>, a folder outside every repository');
const out = resolve(args[outAt + 1]);
args.splice(outAt, 2);
const [command, ...rest] = args;

mkdirSync(join(out, 'raw'), { recursive: true });
outsideRepositories(out);

function fail(message) { console.error(`spike: ${message}`); process.exit(2); }

function outsideRepositories(dir) {
  const real = realpathSync(dir);
  try {
    execFileSync('git', ['-C', real, 'rev-parse', '--show-toplevel'], { stdio: 'pipe' });
    fail(`${real} is inside a git repository; replies would be business content in a repository`);
  } catch (e) { if (e.status === undefined) throw e; }
}

const file = (name) => join(out, name);
const readJson = (name) => existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : null;
function writeSecret(name, value) {
  writeFileSync(file(name), JSON.stringify(value, null, 2), { mode: 0o600 });
  chmodSync(file(name), 0o600);
}
function log(entry) {
  appendFileSync(file('log.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Response headers worth keeping: rate limits, retry, request ids. Never cookies or auth.
function keptHeaders(res) {
  const kept = {};
  for (const [k, v] of res.headers) {
    if (/^(x-ratelimit|ratelimit|retry-after|x-request-id|atl-traceid|mcp-session-id|content-type|x-.*credit)/i.test(k)) kept[k] = v;
  }
  return kept;
}

async function discover() {
  const known = readJson('server.json');
  if (known) return known;
  const pr = await (await fetch('https://mcp.atlassian.com/.well-known/oauth-protected-resource/v2/mcp')).json();
  const issuer = pr.authorization_servers[0];
  const u = new URL(issuer);
  const as = await (await fetch(`${u.origin}/.well-known/oauth-authorization-server${u.pathname}`)).json();
  const server = { resource: pr.resource, issuer, as };
  writeFileSync(file('server.json'), JSON.stringify(server, null, 2));
  return server;
}

async function register() {
  const server = await discover();
  const body = {
    client_name: 'Contexus feasibility spike',
    redirect_uris: [Redirect],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: Scopes.join(' '),
  };
  const res = await fetch(server.as.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body),
  });
  const text = await res.text();
  log({ step: 'register', status: res.status, headers: keptHeaders(res) });
  if (!res.ok) fail(`registration refused: ${res.status} ${text.slice(0, 500)}`);
  const client = JSON.parse(text);
  if (client.client_secret) console.log('note: the server issued a client secret although none was asked for; it is kept but not needed');
  writeSecret('client.json', client);
  const shown = { ...client }; delete shown.client_secret; delete shown.registration_access_token;
  console.log(JSON.stringify(shown, null, 2));
}

async function login() {
  const server = await discover();
  const client = readJson('client.json') ?? fail('run register first');
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(24));
  const url = new URL(server.as.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: 'code', client_id: client.client_id, redirect_uri: Redirect,
    scope: Scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256',
    resource: server.resource, prompt: 'consent',
  }).toString();

  const code = await new Promise((done, failed) => {
    const timer = setTimeout(() => { srv.close(); failed(new Error('no sign-in within 10 minutes')); }, 600_000);
    const srv = createServer((req, res) => {
      const u = new URL(req.url, `http://localhost:${Port}`);
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        .end(ok ? 'Signed in. You can close this tab.' : `Sign-in did not complete: ${u.searchParams.get('error') ?? 'state mismatch'}`);
      clearTimeout(timer); srv.close();
      if (!ok) failed(new Error(`callback: ${u.searchParams.get('error')} ${u.searchParams.get('error_description') ?? ''}`));
      else done(u.searchParams.get('code'));
    });
    srv.listen(Port, '127.0.0.1', () => {
      console.log(`Open this address to sign in (also opened in your browser):\n${url}\n`);
      spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url.toString()], { stdio: 'ignore', detached: true }).unref();
    });
  });

  const res = await fetch(server.as.token_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: Redirect, client_id: client.client_id, code_verifier: verifier, resource: server.resource }),
  });
  await keepTokens(res, 'login');
}

async function keepTokens(res, step) {
  const text = await res.text();
  if (!res.ok) { log({ step, status: res.status, body: text.slice(0, 500) }); fail(`${step} refused: ${res.status} ${text.slice(0, 500)}`); }
  const t = JSON.parse(text);
  const before = readJson('tokens.json');
  // The replaced refresh token is kept only to test whether the server still accepts it.
  const kept = { ...t, obtained_at: new Date().toISOString(), previous_refresh_token: before?.refresh_token ?? null };
  writeSecret('tokens.json', kept);
  const facts = {
    step, status: res.status, token_type: t.token_type, expires_in: t.expires_in, scope: t.scope,
    refresh_token_issued: Boolean(t.refresh_token),
    refresh_token_rotated: before?.refresh_token && t.refresh_token ? before.refresh_token !== t.refresh_token : null,
    access_token_is_jwt: typeof t.access_token === 'string' && t.access_token.split('.').length === 3,
    other_fields: Object.keys(t).filter((k) => !['access_token', 'refresh_token', 'token_type', 'expires_in', 'scope'].includes(k)),
  };
  log(facts);
  console.log(JSON.stringify(facts, null, 2));
}

async function refresh(old) {
  const server = await discover();
  const client = readJson('client.json') ?? fail('run register first');
  const tokens = readJson('tokens.json') ?? fail('run login first');
  const using = old ? (tokens.previous_refresh_token ?? fail('no replaced refresh token is kept')) : null;
  const res = await fetch(server.as.token_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: using ?? tokens.refresh_token, client_id: client.client_id }),
  });
  await keepTokens(res, using ? 'refresh-with-old' : 'refresh');
}

// The access token's claims, if it is a JWT. Never the token itself.
function token() {
  const t = readJson('tokens.json') ?? fail('run login first');
  const parts = t.access_token.split('.');
  if (parts.length !== 3) { console.log('the access token is opaque, not a JWT'); return; }
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  const shown = {};
  for (const k of ['iss', 'aud', 'exp', 'iat', 'scope', 'scp', 'client_id', 'https://atlassian.com/systemAccountId']) if (k in claims) shown[k] = claims[k];
  if (shown.exp) shown.expires = new Date(shown.exp * 1000).toISOString();
  shown.claim_names = Object.keys(claims);
  console.log(JSON.stringify(shown, null, 2));
}

// --- MCP over streamable HTTP -------------------------------------------------

let session = null;
let nextId = 1;

async function rpc(method, params, { notify = false } = {}) {
  const tokens = readJson('tokens.json') ?? fail('run login first');
  const headers = {
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
    authorization: `Bearer ${tokens.access_token}`, 'mcp-protocol-version': '2025-06-18',
  };
  if (session) headers['mcp-session-id'] = session;
  const body = notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: nextId++, method, params };
  const started = Date.now();
  const res = await fetch(Resource, { method: 'POST', headers, body: JSON.stringify(body) });
  const sid = res.headers.get('mcp-session-id');
  if (sid) session = sid;
  const text = await res.text();
  const entry = { step: 'rpc', method, tool: params?.name, status: res.status, ms: Date.now() - started, bytes: text.length, headers: keptHeaders(res) };
  delete entry.headers['mcp-session-id'];
  log(entry);
  if (notify) return null;
  if (!res.ok) return { httpStatus: res.status, httpBody: text.slice(0, 2000) };
  let message = null;
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    for (const block of text.split(/\n\n/)) {
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (!data) continue;
      const m = JSON.parse(data);
      if (m.id === body.id) message = m;
    }
  } else message = JSON.parse(text);
  return message;
}

async function connect() {
  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'contexus-spike', version: '0.0.0' },
  });
  if (!init?.result) fail(`initialize failed: ${JSON.stringify(init).slice(0, 1000)}`);
  writeFileSync(file('initialize.json'), JSON.stringify(init.result, null, 2));
  await rpc('notifications/initialized', {}, { notify: true });
  return init.result;
}

async function tools() {
  const info = await connect();
  console.log(`server: ${info.serverInfo?.name} ${info.serverInfo?.version} protocol ${info.protocolVersion}`);
  const all = [];
  let cursor;
  do {
    const r = await rpc('tools/list', cursor ? { cursor } : {});
    if (!r?.result) fail(`tools/list failed: ${JSON.stringify(r).slice(0, 1000)}`);
    all.push(...r.result.tools);
    cursor = r.result.nextCursor;
  } while (cursor);
  writeFileSync(file('tools.json'), JSON.stringify(all, null, 2));
  for (const t of all) {
    const ann = t.annotations ? ` ${JSON.stringify(t.annotations)}` : '';
    console.log(`${t.name}${ann}`);
  }
  console.log(`${all.length} tools; schemas in ${file('tools.json')}`);
}

// Read tools only, and none Atlassian marks Enriched (Rovo credits). Checked again for the tool executeRead names.
const Enriched = /^(getTeamworkGraphContext|getPeopleInfo|getWorkPortfolio|getWorkActivity|getPullRequests|getCollaborators|search|searchCode|createConfluenceInfographicForPage|editConfluenceInfographicForPage|createConfluenceMauiApp|editConfluenceMauiApp)$/;
function readOnly(name) {
  if (Enriched.test(name)) fail(`${name} uses Rovo credits; not called`);
  if (!/^(get|list|search|lookup|discover$|executeRead$)/.test(name) || /^getConfluenceMauiApp$/.test(name)) fail(`${name} is not a read tool; not called`);
}

async function call(name, json) {
  const argsIn = json ? JSON.parse(json) : {};
  readOnly(name);
  if (name === 'executeRead') readOnly(String(argsIn.tool ?? argsIn.name ?? ''));
  await connect();
  const r = await rpc('tools/call', { name, arguments: argsIn });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const saved = file(join('raw', `${stamp}-${name}.json`));
  writeFileSync(saved, JSON.stringify({ name, arguments: argsIn, reply: r }, null, 2));
  const content = r?.result?.content ?? [];
  const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  console.log(JSON.stringify({
    saved, isError: r?.result?.isError ?? null, error: r?.error ?? null, http: r?.httpStatus ?? null,
    httpBody: r?.httpBody ?? null, contentTypes: content.map((c) => c.type), textBytes: text.length,
    structured: r?.result?.structuredContent ? Object.keys(r.result.structuredContent) : null,
  }, null, 2));
  return { r, text };
}

async function forget() {
  const server = readJson('server.json');
  const client = readJson('client.json');
  const tokens = readJson('tokens.json');
  if (server && client && tokens?.refresh_token) {
    const res = await fetch(server.as.revocation_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tokens.refresh_token, token_type_hint: 'refresh_token', client_id: client.client_id }),
    });
    console.log(`revocation: ${res.status}`);
  }
  rmSync(out, { recursive: true, force: true });
  console.log(`removed ${out}`);
}

const commands = {
  register, login, token,
  refresh: () => refresh(),
  'refresh-with-old': () => refresh(true),
  tools,
  call: () => call(rest[0], rest[1]),
  forget,
};
if (!commands[command]) fail(`unknown command ${command ?? ''}; see the top of ${import.meta.url}`);
await commands[command]();
