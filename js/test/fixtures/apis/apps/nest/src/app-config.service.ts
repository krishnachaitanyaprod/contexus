import { Injectable } from '@nestjs/common';

// The application's own settings service, not @nestjs/config's.
@Injectable()
export class AppConfigService {
  get<T = string>(key: string): T {
    return process.env[key] as T;
  }
}
