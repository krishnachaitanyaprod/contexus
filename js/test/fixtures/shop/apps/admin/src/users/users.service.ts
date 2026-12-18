import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class UsersService {
  constructor(private readonly config: ConfigService) {}

  findOne(id: string) {
    const db = this.config.get<string>('USERS_DB');
    return { id, db };
  }

  create(name: string) {
    return { name };
  }
}
