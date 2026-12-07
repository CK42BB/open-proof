// SPDX-License-Identifier: AGPL-3.0-only
// Search (PRD Q-3): one endpoint for the search page and the quick switcher.
import type { FastifyInstance } from 'fastify';
import { SearchQuery, type SearchHit } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { route } from '../../lib/route.js';
import { search } from './service.js';

export function searchRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/search',
    summary:
      'Search proof names and descriptions, comments (internal ones for internal people) and PDF text; best matches first',
    tags: ['proofs'],
    query: SearchQuery,
    rateLimit: { max: 120, timeWindow: '1 minute' },
    handler: async ({ query, user }): Promise<{ items: SearchHit[] }> => ({
      items: await search(ctx, user, query),
    }),
  });
}
