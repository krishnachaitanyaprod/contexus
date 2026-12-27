// Signing in to Atlassian, as the person at this machine, to read only. Contexus registers itself with Atlassian's MCP
// server as a public OAuth client (dynamic client registration, PKCE, a redirect to localhost): no secret is shipped in
// a package and no server of ours is involved. The person approves the access in their own browser.
//
// Kept on this machine, outside every repository, in the tenant's folder (home.ts):
//   client.json            the registration (a client id; no secret is asked for, and any the server sends is not used)
//   identity               the identity signed in now: an opaque hash of the account id, never a name or email
//   <identity>/tokens.json the tokens, readable by this user only, replaced in one step when they are renewed
//
// A renewal Atlassian refuses (the person took the access back, or it lapsed) signs the identity out at once: no
// document is answered for it from then on. Signing out on purpose also deletes everything kept for that identity.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import * as home from './home.js';

/** Atlassian's MCP server. CONTEXUS_ATLASSIAN_MCP replaces it only for tests against a local stand-in. */
export const Resource = 'https://mcp.atlassian.com/v2/mcp';
export const resource = () => process.env.CONTEXUS_ATLASSIAN_MCP || Resource;

/** Read and search, and renewal. Nothing that writes, deletes or manages, and no tool group that uses Rovo credits. */
export const Scopes = ['read:jira:agent-interface', 'search:jira:agent-interface', 'read:confluence:agent-interface', 'search:confluence:agent-interface', 'offline_access'];

export const DefaultPort = 33418;

export class AuthError extends Error {}
/** The identity is no longer allowed to read: renewal was refused. */
export class SignedOut extends AuthError {}

interface Server { resource: string; issuer: string; authorization_endpoint: string; token_endpoint: string; registration_endpoint: string; revocation_endpoint?: string }
interface Client { client_id: string; redirect_uri: string; registered_at: string; resource: string }
export interface Tokens { access_token: string; refresh_token: string | null; expires_at: string; scope: string | null; obtained_at: string; identity: string }

/** https only, except a stand-in on this machine. */
function checkUrl(u: string, what: string): URL {
  const url = new URL(u);
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new AuthError(`${what} ${u} is not https`);
  return url;
}

/** Every request to Atlassian gives up after 30 seconds: a sign-in or renewal never hangs a command. */
const net = async (url: string, init: RequestInit = {}) => {
  try { return await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }); }
  catch (e) { throw new AuthError(`no reply from Atlassian (${(e as Error).message})`); }
};

async function json(res: Response, what: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
  if (!res.ok) {
    const e = typeof j.error === 'string' ? `${j.error}${typeof j.error_description === 'string' ? `: ${j.error_description}` : ''}` : text.slice(0, 200);
    const err = new AuthError(`${what} was refused (${res.status}): ${e}`);
    (err as AuthError & { code?: string; status?: number }).code = typeof j.error === 'string' ? j.error : undefined;
    (err as AuthError & { code?: string; status?: number }).status = res.status;
    throw err;
  }
  return j;
}

/** The authorization server, found from the MCP server's published metadata (RFC 9728, RFC 8414). */
export async function discover(): Promise<Server> {
  const r = checkUrl(resource(), 'the MCP server');
  const pr = await json(await net(`${r.origin}/.well-known/oauth-protected-resource${r.pathname}`), 'reading the MCP server\'s metadata');
  const issuer = (pr.authorization_servers as string[] | undefined)?.[0];
  if (!issuer) throw new AuthError('the MCP server names no authorization server');
  const i = checkUrl(issuer, 'the authorization server');
  const as = await json(await net(`${i.origin}/.well-known/oauth-authorization-server${i.pathname === '/' ? '' : i.pathname}`), 'reading the authorization server\'s metadata');
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) if (typeof as[k] !== 'string') throw new AuthError(`the authorization server gives no ${k}`);
  if (!(as.code_challenge_methods_supported as string[] | undefined)?.includes('S256')) throw new AuthError('the authorization server does not support PKCE with S256');
  if (!(as.token_endpoint_auth_methods_supported as string[] | undefined)?.includes('none')) throw new AuthError('the authorization server does not accept public clients');
  return { resource: (pr.resource as string) ?? resource(), issuer, authorization_endpoint: as.authorization_endpoint as string, token_endpoint: as.token_endpoint as string,
    registration_endpoint: as.registration_endpoint as string, revocation_endpoint: as.revocation_endpoint as string | undefined };
}

/** Writes a file only this user can read, in one step: a reader never sees half of it. */
function writePrivate(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
const readJson = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; } };

const clientPath = (tenant: string) => join(home.tenantDir(tenant), 'client.json');
export const tokensPath = (tenant: string, identity: string) => join(home.tenantDir(tenant), home.folderName(identity), 'tokens.json');
const pointer = (tenant: string) => join(home.tenantDir(tenant), 'identity');
const signedOutNote = (tenant: string) => join(home.tenantDir(tenant), 'signed-out');

