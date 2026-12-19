import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    return process.env.API_KEY_REQUIRED !== 'true' || !!context.switchToHttp().getRequest().headers['x-api-key'];
  }
}
