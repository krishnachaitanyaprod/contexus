module.exports = {
  read: { query(frame) { return frame.options.id; } },
  destroy: { statusCode: 204, query(frame) { return frame.options.id; } },
};
