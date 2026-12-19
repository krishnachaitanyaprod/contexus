type Handler = (req: Request) => Promise<Response>;

export function withApiWrapper(options: { auth: 'session' | 'none'; rateLimit?: boolean; handler: Handler }): Handler {
  return async req => options.handler(req);
}

export function withMetrics(handler: Handler): Handler {
  return async req => handler(req);
}
