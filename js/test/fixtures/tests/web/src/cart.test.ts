import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { addToCart } from './cart';
import { app } from './app';
describe('cart', () => {
  it('adds one', () => { expect(addToCart([], 'a')).toBe(2); });
  it('posts to the route', async () => { await request(app).post('/cart').send({ sku: 'a' }).expect(200); });
});
