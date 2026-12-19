const createUser = async (req, res) => {
  res.status(201).send({ email: req.body.email });
};

const userService = require('../services/user.service');

const deleteUser = async (req, res) => {
  await userService.deleteUserById(req.params.userId);
  res.status(204).send();
};

const login = async (req, res) => {
  res.send({ user: req.user });
};

const account = (req, res) => {
  if (!req.user) {
    req.flash('errors', { msg: 'Sign in first.' });
    return res.redirect('/login');
  }
  if (req.query.edit) res.redirect('/account/edit');
  res.render('account', { user: req.user });
};

module.exports = { createUser, deleteUser, login, account };
