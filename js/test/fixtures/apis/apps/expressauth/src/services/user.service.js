const webpush = require('web-push');

class ApiError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

const ensureNotAdmin = async (userId) => {
  if (userId === 'admin') throw new ApiError(403, 'Admins cannot be deleted');
};

const sessions = new Map();
const invalidateUserCache = (userId) => sessions.delete(userId);

const removeUser = async (userId) => {
  await ensureNotAdmin(userId);
  await webpush.sendNotification({ endpoint: 'https://push.example.com/' + userId }, 'Your account was deleted');
  invalidateUserCache(userId);
  return userId;
};

const deleteUserById = async (userId) => removeUser(userId);

module.exports = { deleteUserById };
