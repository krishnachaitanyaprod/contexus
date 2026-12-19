import Stripe from 'stripe';
import { env } from './env';

export const stripe = new Stripe(env('STRIPE_API_KEY') ?? '');

export async function handleWebhook(body: string, signature: string) {
  const secret = env('STRIPE_WEBHOOK_SECRET');
  if (!secret) throw new Error('Missing webhook secret');
  const event = stripe.webhooks.constructEvent(body, signature, secret);
  return stripe.subscriptions.list({ customer: String(event.id) });
}
