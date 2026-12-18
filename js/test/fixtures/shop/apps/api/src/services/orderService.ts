import axios from 'axios';
import { formatPrice } from '@shop/shared';

const payments = axios.create({ baseURL: process.env.PAYMENTS_URL });

export class OrderService {
  async all() {
    return [];
  }

  async find(id: string) {
    const res = await payments.get(`/payments/${id}`);
    return { id, total: formatPrice(res.data.amount) };
  }

  async create(order: { amount: number }) {
    await fetch('https://api.stripe.com/v1/charges', { method: 'POST', body: JSON.stringify(order) });
    return order;
  }
}
