export function price(n: number) { return tax(n) + n; }
export function tax(n: number) { return n / 10; }
