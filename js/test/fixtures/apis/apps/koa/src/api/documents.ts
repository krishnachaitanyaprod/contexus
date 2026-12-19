import Router from 'koa-router';
import auth from '../middlewares/auth';
import { transaction } from '../middlewares/transaction';
import config from '../shared/config';

const router = new Router();

router.post('documents.delete', auth(), transaction(), async (ctx: any) => {
  const { id, code } = ctx.request.body;
  if (code !== ctx.state.user.deleteCode) {
    throw new ValidationError('The confirmation code was incorrect');
  }
  return removeDocument(id);
});

router.post('documents.list', auth(), async (ctx: any) => {
  if (!ctx.state.user.isAdmin) ctx.throw(403, 'Only admins can list documents');
  return listDocuments(ctx);
});

function removeDocument(id: string) { return config.get('documents:keepDeleted') ? id : null; }
function listDocuments(ctx: any) { return ctx; }
class ValidationError extends Error {}

export default router;
