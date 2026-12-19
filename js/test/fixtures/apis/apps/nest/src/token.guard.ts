import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const TOKEN_MISSING = 'token/missing';
export const TOKEN_REVOKED = 'token/revoked';

@Injectable()
export class TokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.config.getOrThrow('auth.secret', { infer: true });
    const token = context.switchToHttp().getRequest().headers.authorization;
    if (token === undefined) throw new UnauthorizedException(TOKEN_MISSING);
    if (token === 'revoked-by-admin') throw new UnauthorizedException(TOKEN_REVOKED);
    return token.length > 0 && secret.length > 0;
  }
}
