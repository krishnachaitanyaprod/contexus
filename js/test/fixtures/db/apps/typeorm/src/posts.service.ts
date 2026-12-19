import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BlogPost } from './post.entity';
import { User } from './user.entity';
import { ScopedRepository } from './scoped.repository';

async function announce(id: number) {
  if (id < 0) throw new Error('no post');
}

@Injectable()
export class PostsService {
  private readonly posts: ScopedRepository<BlogPost>;

  constructor(@InjectRepository(BlogPost) repo: Repository<BlogPost>, @InjectRepository(User) private readonly users: Repository<User>) {
    this.posts = new ScopedRepository(repo, 'main');
  }

  async create(body: string) {
    const post = await this.posts.insertAndReturnOne({ body });
    try {
      await announce(post.id);
    } catch (error) {
      // Undo the insert when the announcement fails.
      await this.posts.delete({ id: post.id });
      await this.releaseQuota(post.id);
      throw error;
    }
    return post;
  }

  private async releaseQuota(id: number) {
    await this.users.decrement({ id }, 'quota', 1);
  }
}