async function client(tenant: string, server: Server, port: number): Promise<Client> {
  const redirect = `http://localhost:${port}/callback`;
  const had = readJson<Client>(clientPath(tenant));
  if (had && had.redirect_uri === redirect && had.resource === server.resource) return had;
  const j = await json(await net(server.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ client_name: 'Contexus', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: 'none', scope: Scopes.join(' ') }),
  }), 'registering Contexus with Atlassian');
  if (typeof j.client_id !== 'string') throw new AuthError('the registration gave no client id');
  // Any secret sent back is not kept: a public client has none to keep.
  const c: Client = { client_id: j.client_id, redirect_uri: redirect, registered_at: new Date().toISOString(), resource: server.resource };
  mkdirSync(home.tenantDir(tenant), { recursive: true });
  writePrivate(clientPath(tenant), c);
  return c;
}

/**
 * The identity a token belongs to: a hash of the account id in it, so the folder name and every record says which
 * account without naming the person. An access token that names no account is refused.
 */
export function identityOfToken(access: string): string {
  const parts = access.split('.');
  let sub: unknown;
  if (parts.length === 3) try { sub = (JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>).sub; } catch { /* not a JWT */ }
  if (typeof sub !== 'string' || sub.length === 0) throw new AuthError('the access token does not say which account it is for, so its documents could not be kept apart from another account\'s');
  return `acct-${createHash('sha256').update(sub).digest('hex').slice(0, 20)}`;
}

function keep(tenant: string, j: Record<string, unknown>, before: Tokens | null): Tokens {
  if (typeof j.access_token !== 'string') throw new AuthError('the token reply holds no access token');
  const identity = identityOfToken(j.access_token);
  if (before && before.identity !== identity) throw new AuthError('the renewed token is for another account');
  const granted = typeof j.scope === 'string' ? j.scope.split(/\s+/) : null;
  const extra = granted?.filter(s => !Scopes.includes(s)) ?? [];
  if (extra.length > 0) throw new AuthError(`Atlassian granted more than reading: ${extra.join(', ')}; nothing was kept`);
  const t: Tokens = {
    access_token: j.access_token, refresh_token: typeof j.refresh_token === 'string' ? j.refresh_token : before?.refresh_token ?? null,
    expires_at: new Date(Date.now() + (typeof j.expires_in === 'number' ? j.expires_in : 3600) * 1000).toISOString(),
    scope: typeof j.scope === 'string' ? j.scope : null, obtained_at: new Date().toISOString(), identity,
  };
  home.privateDir(join(home.tenantDir(tenant), home.folderName(identity)));
  writePrivate(tokensPath(tenant, identity), t);
  return t;
}

export interface SignIn { identity: string; scope: string | null; replaced: string | null; revokedReplaced: boolean }

/**
 * Signs in: prints the address to approve the access at (and opens it, unless CONTEXUS_NO_BROWSER is set), waits on
 * localhost for Atlassian to send the person back, and keeps the tokens. Another identity signed in before is signed
 * out, and everything kept for it is deleted.
 */
