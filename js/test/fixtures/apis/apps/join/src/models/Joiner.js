const mongoose = require('mongoose');
const bcrypt = require('bcrypt');

const joinerSchema = new mongoose.Schema({ email: String, password: String, tokens: Array, picture: String }, { timestamps: true });

joinerSchema.pre('save', async function hashPassword() {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 10);
});

joinerSchema.pre('save', function updateGravatar() {
  this.picture = 'gravatar';
});

module.exports = mongoose.model('Joiner', joinerSchema);
