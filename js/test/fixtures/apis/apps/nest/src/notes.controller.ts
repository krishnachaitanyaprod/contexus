import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import * as E from 'fp-ts/Either';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { TokenGuard } from './token.guard';
import { RequireAdmin } from './require-admin.decorator';
import { CreateNoteDto } from './create-note.dto';
import { MailService } from './mail.service';

const NOTE_LOCKED = 'note/locked';

@Controller('notes')
@UseGuards(TokenGuard)
export class NotesController {
  constructor(private readonly events: EventEmitter2, private readonly mail: MailService) {}

  @Get(':id')
  getNote(@Param('id') id: string) { return id; }

  @Post()
  async addNote(@Body() note: CreateNoteDto) {
    await this.mail.noteAdded('team@example.com');
    await this.mail.welcomeLater('team@example.com');
    return note;
  }

  @Delete(':id')
  @RequireAdmin()
  removeNote(@Param('id') id: string) {
    if (id === 'locked') return E.left(NOTE_LOCKED);
    this.events.emit('note.removed', { id });
    return E.right(id);
  }
}
