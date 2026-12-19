const nodemailer = require('nodemailer');

function getMailer() {
  return nodemailer.createTransport({ port: process.env.NOTIFY_SMTP_PORT });
}

class Notifier {
  constructor() {
    this.mailer = getMailer();
  }

  async send(to) {
    await this.mailer.sendMail({ to, subject: 'Hello' });
  }
}

module.exports = new Notifier();
