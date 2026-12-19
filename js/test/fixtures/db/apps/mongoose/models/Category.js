const mongoose = require('mongoose');
const Category = mongoose.models.Category || mongoose.model('Category', new mongoose.Schema({ name: String }));
module.exports = Category;
