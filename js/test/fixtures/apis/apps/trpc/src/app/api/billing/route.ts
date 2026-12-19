import { withApiWrapper, withMetrics } from '../../../server/api-wrapper';

export async function DELETE(req: Request) {
  if (!req.headers.get('authorization')) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  return new Response(null, { status: 204 });
}

export const POST = withMetrics(withApiWrapper({
  auth: 'session',
  rateLimit: true,
  handler: async () => Response.json({ ok: true }),
}));

export const GET = withApiWrapper({ auth: 'none', handler: async () => Response.json({ plans: [] }) });
