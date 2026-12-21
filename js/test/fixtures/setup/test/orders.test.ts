import { OrderService, seed, reset } from '../src/orders';
import { Repo } from '../src/store';

beforeAll(() => { seed(); });

describe('OrderService', () => {
  let svc: OrderService;
  // The service is made before each case, with a real Repo and a stand-in for the Mailer.
  beforeEach(() => { svc = new OrderService(new Repo(), { send: jest.fn() } as any); });

  it('places an order', () => { expect(svc.place('1')).toBeDefined(); });

  describe('reading', () => {
    beforeEach(() => { reset(); });
    it('reads an order', () => { expect(svc.read('1')).toBeDefined(); });
  });
});

describe('another block', () => {
  it('does nothing with the service', () => { expect(1).toBe(1); });
});
