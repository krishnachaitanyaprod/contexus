import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

@Injectable()
export class NotesService {
  private readonly notes = new Map<string, string>();

  purgeOld() {
    this.notes.clear();
    return true;
  }

  @Cron('0 3 * * *')
  nightly() {
    return this.purgeOld();
  }
}
