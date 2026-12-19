import type { Request, Response } from 'express';
import { exportToFile } from './export';

export function respond(req: Request, res: Response): void {
  if (req.query.export) { exportToFile(res.locals.payload); return; }
  res.json(res.locals.payload ?? null);
}

export const asyncHandler = (fn: (req: Request, res: Response, next: () => void) => Promise<unknown>) =>
  (req: Request, res: Response, next: () => void) => fn(req, res, next).catch(next);
