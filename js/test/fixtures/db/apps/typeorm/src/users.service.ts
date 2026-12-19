import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { User } from './user.entity';
import { BlogPost } from './post.entity';

@Injectable()
export class UsersService {
  constructor(@InjectRepository(User) private readonly users: Repository<User>, private readonly dataSource: DataSource) {}

  async remove(id: number) {
    const user = await this.users.findOneBy({ id });
    await this.dataSource.getRepository(BlogPost).delete({ author: { id } });
    await this.users.delete(id);
    return user;
  }
}
