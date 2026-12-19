// Handlers are objects run by a pipeline the reader cannot follow.
module.exports.http = (handler) => (req, res) => res.json(handler);
module.exports.authAdmin = (req, res, next) => (req.user ? next() : res.status(401).end());
