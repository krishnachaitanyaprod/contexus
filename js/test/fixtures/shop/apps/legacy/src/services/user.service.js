const required = ['MONGODB_URL', 'SMTP_HOST'];
required.forEach((name) => {
  if (!process.env[name]) throw new Error(`${name} is not set`);
});

const createUser = async (body) => ({ ...body });

const queryUsers = async (all) => (await fetch('/internal/users' + (all ? '/all' : ''))).json();

const getUserById = async (id) => (await fetch(`/internal/users/${id}`)).json();

module.exports = { createUser, queryUsers, getUserById };
