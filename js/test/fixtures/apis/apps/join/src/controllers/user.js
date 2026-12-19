const validator = require('validator');
const invariant = require('tiny-invariant');
const mailChecker = require('mailchecker');
const Joiner = require('../models/Joiner');
const mail = require('../config/mail');
const settings = require('../config/settings');
const { purgeJoinerHistory } = require('./history');

async function sendWelcome(joiner) {
  await mail.sendMail({ to: joiner.email, from: settings.mail.from, subject: 'Welcome' });
}

async function sendLoginLink(joiner) {
  await mail.sendMail({ to: joiner.email, subject: 'Your sign-in link' });
}

exports.getJoin = (req, res) => res.render('account/join');

exports.postJoin = async (req, res, next) => {
  const validationErrors = [];
  if (!validator.isEmail(req.body.email)) validationErrors.push({ msg: 'Please enter a valid email address.' });
  if (!validator.isLength(req.body.password, { min: 8 })) validationErrors.push({ msg: 'Too short.' });
  if (validationErrors.length) {
    req.flash('errors', validationErrors);
    return res.redirect('/join');
  }
  try {
    const existing = await Joiner.findOne({ email: req.body.email });
    if (!mailChecker.isValid(req.body.email)) {
      return res.redirect('/join');
    }
    if (existing) {
      await sendLoginLink(existing);
      return res.redirect('/');
    }
    const joiner = new Joiner({ email: req.body.email, password: req.body.password });
    await joiner.save();
    await sendWelcome(joiner);
    req.logIn(joiner, (err) => {
      if (err) return next(err);
      res.redirect('/');
    });
  } catch (err) {
    next(err);
  }
};

exports.getProfile = (req, res) => res.render('account/profile');

exports.getUnlink = async (req, res) => {
  invariant(req.user, 'Sign in first.');
  const joiner = await Joiner.findById(req.user.id);
  joiner.tokens = joiner.tokens.filter((t) => t.kind !== req.params.provider);
  await joiner.save();
  res.redirect('/profile');
};

exports.postDeleteProfile = async (req, res, next) => {
  try {
    await purgeJoinerHistory(req.user.id);
    await Joiner.deleteOne({ _id: req.user.id });
    req.logout(() => {
      req.session.destroy(() => res.redirect('/'));
    });
  } catch (err) {
    next(err);
  }
};
