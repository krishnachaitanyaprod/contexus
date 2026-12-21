import db from './db';
export function mark(what: string) { return db('marks').insert({ what }); }
export class BaseService {
  constructor(protected conn: any) { mark('base-ctor'); }
}
export class OrderService extends BaseService {
  private defaults = mark('field-init');
  static { mark('static-block'); }
  constructor(conn: any) { super(conn); mark('ctor'); }
  get total() { db('totals').select(); return 1; }
  find(id: string) { return db('orders').where({ id }).first(); }
}
export interface Notifier { send(to: string): unknown; }
export class EmailNotifier implements Notifier { send(to: string) { return db('emails').insert({ to }); } }
export class SmsNotifier implements Notifier { send(to: string) { return db('sms').insert({ to }); } }
export function notifyAll(n: Notifier, to: string) { return n.send(to); }
export interface Gateway { charge(n: number): unknown; }
export const GATEWAY = 'GATEWAY';
export class StripeGateway implements Gateway { charge(n: number) { return db('stripe_charges').insert({ n }); } }
export class PaypalGateway implements Gateway { charge(n: number) { return db('paypal_charges').insert({ n }); } }
declare function Inject(token: string): any;
export class Checkout {
  constructor(@Inject(GATEWAY) private gateway: Gateway) {}
  pay(n: number) { return this.gateway.charge(n); }
}
export const providers = [{ provide: GATEWAY, useClass: StripeGateway }];
export interface Timer { now(): number; }
export class FixedTimer implements Timer { now() { return 0; } }
export class SystemTimer implements Timer { now() { return Date.now(); } }
export class Welcome { go() { return db('welcomes').insert({}); } }
