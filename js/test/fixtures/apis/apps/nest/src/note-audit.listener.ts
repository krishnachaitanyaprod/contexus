import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

@Injectable()
export class NoteAuditListener {
  @OnEvent('note.removed')
  record(payload: { id: string }) {
    return payload.id;
  }
}
