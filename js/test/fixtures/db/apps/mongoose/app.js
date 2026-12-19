const express = require('express');
const { User } = require('./models/User');
const Category = require('./models/Category');
const { CategoryRepository } = require('./repositories/category.repository');

const categories = new CategoryRepository();

const app = express();
app.post('/account/delete', async (req, res) => {
  const user = await User.findById(req.user.id);
  await user.deleteOne();
  res.redirect('/');
});
app.get('/categories', async (req, res) => {
  res.json(await Category.find());
});
app.post('/profile', async (req, res) => {
  const user = new User({ email: req.body.email });
  await user.save();
  res.json(user);
});
app.delete('/categories/:name', async (req, res) => {
  const found = await categories.findByName(req.params.name);
  await categories.delete({ name: req.params.name });
  res.json({ removed: found.length, token: Buffer.from(req.params.name).toString('base64') });
});
app.listen(3000);
