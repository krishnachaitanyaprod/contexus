const nodemailer = require('nodemailer');

exports.sendMail = async (options) => {
  const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST });
  return transporter.sendMail(options);
};
