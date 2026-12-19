import { UseGuards } from '@nestjs/common';
import { Mutation, Resolver } from '@nestjs/graphql';
import { TokenGuard } from './token.guard';
import { AdminGuard } from './admin.guard';
import { NotesService } from './notes.service';

@Resolver()
@UseGuards(TokenGuard)
export class NotesResolver {
  constructor(private readonly notes: NotesService) {}

  @Mutation(() => Boolean, { name: 'purgeNotes' })
  @UseGuards(AdminGuard)
  purge() {
    return this.notes.purgeOld();
  }
}
