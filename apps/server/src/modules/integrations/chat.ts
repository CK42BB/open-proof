// SPDX-License-Identifier: AGPL-3.0-only
// Posts to an OpenChat channel through its incoming webhook (PRD §11). The URL is set per project
// by an org admin and stored encrypted; nothing is sent unless one is configured. Links are
// canonical proof URLs, so Chat readers still need access in this product to open them.
import { product } from '@opensuite/brand';
import type { Ctx } from '../../context.js';
import { decryptAtRest } from '../../lib/crypto.js';
import { safePostJson } from '../../lib/safe-fetch.js';

export async function postToChat(ctx: Ctx, projectId: string, text: string) {
  const p = await ctx.db
    .selectFrom('projects')
    .select('chat_webhook_url_enc')
    .where('id', '=', projectId)
    .executeTakeFirst();
  if (!p?.chat_webhook_url_enc) return;
  const url = decryptAtRest(ctx.config.secret, p.chat_webhook_url_enc);
  if (!url) {
    ctx.log.warn({ projectId }, 'Chat webhook URL could not be decrypted (secret changed?)');
    return;
  }
  ctx.tasks.run('chat-post', async () => {
    // Admin-configured endpoint, through the SSRF guard (private addresses only for hosts the
    // operator listed in OPROOF_OUTBOUND_PRIVATE_HOSTS). No redirects, 5 s limit.
    const status = await safePostJson(
      url,
      { text, username: product.name },
      {
        allowPrivateHosts: ctx.config.outboundPrivateHosts,
        userAgent: `${product.name}/1.0`,
      },
    );
    if (status >= 400) ctx.log.warn({ status, projectId }, 'Chat webhook post was refused');
  });
}
