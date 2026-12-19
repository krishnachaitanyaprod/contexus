import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthMiddleware } from './auth.middleware';
import { NotesController } from './notes.controller';
import { SessionsController } from './sessions.controller';
import { StickersController } from './stickers.controller';
import { PreflightMiddleware, RequestContextMiddleware } from './request-context.middleware';
import { AppConfigService } from './app-config.service';
import { ApiKeyGuard } from './api-key.guard';
import { AuditInterceptor } from './audit.interceptor';

@Module({
  controllers: [NotesController, SessionsController, StickersController],
  providers: [AppConfigService, { provide: APP_GUARD, useClass: ApiKeyGuard }, { provide: APP_INTERCEPTOR, useClass: AuditInterceptor }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(AuthMiddleware).forRoutes({ path: 'notes/:id', method: RequestMethod.DELETE });
    consumer.apply(RequestContextMiddleware, PreflightMiddleware).forRoutes({ path: 'stickers/*path', method: RequestMethod.ALL });
  }
}
