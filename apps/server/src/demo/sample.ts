// SPDX-License-Identifier: AGPL-3.0-only
// The sample project (PRD B-2): offered by the setup wizard, so a new workspace shows every part
// of a review on day one. A three-version banner, a four-page PDF and a 20-second clip, with
// comments from a sample client (a guest, so no seat is used and the guest view is real) and a
// decision on the banner. Everything goes through the public API in process, as the owner and
// as the guest, with short-lived sessions deleted at the end. The sample client's address is
// `.invalid` (RFC 2606), so no email is ever sent to it.
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { product } from '@opensuite/brand';
import type { Ctx } from '../context.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { ulid } from '../lib/ids.js';
import { HOUR, isoIn, nowIso } from '../lib/time.js';
import { upsertGuest } from '../modules/sharing/service.js';
import { guestCookieName } from '../modules/sharing/sessions.js';
import { banner, brochurePdf } from './sample-art.js';
import { Session } from './session.js';

export const SAMPLE_GUEST = { email: 'riley@sample-client.invalid', name: 'Riley Shaw' };
export const SAMPLE_PROJECT_NAME = 'Sample project';

const asset = (name: string) => readFileSync(new URL(`../../assets/${name}`, import.meta.url));

/** The clip's facts, as a browser would read them (scripts/sample-clip/make.mjs made it). */
const CLIP = {
  durationMs: 20_000,
  hasVideo: true,
  hasAudio: false,
  width: 640,
  height: 360,
  fpsNum: 24,
  fpsDen: 1,
  frameCount: 480,
  videoCodec: 'vp09',
  audioCodec: null,
};

async function ownerSession(app: FastifyInstance, ctx: Ctx, userId: string) {
  const token = randomToken();
  const id = ulid();
  await ctx.db
    .insertInto('sessions')
    .values({
      id,
      user_id: userId,
      token_hash: sha256(token),
      user_agent: 'sample project',
      ip: '127.0.0.1',
      created_at: nowIso(),
      last_seen_at: nowIso(),
      expires_at: isoIn(HOUR),
    })
    .execute();
  return { id, s: new Session(app, '127.0.0.1', `${product.sessionCookie}=${token}`) };
}

async function guestSession(app: FastifyInstance, ctx: Ctx, guestId: string) {
  const token = randomToken();
  const id = ulid();
  const now = nowIso();
  await ctx.db
    .insertInto('guest_sessions')
    .values({
      id,
      guest_id: guestId,
      share_link_id: null,
      token_hash: sha256(token),
      ip: '127.0.0.1',
      user_agent: 'sample project',
      verified_at: now,
      created_at: now,
      last_seen_at: now,
      expires_at: isoIn(HOUR),
      hard_expires_at: isoIn(HOUR),
    })
    .execute();
  return { id, s: new Session(app, '127.0.0.1', `${guestCookieName(ctx)}=${token}`) };
}

