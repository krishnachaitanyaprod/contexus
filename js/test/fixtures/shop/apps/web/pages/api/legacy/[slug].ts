export default function handler(req: any, res: any) {
  if (req.method === 'DELETE') return res.status(204).end();
  res.status(405).end();
}
