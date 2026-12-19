import type { NextApiRequest, NextApiResponse } from 'next';
import { handleWebhook } from '../../../billing/stripe';
import { IS_BILLING_ENABLED } from '../../../billing/flags';

export default async function webhook(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ message: 'Method not allowed' });
  if (!IS_BILLING_ENABLED()) return res.status(500).json({ message: 'Billing is disabled' });
  const signature = req.headers['stripe-signature'];
  if (!signature) return res.status(400).send('No signature found');
  try {
    await handleWebhook(String(req.body), String(signature));
    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ message: 'Webhook failed' });
  }
}
