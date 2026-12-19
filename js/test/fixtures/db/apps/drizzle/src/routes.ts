import express from 'express';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { teams, members } from './schema';

export const router = express.Router();
router.delete('/teams/:id', async (req, res) => {
  await db.delete(teams).where(eq(teams.id, Number(req.params.id)));
  res.sendStatus(204);
});
router.get('/teams/:id/members', async (req, res) => {
  res.json(await db.select().from(members).where(eq(members.teamId, Number(req.params.id))));
});
router.get('/teams', async (_req, res) => res.json(await db.query.teams.findMany()));
