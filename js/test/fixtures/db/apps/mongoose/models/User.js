const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  email: { type: String, unique: true },
  team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team' },
});

userSchema.pre('deleteOne', async function () {
  await Session.deleteMany({ user: this._id });
});

const Session = mongoose.model('Session', new mongoose.Schema({ user: String }));
const User = mongoose.model('User', userSchema);
module.exports = { User, Session };
