// SPDX-License-Identifier: AGPL-3.0-only
// Builds the Fastify application. Used by index.ts (production), the CLI and tests.
// Adapted from Chat apps/server/src/app.ts @ 6faa2f5.
import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { product } from '@opensuite/brand';
import type { Config } from './config.js';
import type { Ctx } from './context.js';
import { migrate, openDatabase } from './db/index.js';
import { HttpError } from './lib/errors.js';
import { buildOpenApi } from './openapi.js';
import { Hub } from './realtime/hub.js';
import { gatewayRoutes } from './realtime/gateway.js';
import { SettingsStore } from './modules/admin/settings.js';
import { adminRoutes } from './modules/admin/routes.js';
import { resolveAuth } from './modules/auth/sessions.js';
import { authRoutes } from './modules/auth/routes.js';
import { userRoutes } from './modules/users/routes.js';
import { startScheduler } from './jobs/scheduler.js';

export interface BuiltApp {
  app: FastifyInstance;
  ctx: Ctx;
  stop(): Promise<void>;
}

/**
 * Strict CSP for the app origin. Proof makes no third-party calls, so nothing but 'self'
 * (plus data:/blob: for canvas-rendered previews) is allowed. User content that could
 * execute (HTML5 packages) is only ever served from OPROOF_CONTENT_URL, never here.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "font-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const CSRF_HEADER = product.csrfHeader.toLowerCase();

export async function buildApp(
  config: Config,
  opts: { scheduler?: boolean; logger?: boolean } = {},
): Promise<BuiltApp> {
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: config.logLevel,
            redact: [
              'req.headers.cookie',
              'req.headers.authorization',
              'res.headers["set-cookie"]',
            ],
          },
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
  });

  const handle = await openDatabase(config);
  await migrate(handle);
  const settings = new SettingsStore(handle.db, config.maxUploadMb);
  await settings.load();

  const ctx: Ctx = {
    config,
    handle,
    db: handle.db,
    dialect: handle.dialect,
    hub: new Hub(),
    settings,
    log: app.log,
    routeDocs: [],
  };

  if (config.secretGenerated && config.production) {
    app.log.warn(
      `No ${product.envPrefix}SECRET set; using a generated one stored in the data directory. Back up that directory, or set the variable.`,
    );
  }

  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    // Some transports (injected test requests, unix sockets) have no client IP.
    keyGenerator: (req) => req.ip ?? req.socket?.remoteAddress ?? 'unknown',
  });

  app.decorateRequest('auth', null);

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), display-capture=(), payment=()',
    );
    if (!reply.hasHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', CSP);
    if (config.secureCookies) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (req.url.startsWith('/api/') && !reply.hasHeader('Cache-Control'))
      reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply
        .code(err.statusCode)
        .send({ error: err.code, message: err.message, details: err.details });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    return reply.code(status).send({
      error: status === 429 ? 'rate_limited' : status >= 500 ? 'internal' : 'bad_request',
      message:
        status === 429
          ? 'Too many attempts. Wait a few minutes and try again.'
          : status >= 500
            ? 'Something went wrong on the server. Try again; if it keeps happening, ask your administrator to check the logs.'
            : (e.message ?? 'Bad request'),
    });
  });

  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await ctx.db.selectFrom('org_settings').select('key').limit(1).execute();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  await app.register(
    async (api) => {
      // Authenticate every API request, and require the CSRF header for cookie sessions.
      api.addHook('onRequest', async (req, reply) => {
        const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
        const usesCookie = !req.headers.authorization && !!req.cookies?.[product.sessionCookie];
        if (unsafe && usesCookie && req.headers[CSRF_HEADER] !== '1') {
          return reply
            .code(403)
            .send({ error: 'csrf', message: `Missing ${product.csrfHeader} header` });
        }
        req.auth = await resolveAuth(ctx, req);
      });
      authRoutes(api, ctx);
      userRoutes(api, ctx);
      adminRoutes(api, ctx);
      gatewayRoutes(api, ctx);
      const spec = buildOpenApi(ctx.routeDocs, config.publicUrl);
      api.get('/openapi.json', async () => spec);
      api.all('/*', async (_req, reply) =>
        reply.code(404).send({ error: 'not_found', message: 'Unknown API route' }),
      );
    },
    { prefix: '/api/v1' },
  );

  // Serve the built web client (single-page app) if present.
  if (config.webDir && existsSync(path.join(config.webDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      wildcard: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`))
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else res.header('Cache-Control', 'no-cache');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      // Unknown hashed assets must 404 (never the HTML shell), or caches would store HTML as JS.
      const isAsset = req.url.startsWith('/assets/') || /\.[a-z0-9]{2,5}(\?|$)/i.test(req.url);
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !isAsset) {
        reply.header('Cache-Control', 'no-cache');
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'not_found', message: 'Not found' });
    });
  } else {
    app.get('/', async (_req, reply) =>
      reply
        .type('text/html')
        .send(
          `<h1>${product.name} API is running</h1><p>The web client isn't built. Run <code>pnpm build</code>, or use <code>pnpm dev</code> and open http://localhost:5173.</p>`,
        ),
    );
  }

  const stopScheduler = opts.scheduler === false ? () => {} : startScheduler(ctx);

  return {
    app,
    ctx,
    async stop() {
      stopScheduler();
      ctx.hub.closeAll();
      await app.close();
      await handle.close();
    },
  };
}
