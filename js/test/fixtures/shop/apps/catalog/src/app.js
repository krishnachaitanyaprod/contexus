const Koa = require('koa');
const Router = require('@koa/router');
const products = require('./products');

const app = new Koa();
const api = new Router({ prefix: '/api' });
api.use(products.routes(), products.allowedMethods());
app.use(api.routes());
app.listen(3000);
