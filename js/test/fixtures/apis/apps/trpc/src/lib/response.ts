export function badRequest(error?: Record<string, any>) {
  return Response.json({ error: { message: 'Bad request', status: 400, ...error } }, { status: 400 });
}

export function unauthorized(error?: Record<string, any>) {
  return Response.json({ error: { message: 'Unauthorized', status: 401, ...error } }, { status: 401 });
}

export const ok = () => Response.json({ ok: true });
