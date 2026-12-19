import { Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { MailService } from './mail.service';

@Processor('mail')
export class MailProcessor {
  constructor(private readonly mail: MailService) {}

  @Process('welcome')
  async welcome(job: Job<{ to: string }>) {
    await this.mail.noteAdded(job.data.to);
  }
}
