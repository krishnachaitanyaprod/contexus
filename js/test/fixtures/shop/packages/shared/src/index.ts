/** Formats an amount in cents as a price for people to read. */
export function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export const API_ROUTES = { orders: '/api/orders' };