/** Create the sample project for the owner. Returns its id and the banner's proof id. */
export async function seedSampleProject(app: FastifyInstance, ctx: Ctx, ownerId: string) {
  const owner = await ownerSession(app, ctx, ownerId);
  let guest: Awaited<ReturnType<typeof guestSession>> | null = null;
  try {
    const me = owner.s;
    const project = await me.post<{ id: string }>('/projects', {
      name: SAMPLE_PROJECT_NAME,
      description:
        'A place to try things out: comment, compare versions, send for review. Delete it whenever you like.',
    });
    const up = (filename: string, bytes: Buffer, extra: Record<string, string> = {}) =>
      me.upload(
        extra.proofId ? { filename, ...extra } : { filename, projectId: project.id },
        bytes,
      );

    const v1 = await up('Sourdough Saturdays banner.png', await banner(1));
    const brochure = await up('Bakery brochure.pdf', await brochurePdf());
    const clip = await up('Bakery teaser.webm', asset('sample-clip.webm'));
    await ctx.renders.idle(10 * 60_000, { includeDelayed: true });

    // The clip's previews, as the first browser to open it would make them.
    const rev = ulid();
    const put = (name: string, type: string) =>
      me.req(
        'PUT',
        `/versions/${clip.versionId}/derivatives/${rev}/${name}`,
        asset(`sample-clip-${name}`),
        { 'content-type': type },
      );
    await put('poster.jpg', 'image/jpeg');
    await put('sprite-0.jpg', 'image/jpeg');
    await me.post(`/versions/${clip.versionId}/derivatives`, {
      rev,
      media: CLIP,
      poster: true,
      imageFormat: 'jpg',
      spriteCount: 1,
      peaks: false,
    });

    // The sample client reviews: a guest invited by email (never sent: `.invalid`).
    await me.post(`/proofs/${v1.proofId}/review`, {
      reviewers: [{ email: SAMPLE_GUEST.email, name: SAMPLE_GUEST.name, role: 'decision_maker' }],
      rule: 'decision_maker',
      message: 'First draft of the weekend banner. Comment anywhere on it.',
    });
    for (const p of [brochure.proofId, clip.proofId])
      await me.post(`/proofs/${p}/review`, {
        reviewers: [{ email: SAMPLE_GUEST.email, name: SAMPLE_GUEST.name }],
        message: 'For your notes, no decision needed yet.',
      });
    const g = await upsertGuest(ctx, SAMPLE_GUEST.email, SAMPLE_GUEST.name);
    guest = await guestSession(app, ctx, g.id);
    const riley = guest.s;

    const thread = (s: Session, versionId: string, body: Record<string, unknown>) =>
      s.post<{ id: string; rootId: string }>(`/versions/${versionId}/threads`, body);
    const reply = (s: Session, threadId: string, body: string) =>
      s.post(`/threads/${threadId}/comments`, { body });

    // Banner v1: two comments from the client, one internal note from you.
    const headline = await thread(riley, v1.versionId, {
      shape: { type: 'rect', a: { x: 0.04, y: 0.31 }, b: { x: 0.6, y: 0.44 } },
      color: 1,
      body: 'Could the headline be bigger? It’s hard to read on a phone.',
    });
    await reply(me, headline.id, 'Yes, bigger in the next version.');
    const price = await thread(riley, v1.versionId, {
      at: { x: 0.33, y: 0.52 },
      color: 2,
      body: 'The price is £4.50 now, not £4.00.',
    });
    await thread(me, v1.versionId, {
      at: { x: 0.75, y: 0.7 },
      color: 7,
      visibility: 'internal',
      body: 'Internal notes like this one are never shown to guests.',
    });

    // v2 answers both; open comments follow it, and you resolve them there.
    const v2 = await up('Sourdough Saturdays banner v2.png', await banner(2), {
      proofId: v1.proofId,
      note: 'Bigger headline, price fixed.',
    });
    await ctx.renders.idle(10 * 60_000, { includeDelayed: true });
    const onV2 = await me.get<{ items: Array<{ id: string; rootId: string }> }>(
      `/versions/${v2.versionId}/threads`,
    );
    const placed = (rootId: string) => onV2.items.find((t) => t.rootId === rootId);
    for (const root of [headline.rootId, price.rootId]) {
      const t = placed(root);
      if (t) await me.patch(`/threads/${t.id}`, { status: 'resolved' });
    }
    const green = await thread(riley, v2.versionId, {
      body: 'Much better. Could we try the green from the shop sign, and add a way to order?',
    });

    // v3, then the client approves it with a small change.
    const v3 = await up('Sourdough Saturdays banner v3.png', await banner(3), {
      proofId: v1.proofId,
      note: 'Shop-sign green and an “Order ahead” button.',
    });
    await ctx.renders.idle(10 * 60_000, { includeDelayed: true });
    const onV3 = await me.get<{ items: Array<{ id: string; rootId: string }> }>(
      `/versions/${v3.versionId}/threads`,
    );
    const g3 = onV3.items.find((t) => t.rootId === green.rootId);
    if (g3) {
      await reply(me, g3.id, 'Done in v3.');
      await me.patch(`/threads/${g3.id}`, { status: 'resolved' });
    }
    const review = await riley.get<{ openThreadCount: number }>(`/proofs/${v1.proofId}/review`);
    await riley.post(`/proofs/${v1.proofId}/decisions`, {
      versionId: v3.versionId,
      decision: 'approved_with_changes',
      note: 'Approved. Please make the button text a little larger before it goes live.',
      confirmOpenComments: review.openThreadCount,
    });

    // The brochure and the clip: comments on a page, a frame and a range of frames.
    await thread(riley, brochure.versionId, {
      page: 1,
      shape: { type: 'rect', a: { x: 0.08, y: 0.24 }, b: { x: 0.92, y: 0.5 } },
      color: 3,
      body: 'Can we add the price next to each loaf?',
    });
    await thread(me, brochure.versionId, {
      page: 0,
      at: { x: 0.5, y: 0.5 },
      color: 4,
      body: 'Use the page strip or Page Down to move between pages.',
    });
    await thread(riley, clip.versionId, {
      frames: { start: 120, end: 120 },
      at: { x: 0.35, y: 0.38 },
      color: 1,
      body: 'Hold this title a moment longer.',
    });
    await thread(riley, clip.versionId, {
      frames: { start: 360, end: 470 },
      color: 6,
      body: 'Love the ending. Can the address stay on screen until the last frame?',
    });

    return { projectId: project.id, bannerProofId: v1.proofId };
  } finally {
    await ctx.db.deleteFrom('sessions').where('id', '=', owner.id).execute();
    if (guest) await ctx.db.deleteFrom('guest_sessions').where('id', '=', guest.id).execute();
  }
}
