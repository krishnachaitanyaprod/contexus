const validate = (schema) => (req, res, next) => {
  if (!schema) return next(new Error('no schema'));
  return next();
};

module.exports = validate;
