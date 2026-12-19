import express from 'express';
import knex from 'knex';
import { UsersService, NotesService } from '../services/users';
import { asyncHandler, respond } from '../middleware/respond';

const db = knex({ client: 'pg' });
export const router = express.Router();

router.delete(
  '/users/:pk',
  asyncHandler(async (req, _res, next) => {
    const service = new UsersService(db);
    await service.deleteOne(req.params.pk);
    return next();
  }),
  respond,
);

router.delete(
  '/memos/:pk',
  asyncHandler(async (req, _res, next) => {
    const service = new NotesService(db);
    await service.deleteOne(req.params.pk);
    return next();
  }),
  respond,
);

router.get('/users', asyncHandler(async (_req, res, next) => { res.locals.payload = await db('app_users').select(); return next(); }), respond);