export async function signIn(tenant: string, say: (s: string) => void, port = DefaultPort, waitMs = 600_000): Promise<SignIn> {
  home.checkOutsideRepositories(home.tenantDir(tenant), null);
  const server = await discover();
  const c = await client(tenant, server, port);
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');
  const url = new URL(server.authorization_endpoint);
  url.search = new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: c.redirect_uri, scope: Scopes.join(' '), state,
    code_challenge: challenge, code_challenge_method: 'S256', resource: server.resource, prompt: 'consent' }).toString();

  // localhost is 127.0.0.1 or ::1 depending on the machine: both are listened on, and nothing else is.
  const code = await new Promise<string>((done, failed) => {
    const servers: ReturnType<typeof createServer>[] = [];
    let settled = false;
    const finish = (f: () => void) => { if (settled) return; settled = true; clearTimeout(timer); for (const s of servers) s.close(); f(); };
    const handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
      const u = new URL(req.url ?? '/', `http://localhost:${port}`);
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state ? u.searchParams.get('code') : null;
      const why = u.searchParams.get('error_description') ?? u.searchParams.get('error') ?? (u.searchParams.get('state') !== state ? 'the reply did not match this sign-in' : 'no code');
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(ok ? 'Contexus is signed in. You can close this tab.' : `Contexus was not signed in: ${why}`);
      finish(() => (ok ? done(ok) : failed(new AuthError(`sign-in did not complete: ${why}`))));
    };
    const timer = setTimeout(() => finish(() => failed(new AuthError(`no sign-in within ${Math.round(waitMs / 60000)} minutes`))), waitMs);
    const v4 = createServer(handler), v6 = createServer(handler);
    servers.push(v4, v6);
    v6.on('error', () => { /* no IPv6 loopback here */ });
    v4.on('error', e => finish(() => failed(new AuthError(`could not listen on localhost:${port}: ${(e as Error).message}`))));
    v6.listen(port, '::1');
    v4.listen(port, '127.0.0.1', () => {
      say(`Approve read-only access to ${tenant} at this address:\n${url}\n`);
      if (!process.env.CONTEXUS_NO_BROWSER) {
        const opener = process.platform === 'darwin' ? ['open', [url.toString()]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url.toString()]] : ['xdg-open', [url.toString()]];
        try { spawn(opener[0] as string, opener[1] as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* the address is printed */ }
      }
    });
  });

  const j = await json(await net(server.token_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: c.redirect_uri, client_id: c.client_id, code_verifier: verifier, resource: server.resource }),
  }), 'exchanging the sign-in for a token');
  const t = keep(tenant, j, null);
  const before = currentIdentity(tenant);
  const replaced = before && before !== t.identity ? before : null;
  writeFileSync(pointer(tenant), `${t.identity}\n`, { mode: 0o600 });
  home.identityOf(tenant);
  rmSync(signedOutNote(tenant), { force: true });
  // Only one identity is answered for a site. One no longer answered would never be synced again, so a loss of its
  // access would never be seen: it is signed out, its access taken back and everything kept for it deleted.
  let revoked = false;
  if (replaced) { revoked = await revoke(tenant, replaced); removeIdentity(tenant, replaced); }
  return { identity: t.identity, scope: t.scope, replaced, revokedReplaced: revoked };
}

export const currentIdentity = (tenant: string) => home.identityOf(tenant);

/** What each permission asked for is needed for, in words for the person. */
const NeededFor: Record<string, string> = {
  'read:jira:agent-interface': 'reading Jira issues, their comments and change log',
  'search:jira:agent-interface': 'finding the issues of a Jira project, filter or key: without it no Jira issue is read at all',
  'read:confluence:agent-interface': 'reading Confluence pages and their versions',
  'search:confluence:agent-interface': 'searching Confluence',
  offline_access: 'staying signed in: without it the access ends within hours and sign-in is needed again',
};
/**
 * The permissions asked for that Atlassian did not grant, each with what it is needed for; null when Atlassian did not
 * say what it granted. The person can untick items on Atlassian's page, and a sign-in with fewer still succeeds there.
 */
export function missingFrom(scope: string | null): { scope: string; needed_for: string }[] | null {
  if (scope === null) return null;
  const got = new Set(scope.split(/\s+/));
  return Scopes.filter(s => !got.has(s)).map(s => ({ scope: s, needed_for: NeededFor[s] ?? 'reading' }));
}
/** What was granted to the identity signed in: undefined when no one is. */
export function grantOf(tenant: string): string | null | undefined {
  const id = home.identityOf(tenant);
  if (!id) return undefined;
  return readJson<Tokens>(tokensPath(tenant, id))?.scope ?? null;
}

/** Why no identity is signed in, when one was and lost it; null otherwise. */
export function signedOutReason(tenant: string): string | null {
  try { return readFileSync(signedOutNote(tenant), 'utf8').trim() || null; } catch { return null; }
}

/**
 * Atlassian no longer allows the identity (renewal refused, or no way left to renew): nothing more is answered for it,
 * and its tokens and every document kept for it are deleted at once, history included. Signing in again starts from
 * nothing. A file still open (a sync running on Windows) is deleted by `removeIdentity` once it is closed.
 */
function lose(tenant: string, why: string): void {
  const identity = currentIdentity(tenant);
  rmSync(pointer(tenant), { force: true });
  writeFileSync(signedOutNote(tenant), `${new Date().toISOString()} ${why}; everything kept for the account was deleted\n`);
  if (identity) removeIdentity(tenant, identity);
}

/** Deletes the folder of an identity: its tokens and its store. Leaves it when a file in it is still open, to be called again. */
export function removeIdentity(tenant: string, identity: string): boolean {
  try { rmSync(join(home.tenantDir(tenant), home.folderName(identity)), { recursive: true, force: true }); return true; }
  catch { return false; }
}

/** Takes a refresh token back at Atlassian; false when it could not be confirmed. */
async function revoke(tenant: string, identity: string): Promise<boolean> {
  const t = readJson<Tokens>(tokensPath(tenant, identity));
  const c = readJson<Client>(clientPath(tenant));
  if (!t?.refresh_token || !c) return false;
  try {
    const server = await discover();
    if (!server.revocation_endpoint) return false;
    const r = await net(server.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: t.refresh_token, token_type_hint: 'refresh_token', client_id: c.client_id }) });
    return r.ok;
  } catch { return false; }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * OAuth errors on a renewal that mean the access is gone (RFC 6749 §5.2), as Atlassian sends them. Only invalid_grant
 * says so in so many words; the others can also come from a fault on the way, so they count only when the same renewal,
 * asked again after a pause, is refused the same way. No reply, 429 and 5xx are never lost access: nothing is removed.
 */
