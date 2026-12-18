const catchAsync = require('../utils/catchAsync');
const userService = require('../services/user.service');

const createUser = catchAsync(async (req, res) => {
  const user = await userService.createUser(req.body);
  res.status(201).send(user);
});

const getUsers = catchAsync(async (req, res) => {
  res.send(await userService.queryUsers(req.query.all));
});

const getUser = catchAsync(async (req, res) => {
  res.send(await userService.getUserById(req.params.userId));
});

module.exports = { createUser, getUsers, getUser };
