/**
 * Prints a fresh VAPID key pair for Web Push reminders (see AGENTS.md → **Reminders and
 * notifications**). Copy the two values into the deployment's environment as
 * VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, and set VAPID_SUBJECT to a contact
 * ("mailto:…" or "https://…"). Nothing is written to disk.
 *
 * Generate the pair once per deployment and keep it: changing the keys orphans every
 * existing browser subscription (each person has to turn notifications on again).
 *
 *   npm run push:vapid
 */
import { generateVapidKeys } from '@/lib/push/webPush';

const { publicKey, privateKey } = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log('VAPID_SUBJECT=mailto:you@example.com   # replace with a real contact');
