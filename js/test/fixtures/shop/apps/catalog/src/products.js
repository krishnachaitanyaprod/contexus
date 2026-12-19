const Router = require('@koa/router');

const products = new Router({ prefix: '/products' });

products.get('/', async ctx => { ctx.body = []; });
products.get('product', '/:id', async ctx => { ctx.body = {}; });
products.del('/:id', async ctx => { ctx.status = 204; });

module.exports = products;
