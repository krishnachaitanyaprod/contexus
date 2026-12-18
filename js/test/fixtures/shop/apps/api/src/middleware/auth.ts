export function requireAuth(req: any, res: any, next: () => void) {
  if (!req.headers.authorization || !process.env.JWT_SECRET) return res.sendStatus(401);
  next();
}
