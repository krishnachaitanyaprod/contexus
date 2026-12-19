import { parseRequest } from '../../../lib/request';
import { ok } from '../../../lib/response';
import { createMemberSchema } from './schema';

export async function POST(request: Request) {
  const { error } = await parseRequest(request, createMemberSchema);
  if (error) return error();
  return ok();
}
