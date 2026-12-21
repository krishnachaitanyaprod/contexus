import { checkout } from '../src/checkout';
jest.mock('../src/price');

it('checks out with a mocked price', () => { expect(checkout(1)).toBeUndefined(); });
