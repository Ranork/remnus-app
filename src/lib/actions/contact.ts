'use server';

import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { sendEmail } from '@/lib/email/send';
import { contactFormEmail } from '@/lib/email/templates';
import { clientIp, createRateLimiter } from '@/lib/server/rateLimit';

// Fixed team inbox — the /contact page has no other notion of "who receives this".
const CONTACT_INBOX = 'info@remnus.com';

const MAX_NAME_LEN = 120;
const MAX_MESSAGE_LEN = 5000;
// A bot that fills + submits the form faster than this is almost certainly scripted.
const MIN_FILL_MS = 2500;

// Per-IP submission cap, in memory (src/lib/server/rateLimit.ts) — resets on
// redeploy/cold start, an acceptable trade-off for a low-volume marketing form.
const submissionLimiter = createRateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ContactFormInput {
  name: string;
  email: string;
  message: string;
  /** Honeypot — a hidden field real visitors never see or fill. Non-empty ⇒ bot. */
  company?: string;
  /** `Date.now()` captured when the form mounted, used for the fill-time check. */
  startedAt: number;
}

export type ContactFormResult = { ok: true } | { ok: false; error: string };

/**
 * Sends a /contact page message to the team inbox, reply-to set to the
 * visitor's own address. Spam signals (honeypot, too-fast submit) fail soft —
 * report success without sending, so a bot never learns what tripped it.
 */
export async function submitContactForm(input: ContactFormInput): Promise<ContactFormResult> {
  const t = await getTranslations('Errors');

  const name = input.name.trim().slice(0, MAX_NAME_LEN);
  const email = input.email.trim().slice(0, 254);
  const message = input.message.trim().slice(0, MAX_MESSAGE_LEN);

  if (!name || !email || !message) return { ok: false, error: t('contactFormMissingFields') };
  if (!EMAIL_RE.test(email)) return { ok: false, error: t('contactFormInvalidEmail') };

  if (input.company) return { ok: true };
  if (!Number.isFinite(input.startedAt) || Date.now() - input.startedAt < MIN_FILL_MS) return { ok: true };

  const ip = clientIp(await headers());
  if (!submissionLimiter.allow(ip)) return { ok: false, error: t('contactFormRateLimited') };

  const { subject, html } = contactFormEmail(name, email, message);
  const result = await sendEmail({
    to: CONTACT_INBOX,
    userId: null,
    kind: 'contact',
    subject,
    html,
    replyTo: email,
  });

  if (!result.ok) return { ok: false, error: t('contactFormSendFailed') };
  return { ok: true };
}
