export function transaction() { return async (_ctx: any, next: () => Promise<void>) => next(); }
