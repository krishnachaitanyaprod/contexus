import express from 'express';
import { addToCart } from './cart';
export const app = express();
app.post('/cart', (req, res) => { res.json({ total: addToCart([], req.body.sku) }); });
app.delete('/cart/:sku', (req, res) => { res.status(204).end(); });
