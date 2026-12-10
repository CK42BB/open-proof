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
import { overviewRoutes } from './modules/admin/overview.js';
import { adminRoutes } from './modules/admin/routes.js';
import { resolveAuth } from './modules/auth/sessions.js';
import { guestCookieName, resolveGuest } from './modules/sharing/sessions.js';
import { authRoutes } from './modules/auth/routes.js';
import { userRoutes } from './modules/users/routes.js';
import { startScheduler } from './jobs/scheduler.js';
import { createStorage } from './modules/files/storage.js';
import { projectRoutes } from './modules/projects/routes.js';
import { proofRoutes } from './modules/proofs/routes.js';
import { RenderQueue } from './modules/render/queue.js';
import { reviewRoutes } from './modules/review/routes.js';
import { autoCarryForward } from './modules/review/service.js';
import { uploadRoutes } from './modules/uploads/routes.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { tokenRoutes } from './modules/integrations/tokens.js';
import { webhookRoutes } from './modules/integrations/webhooks.js';
import { chatSlashRoutes } from './modules/integrations/slash.js';
import { importRoutes } from './modules/import/routes.js';
import { sharingRoutes } from './modules/sharing/routes.js';
import { workflowRoutes } from './modules/workflow/routes.js';
import { mediaRoutes } from './modules/media/routes.js';
import { certificateRoutes } from './modules/certificates/routes.js';
import { labelRoutes } from './modules/labels/routes.js';
import { searchRoutes } from './modules/search/routes.js';
import { templateRoutes } from './modules/templates/routes.js';
import { versionReady } from './modules/workflow/service.js';
import { createRequire } from 'node:module';
import { Tasks } from './lib/tasks.js';
import { metricsText } from './lib/metrics.js';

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
  // pdf.js compiles its image decoders from WebAssembly; no JavaScript eval is allowed.
  "script-src 'self' 'wasm-unsafe-eval'",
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
  opts: { scheduler?: boolean; logger?: boolean; renders?: boolean } = {},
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

  const ctx = {
    config,
    handle,
    db: handle.db,
    dialect: handle.dialect,
    hub: new Hub(),
    settings,
    log: app.log,
    routeDocs: [],
    storage: createStorage(config),
    tasks: new Tasks(app.log),
  } as unknown as Ctx;
  ctx.renders = new RenderQueue(ctx);
  ctx.renders.onReady((versionId) => autoCarryForward(ctx, versionId));
  ctx.renders.onReady((versionId) => versionReady(ctx, versionId));

  if (config.secretGenerated && config.production) {
    app.log.warn(
      `No ${product.envPrefix}SECRET set; using a generated one stored in the data directory. Back up that directory, or set the variable.`,
    );
  }

  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });
  await app.register(rateLimit, {
    global: true,
    max: config.rateLimitPerMinute,
    timeWindow: '1 minute',
    // Some transports (injected test requests, unix sockets) have no client IP.
    keyGenerator: (req) => req.ip ?? req.socket?.remoteAddress ?? 'unknown',
  });

  app.decorateRequest('auth', null);
  app.decorateRequest('guest', null);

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

  // Off unless the operator turns it on; a plain 404 then, not the web app.
  app.get('/metrics', { config: { rateLimit: false } }, async (req, reply) => {
    if (!config.metrics) return reply.code(404).send({ error: 'not_found' });
    const token = config.metrics.token;
    if (token && req.headers.authorization !== `Bearer ${token}`)
      return reply.code(401).send({ error: 'unauthorized' });
    reply.header('Content-Type', 'text/plain; version=0.0.4');
    return metricsText(ctx);
  });

  await app.register(
    async (api) => {
      // Authenticate every API request, and require the CSRF header for cookie sessions.
      api.addHook('onRequest', async (req, reply) => {
        const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
        const usesCookie =
          !req.headers.authorization &&
          (!!req.cookies?.[product.sessionCookie] || !!req.cookies?.[guestCookieName(ctx)]);
        if (unsafe && usesCookie && req.headers[CSRF_HEADER] !== '1') {
          return reply
            .code(403)
            .send({ error: 'csrf', message: `Missing ${product.csrfHeader} header` });
        }
        req.auth = await resolveAuth(ctx, req);
        // A signed-in user always acts as themselves; a guest session only counts without one.
        if (!req.auth) req.guest = await resolveGuest(ctx, req);
      });
      authRoutes(api, ctx);
      userRoutes(api, ctx);
      adminRoutes(api, ctx);
      overviewRoutes(api, ctx);
      gatewayRoutes(api, ctx);
      projectRoutes(api, ctx);
      proofRoutes(api, ctx);
      uploadRoutes(api, ctx);
      reviewRoutes(api, ctx);
      workflowRoutes(api, ctx);
      mediaRoutes(api, ctx);
      templateRoutes(api, ctx);
      labelRoutes(api, ctx);
      searchRoutes(api, ctx);
      certificateRoutes(api, ctx);
      sharingRoutes(api, ctx);
      notificationRoutes(api, ctx);
      tokenRoutes(api, ctx);
      webhookRoutes(api, ctx);
      chatSlashRoutes(api, ctx);
      importRoutes(api, ctx);
      const spec = buildOpenApi(ctx.routeDocs, config.publicUrl);
      api.get('/openapi.json', async () => spec);
      api.all('/*', async (_req, reply) =>
        reply.code(404).send({ error: 'not_found', message: 'Unknown API route' }),
      );
    },
    { prefix: '/api/v1' },
  );

  // pdf.js support files (fonts, character maps, decoders) from the same pdf.js release the
  // server renders with, so the viewer and the server-side thumbnails always match.
  const pdfjsRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  await app.register(fastifyStatic, {
    root: pdfjsRoot,
    prefix: '/pdfjs/',
    decorateReply: false,
    index: false,
    allowedPath: (p) => /^\/(cmaps|standard_fonts|wasm|iccs)\/[\w.-]+$/.test(p),
    setHeaders: (reply) => void reply.header('Cache-Control', 'public, max-age=86400'),
  });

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
  if (opts.renders !== false) await ctx.renders.start();

  return {
    app,
    ctx,
    async stop() {
      stopScheduler();
      await ctx.renders.stop();
      await ctx.tasks.idle();
      ctx.hub.closeAll();
      await app.close();
      await handle.close();
    },
  };
}
