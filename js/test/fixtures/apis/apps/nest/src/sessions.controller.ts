import { Body, Controller, Delete, Injectable, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import bcrypt from 'bcryptjs';
import { RequirePermissions } from './permissions.decorator';

@Injectable()
export class RefreshGuard extends AuthGuard('jwt-refresh') {}

function generateAuthTokens(sessionId: string) {
  return { access: sessionId, refresh: sessionId };
}

@Controller('sessions')
export class SessionsController {
  @Post('refresh')
  @UseGuards(AuthGuard('jwt-refresh'))
  @RequirePermissions('session:refresh')
  refresh() { return generateAuthTokens('s1'); }

  @Delete('current')
  @UseGuards(RefreshGuard)
  async signOut(@Body() body: { password: string }) {
    if (!(await bcrypt.compare(body.password, 'stored'))) return { ok: false };
    return { ok: true };
  }
}
