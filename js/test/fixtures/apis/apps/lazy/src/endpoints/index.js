const pipeline = (controller) => controller;
module.exports = {
  get posts() { return pipeline(require('./posts')); },
};
