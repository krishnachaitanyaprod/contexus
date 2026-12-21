import express from 'express';
import { EventEmitter } from 'events';
import { container } from 'tsyringe';
import { OrderService, notifyAll, EmailNotifier, Checkout, StripeGateway, mark, SystemTimer, Welcome } from './services';
const app = express();
const bus = new EventEmitter();
app.get('/orders/:id', (req, res) => {
  const svc = new OrderService(null);
  res.json([svc.find(req.params.id), svc.total]);
});
app.post('/notify', (req, res) => { res.json(notifyAll(new EmailNotifier(), req.body.to)); });
app.post('/pay', (req, res) => { res.json(new Checkout(new StripeGateway()).pay(1)); });
app.get('/untyped', (req, res) => { const deps: any = req.app.locals; res.json(deps.orders.find('1')); });
app.get('/resolve', (req, res) => res.json(container.resolve(Welcome).go()));
app.get('/then', (req, res) => { Promise.resolve().then(() => 1).catch(onFail); res.end(); });
app.get('/time', (req, res) => res.json(new SystemTimer().now()));
function onFail() { return mark('failed'); }
bus.on('order.shipped', (o) => { mark('shipped'); });
app.post('/ship', (req, res) => { bus.emit('order.shipped', req.body); res.end(); });
