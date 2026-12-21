export function total(ns: number[]) { return ns.reduce((a, b) => a + b, 0) * 2; }
export function discount(t: number) { return t > 100 ? 10 : 0; }
