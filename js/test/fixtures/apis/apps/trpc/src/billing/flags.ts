import { env } from './env';

export const IS_BILLING_ENABLED = () => env('FEATURE_BILLING_ENABLED') === 'true';
