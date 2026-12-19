import { parseRequest } from '../../../../lib/request';
import { badRequest, ok, unauthorized } from '../../../../lib/response';
import { actionForMethod, can } from '../../../../lib/permissions';

export async function DELETE(request: Request, { params }: { params: { memberId: string } }) {
  const { auth, error } = await parseRequest(request);
  if (error) return error();
  if (!auth) return unauthorized();
  if (!(await can({ type: 'user', id: auth.userId }, actionForMethod('DELETE'), { type: 'team', id: auth.teamId }))) return unauthorized();
  if (params.memberId === auth.userId) {
    return badRequest({ message: 'You cannot remove yourself.' });
  }
  return ok();
}
