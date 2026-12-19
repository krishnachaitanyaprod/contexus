import { registerAs } from '@nestjs/config';

export default registerAs('auth', () => ({
  secret: process.env.AUTH_JWT_SECRET,
  expires: process.env.AUTH_JWT_TOKEN_EXPIRES_IN ?? '15m',
  refreshSecret: process.env.AUTH_REFRESH_SECRET,
}));
