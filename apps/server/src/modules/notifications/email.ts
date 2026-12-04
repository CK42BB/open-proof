// SPDX-License-Identifier: AGPL-3.0-only
// Outgoing email over SMTP (admin-configured). Every message has a plain-text body and a
// simple HTML body built from escaped text, and a footer saying how to turn it down.
// In development and tests, SMTP_URL=outbox: appends messages to <data>/outbox.jsonl instead.
// Adapted from Chat apps/server/src/modules/notifications/email.ts @ 7a59d48.
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { product } from '@opensuite/brand';
import type { Ctx } from '../../context.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let transport: any = null;
let transportUrl = '';

async function getTransport(ctx: Ctx) {
  if (!ctx.config.smtp) return null;
  if (!transport || transportUrl !== ctx.config.smtp.url) {
    const nodemailer = (await import('nodemailer')).default;
    transport = nodemailer.createTransport(ctx.config.smtp.url);
    transportUrl = ctx.config.smtp.url;
  }
  return transport;
}

export const emailConfigured = (ctx: Ctx) => !!ctx.config.smtp;

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface Mail {
  to: string;
  subject: string;
  /** Paragraphs of plain text. */
  lines: string[];
  /** The main link, shown as a button. */
  action?: { label: string; url: string };
  /** Small print under the message (how to turn these off, why you got it). */
  footer?: string;
}

export function renderMail(m: Mail) {
  const text = [
    ...m.lines,
    ...(m.action ? [`${m.action.label}: ${m.action.url}`] : []),
    ...(m.footer ? ['--', m.footer] : []),
  ].join('\n\n');
  // Inline styles only (mail clients ignore stylesheets). Neutral colors, system fonts.
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.5;color:#1c1c24">${m.lines
    .map((l) => `<p>${esc(l)}</p>`)
    .join('')}${
    m.action
      ? `<p><a href="${esc(m.action.url)}" style="display:inline-block;padding:10px 16px;border-radius:6px;background:#4a3aff;color:#ffffff;text-decoration:none">${esc(m.action.label)}</a></p>`
      : ''
  }${m.footer ? `<p style="color:#5b5b6b;font-size:12px">${esc(m.footer)}</p>` : ''}</body></html>`;
  return { text, html };
}

/** Send one message. Throws if email isn't configured or the server refuses it. */
export async function sendMail(ctx: Ctx, m: Mail) {
  if (!ctx.config.smtp) throw new Error('Email is not configured (set SMTP_URL)');
  const { text, html } = renderMail(m);
  const from = ctx.config.smtp.from;
  if (ctx.config.smtp.url.startsWith('outbox:')) {
    const line = JSON.stringify({
      at: new Date().toISOString(),
      from,
      to: m.to,
      subject: m.subject,
      text,
    });
    await appendFile(path.join(ctx.config.dataDir, 'outbox.jsonl'), line + '\n');
    return;
  }
  const t = await getTransport(ctx);
  await t.sendMail({
    from,
    to: m.to,
    subject: m.subject,
    text,
    html,
    headers: { 'X-Auto-Response-Suppress': 'All', 'Auto-Submitted': 'auto-generated' },
  });
}

/** Footer line naming the product and org, for every message. */
export const signature = (ctx: Ctx) => `Sent by ${product.name} for ${ctx.settings.get().name}.`;
