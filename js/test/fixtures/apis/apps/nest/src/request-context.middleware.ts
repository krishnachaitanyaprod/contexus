import { Injectable, NestMiddleware } from '@nestjs/common';

function writeError(res: any, error: Error) {
  res.writeHead(401);
  res.end(error.message);
}

// Reads who is calling; a request it cannot read is answered here and goes no further.
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  async use(req: any, res: any, next: () => void) {
    try {
      req.caller = await this.hydrate(req);
    } catch (error) {
      writeError(res, error as Error);
      return;
    }
    next();
  }

  private async hydrate(req: any) {
    if (!req.headers['x-caller']) throw new Error('no caller');
    return req.headers['x-caller'];
  }
}

// Answers a browser's preflight request itself: not a check.
@Injectable()
export class PreflightMiddleware implements NestMiddleware {
  use(req: any, res: any, next: () => void) {
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  }
}
