export default function auth() { return async (ctx: any, next: () => Promise<void>) => { if (!ctx.state.user) ctx.throw(401); await next(); }; }