const Refused = new Set(['invalid_grant', 'invalid_request', 'unauthorized_client', 'invalid_client']);
const AskAgainMs = Number(process.env.CONTEXUS_RENEW_PAUSE_MS ?? 1500);

/** One process renews at a time: a rotated refresh token used twice could sign the identity out. */
async function locked<T>(path: string, f: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, 'wx', 0o600)); break; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 90_000) { rmSync(lock, { force: true }); continue; } } catch { continue; }
      if (i > 1000) throw new AuthError('another Contexus process has been renewing the token for over 100 seconds');
      await sleep(100);
    }
  }
  try { return await f(); } finally { rmSync(lock, { force: true }); }
}

/**
 * A current access token for the identity signed in, renewed when it is near its end or when `force` is set (the
 * server refused it). Renewal refused by Atlassian signs the identity out and throws SignedOut.
 */
export async function access(tenant: string, force = false): Promise<{ token: string; identity: string }> {
  const identity = currentIdentity(tenant);
  if (!identity) throw new SignedOut(signedOutReason(tenant) ? `signed out: ${signedOutReason(tenant)}` : `no identity is signed in for ${tenant}; run contexus sources sign-in`);
  const path = tokensPath(tenant, identity);
  const fresh = (t: Tokens | null) => t !== null && !force && Date.parse(t.expires_at) - Date.now() > 60_000;
  const now = readJson<Tokens>(path);
  if (fresh(now)) return { token: now!.access_token, identity };
  return locked(path, async () => {
    const t = readJson<Tokens>(path);
    // Another process may have renewed it while this one waited.
    if (t && t.obtained_at !== now?.obtained_at && Date.parse(t.expires_at) - Date.now() > 60_000) return { token: t.access_token, identity };
    if (!t?.refresh_token) { lose(tenant, 'the token ran out and there is no way to renew it'); throw new SignedOut('the sign-in ran out; run contexus sources sign-in'); }
    const server = await discover();
    const c = readJson<Client>(clientPath(tenant));
    if (!c) { lose(tenant, 'the registration is missing'); throw new SignedOut('the registration is missing; run contexus sources sign-in'); }
    let j: Record<string, unknown>;
    const renew = async () => json(await net(server.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token!, client_id: c.client_id }),
    }), 'renewing the token');
    const refusal = (e: unknown) => {
      const { code, status } = e as AuthError & { code?: string; status?: number };
      return (status === 400 || status === 401) && code !== undefined && Refused.has(code) ? code : undefined;
    };
    try {
      try { j = await renew(); }
      catch (e) {
        const first = refusal(e);
        if (first === undefined || first === 'invalid_grant') throw e;
        await sleep(AskAgainMs);
        j = await renew(); // refused again the same way: lost access, below. Anything else: not known, nothing removed.
      }
    } catch (e) {
      const code = refusal(e), status = (e as { status?: number }).status;
      // Atlassian answers a renewal after the app's access was removed with invalid_request (seen on the test site),
      // not only invalid_grant. A request that renewed before is refused only when the grant is gone, so any of
      // these, refused with 400 or 401, is lost access.
      if ((status === 400 || status === 401) && code !== undefined && Refused.has(code)) {
        lose(tenant, `Atlassian refused to renew the access (${code})`);
        throw new SignedOut(`Atlassian no longer allows this access (${code}); documents are not answered until someone signs in again`);
      }
      throw e;
    }
    // A renewal for another account, or for more than reading, is not kept, and the identity is signed out.
    let k: Tokens;
    try { k = keep(tenant, j, t); }
    catch (e) { lose(tenant, (e as Error).message); throw new SignedOut((e as Error).message); }
    return { token: k.access_token, identity };
  });
}

/**
 * Signs out: takes the access back at Atlassian when it can, and deletes the tokens and every document kept for the
 * identity, with their history. Nothing is left for it on this machine.
 */
export async function signOut(tenant: string): Promise<{ identity: string | null; revoked: boolean }> {
  const identity = currentIdentity(tenant) ?? null;
  let revoked = false;
  if (identity) {
    revoked = await revoke(tenant, identity);
    removeIdentity(tenant, identity);
  }
  rmSync(pointer(tenant), { force: true });
  rmSync(signedOutNote(tenant), { force: true });
  return { identity, revoked };
}

export const hasTokens = (tenant: string, identity: string) => existsSync(tokensPath(tenant, identity));
