import express from 'express';
import knex from 'knex';
import validator from 'validator';
import { Permission, requireAccess } from './access';
const db = knex({ client: 'pg' });
const app = express();
app.post('/albums/:id/share', async (req, res) => {
  await requireAccess({ permission: Permission.AlbumShare, ids: [req.params.id] });
  res.sendStatus(204);
});
app.delete('/assets/:id', async (req, res) => {
  await requireAccess({ permission: Permission.AssetDelete, ids: [req.params.id] });
  res.sendStatus(204);
});
app.post('/check', async (req, res) => {
  await requireAccess({ permission: req.body.permission as Permission, ids: req.body.ids });
  res.sendStatus(204);
});
function checkEmail(email: string) { if (!email.includes('@')) throw new Error('not an email'); }
function checkPassword(password: string) { if (password.length < 8) throw new Error('too short'); }
app.post('/users', async (req, res) => {
  checkEmail(req.body.email);
  if ('password' in req.body) checkPassword(req.body.password);
  await db('users').insert({ email: req.body.email });
  res.sendStatus(201);
});
function setCookie(res: express.Response) { res.cookie('session', 'signed', { secure: process.env.SECURE_COOKIES === '1' }); }
function failure(message: string) { return { ok: false, message }; }
app.post('/sign-in', async (req, res) => {
  if (!req.body.email) return res.status(400).json(failure('no email'));
  await db('sessions').insert({ email: req.body.email });
  setCookie(res);
  res.sendStatus(204);
});
app.post('/sign-up', async (req, res) => {
  if (!req.body.email) return res.status(400).json(failure('no email'));
  await db('accounts').insert({ email: req.body.email });
  setCookie(res);
  res.sendStatus(201);
});
// A tool described by an object, and a class's function of the same name.
export const updatePage = { name: 'update_page', description: 'edits a page' };
export class Pages { static async updatePage(id: string) { await db('pages').update({ title: 'edited' }).where({ id }); } }
// A wrapper made by a call, then given the function (Effect.fn).
const Effect = { fn: (name: string) => (body: (...args: any[]) => any) => body };
export const schedulePoll = Effect.fn('poll.schedule')(function* (pollId: string) { yield db('events').insert({ pollId }); });
app.post('/polls/:id/schedule', async (req, res) => {
  schedulePoll(req.params.id);
  res.sendStatus(204);
});
// A check whose result nothing takes, and one whose result is kept but not followed further.
app.post('/invites', async (req, res) => {
  validator.isEmail(req.body.email);
  const known = validator.isUUID(req.body.team);
  await db('invites').insert({ email: req.body.email, known });
  await fetch(req.body.hook, { method: 'POST' });
  res.sendStatus(201);
});
// The branch that returns is taken when the email is valid: a bad one goes on to the 400.
app.post('/subscribe', async (req, res) => {
  if (validator.isEmail(req.body.email)) {
    await db('subscribers').insert({ email: req.body.email });
    return res.redirect('/thanks');
  }
  return res.status(400).send('bad email');
});
// A genre is added only when none is found; the refresh runs on its own, after the answer.
async function countVisit() { await db('visits').insert({}); }
async function createGenre(name: string) { await db('genres').insert({ name }); }
async function refreshGenres() { await db('stale_genres').delete(); }
app.get('/genres/:name', async (req, res) => {
  await countVisit();
  const found = await db('genres').where({ name: req.params.name }).first();
  if (!found) await createGenre(req.params.name);
  setTimeout(() => refreshGenres(), 1000);
  res.json(found ?? {});
});
app.listen(3000);
