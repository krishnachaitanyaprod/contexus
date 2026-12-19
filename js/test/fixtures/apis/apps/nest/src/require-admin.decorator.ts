import { applyDecorators, UseGuards } from '@nestjs/common';
import { AdminGuard } from './admin.guard';

export function RequireAdmin() {
  return applyDecorators(UseGuards(AdminGuard));
}
