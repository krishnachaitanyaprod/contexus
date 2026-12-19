import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import * as nodemailer from 'nodemailer';

@Injectable()
export class MailService {
  private readonly transporter: nodemailer.Transporter;

  constructor(@InjectQueue('mail') private readonly mails: Queue) {
    this.transporter = nodemailer.createTransport({ host: 'localhost', port: 25 });
  }

  async noteAdded(to: string) {
    await this.send(to, 'A note was added');
  }

  async noteRemoved(to: string) {
    await this.send(to, 'A note was removed');
  }

  private async send(to: string, subject: string) {
    await this.transporter.sendMail({ to, subject });
  }

  async welcomeLater(to: string) {
    await this.mails.add('welcome', { to });
  }
}
