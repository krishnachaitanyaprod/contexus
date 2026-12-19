import { unauthorized, badRequest } from './response';

export async function checkAuth(request: Request) {
  return request.headers.get('authorization') ? { userId: 'u1', teamId: 't1' } : null;
}

export async function parseRequest(request: Request, schema?: any) {
  const auth = await checkAuth(request);
  if (!auth) return { auth: null, body: null, error: () => unauthorized() };
  const body = await request.json();
  const result = schema ? schema.safeParse(body) : { success: true, data: body };
  if (!result.success) return { auth, body: null, error: () => badRequest({ message: 'Invalid body' }) };
  return { auth, body: result.data, error: null };
}
