import { Entity, PrimaryGeneratedColumn, Column, ManyToOne } from 'typeorm';
import { User } from './user.entity';

@Entity()
export class BlogPost {
  @PrimaryGeneratedColumn() id: number;
  @Column('text') body: string;
  @ManyToOne(() => User, (user) => user.posts, { onDelete: 'CASCADE' }) author: User;
}
export { BlogPost as Post };
