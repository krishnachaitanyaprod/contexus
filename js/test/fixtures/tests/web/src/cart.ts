import { total } from './price';
export function addToCart(cart: { sku: string; n: number }[], sku: string) { cart.push({ sku, n: 1 }); return cartTotal(cart); }
export function cartTotal(cart: { sku: string; n: number }[]) { return total(cart.map(c => c.n)); }
