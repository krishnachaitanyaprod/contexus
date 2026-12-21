const db = require('./db');
exports.reserve = function (sku) { return db('stock').where({ sku }).decrement('qty', 1); };
