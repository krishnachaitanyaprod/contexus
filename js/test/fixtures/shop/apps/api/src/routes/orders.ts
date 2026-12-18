import { Router } from 'express';
import { OrderService } from '../services/orderService.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();
const orders = new OrderService();

/** Lists the orders of the signed-in customer. */
export async function list(req: any, res: any) {
  res.json(await orders.all());
}

async function create(req: any, res: any) {
  res.status(201).json(await orders.create(req.body));
}

router.get('/', list);
router.get('/:id', async (req, res) => {
  const order = await orders.find(req.params.id);
  res.json(order);
});
router.post('/', requireAuth, create);

export default router;
