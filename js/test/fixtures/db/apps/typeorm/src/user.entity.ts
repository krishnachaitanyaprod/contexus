import { Entity, PrimaryGeneratedColumn, Column, OneToMany, BeforeRemove } from 'typeorm';
import { Post } from './post.entity';

@Entity('accounts')
export class User {
  @PrimaryGeneratedColumn() id: number;
  @Column({ unique: true }) email: string;
  @OneToMany(() => Post, (post) => post.author) posts: Post[];

  @BeforeRemove()
  logRemoval() { console.log('removing a user'); }
}
