// SPDX-License-Identifier: AGPL-3.0-only
// Environment configuration, validated at boot (env-first, Zod, fail-fast).
// Adapted from Chat apps/server/src/config.ts @ 6faa2f5. Product variables are read through the
// brand env prefix (`brand.products.proof.envPrefix`), so a rename never touches this file.
// Shared suite variables (DATABASE_URL, S3_*, SMTP_*, OIDC_*) are unprefixed (SUITE-PLAN §6).
// Reference: docs/admin-guide.md#configuration.
import { createECDH, randomBytes } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { product } from '@opensuite/brand';

/** The full name of a product-scoped variable, e.g. envKey('DATA_DIR'). */
export const envKey = (name: string) => `${product.envPrefix}${name}`;

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1' || v === 'yes');
const list = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
const opt = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));
const url = (what: string) =>
  opt.refine((v) => v === undefined || /^https?:\/\/[^\s/]+/.test(v), {
    message: `must be an absolute http(s) URL, e.g. https://${what}.example.com`,
  });

/** Product-scoped variables, named without the prefix. */
const ProductEnv = z.object({
  PUBLIC_URL: url('proof'),
  DATA_DIR: z.string().default('./data'),
  SECRET: opt,
  SOURCE_URL: z.string().default(product.sourceUrl),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(5120),
  /** General requests per minute per client address (sign-in and other sensitive routes keep
   *  their own, stricter limits). */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(60).max(1_000_000).default(600),
  TRUST_PROXY: bool,
  /** Host names that may resolve to private addresses for outbound posts (e.g. a local Chat). */
  OUTBOUND_PRIVATE_HOSTS: list,
  /** Web Push sends through browser vendors' push services: on only when an operator says so. */
  WEB_PUSH: bool,
  /** Prometheus /metrics (off by default); with a token, scrapers send it as a bearer token. */
  METRICS: bool,
  METRICS_TOKEN: opt,
  WEB_DIR: opt,
  WEB_DIST: opt,
  /** Separate origin for user content (PRD §8.1). Required for HTML5 packages (F-10). */
  CONTENT_URL: url('content'),
  // Render limits (PRD §7 "Render isolation", ADR 0007).
  RENDER_CONCURRENCY: z.coerce.number().int().min(1).max(64).optional(),
  RENDER_TIMEOUT_S: z.coerce.number().int().min(5).max(3600).default(120),
  RENDER_MEMORY_MB: z.coerce.number().int().min(128).max(65536).default(1024),
  MAX_INPUT_MP: z.coerce.number().int().min(1).max(10000).default(268),
  MAX_PDF_PAGES: z.coerce.number().int().min(1).max(10000).default(500),
  // Optional, admin-supplied ffmpeg (ADR 0008). Never bundled in the default image.
  FFMPEG_PATH: opt,
  /** Defaults to `ffprobe` next to FFMPEG_PATH. */
  FFPROBE_PATH: opt,
  /** Make a VP9/Opus WebM proxy for every video, not only ones browsers can't play. */
  ALWAYS_PROXY: bool,
  /** Wall-clock limit for one video or audio job (transcoding takes longer than images). */
  MEDIA_TIMEOUT_S: z.coerce.number().int().min(30).max(86400).default(3600),
});

/** Shared suite variables and process settings. */
const SharedEnv = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(product.port),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: opt,
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  S3_ENDPOINT: opt,
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: opt,
  S3_ACCESS_KEY_ID: opt,
  S3_SECRET_ACCESS_KEY: opt,
  S3_FORCE_PATH_STYLE: bool,

  SMTP_URL: opt,
  SMTP_FROM: opt,

  VAPID_PUBLIC_KEY: opt,
  VAPID_PRIVATE_KEY: opt,
  VAPID_SUBJECT: opt,

  OIDC_ISSUER: url('idp'),
  OIDC_CLIENT_ID: opt,
  OIDC_CLIENT_SECRET: opt,
  OIDC_BUTTON_LABEL: z.string().default('Sign in with SSO'),
  OIDC_AUTO_CREATE: z
    .string()
    .optional()
    .transform((v) => v !== 'false' && v !== '0'),
  OIDC_ALLOWED_DOMAINS: list,
});

export type ProductEnvVars = z.infer<typeof ProductEnv>;
export type SharedEnvVars = z.infer<typeof SharedEnv>;

export interface Config {
  production: boolean;
  port: number;
  host: string;
  publicUrl: string;
  secureCookies: boolean;
  dataDir: string;
  database: { kind: 'sqlite'; file: string } | { kind: 'postgres'; url: string; poolMax: number };
  secret: string;
  /** True when the secret was generated and persisted because none was configured. */
  secretGenerated: boolean;
  sourceUrl: string;
  logLevel: string;
  maxUploadMb: number;
  rateLimitPerMinute: number;
  trustProxy: boolean;
  outboundPrivateHosts: string[];
  webPush: boolean;
  metrics: null | { token: string | null };
  webDir: string | null;
  contentUrl: string | null;
  /** Finished files (originals and renditions) when S3 isn't configured. */
  filesDir: string;
  /** Resumable uploads in progress. Always local, even with S3. */
  uploadsDir: string;
  render: {
    concurrency: number;
    timeoutS: number;
    memoryMb: number;
    maxInputMp: number;
    maxPdfPages: number;
  };
  /** Present only when an admin configured ffmpeg. */
  ffmpeg: null | { ffmpeg: string; ffprobe: string; alwaysProxy: boolean; timeoutS: number };
  s3: null | {
    endpoint?: string;
    region: string;
    bucket: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    forcePathStyle: boolean;
  };
  smtp: null | { url: string; from: string };
  /** Web Push keys: from the environment, or generated once and kept in the data directory. */
  vapid: { publicKey: string; privateKey: string; subject: string };
  oidc: null | {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    label: string;
    autoCreate: boolean;
    allowedDomains: string[];
  };
}

/** Generate a P-256 VAPID key pair (base64url, uncompressed public key) without external deps. */
export function generateVapidKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: ecdh.getPrivateKey().toString('base64url'),
  };
}

/** Read a value persisted in the data dir, or create it once. */
function persisted(dataDir: string, name: string, make: () => string): string {
  const file = path.join(dataDir, name);
  try {
    // Create it exclusively, so two processes starting at once can't both write a value.
    const v = make();
    writeFileSync(file, v + '\n', { mode: 0o600, flag: 'wx' });
    return v;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    return readFileSync(file, 'utf8').trim();
  }
}

function fail(issues: z.ZodError['issues'], scope: 'product' | 'shared'): never {
  const lines = issues.map((i) => {
    const name = String(i.path[0] ?? '');
    return `  - ${scope === 'product' ? envKey(name) : name}: ${i.message}`;
  });
  throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
}

/** Pick the product-scoped variables out of an environment, without their prefix. */
function scoped(source: NodeJS.ProcessEnv) {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(source)) {
    if (k.startsWith(product.envPrefix)) out[k.slice(product.envPrefix.length)] = v;
  }
  return out;
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const p = ProductEnv.safeParse(scoped(source));
  if (!p.success) fail(p.error.issues, 'product');
  const s = SharedEnv.safeParse(source);
  if (!s.success) fail(s.error.issues, 'shared');
  const pe = p.data;
  const se = s.data;

  const production = se.NODE_ENV === 'production';
  const dataDir = path.resolve(pe.DATA_DIR);
  mkdirSync(dataDir, { recursive: true });

  const publicUrl = (pe.PUBLIC_URL ?? `http://localhost:${se.PORT}`).replace(/\/+$/, '');
  if (production && !pe.PUBLIC_URL) {
    throw new Error(
      `Invalid configuration:\n  - ${envKey('PUBLIC_URL')}: required in production, e.g. https://proof.example.com`,
    );
  }
  const contentUrl = pe.CONTENT_URL?.replace(/\/+$/, '') ?? null;
  if (contentUrl && new URL(contentUrl).origin === new URL(publicUrl).origin) {
    throw new Error(
      `Invalid configuration:\n  - ${envKey('CONTENT_URL')}: must be a different origin from ${envKey('PUBLIC_URL')}, e.g. https://content.example.com`,
    );
  }

  if (production && se.SMTP_URL?.startsWith('outbox:')) {
    throw new Error(
      'Invalid configuration:\n  - SMTP_URL: "outbox:" only writes mail to a file for development and tests. Set an smtp:// or smtps:// URL.',
    );
  }

  const dbUrl = se.DATABASE_URL;
  const database: Config['database'] =
    dbUrl && /^postgres(ql)?:\/\//.test(dbUrl)
      ? { kind: 'postgres', url: dbUrl, poolMax: se.DATABASE_POOL_MAX }
      : {
          kind: 'sqlite',
          file: dbUrl
            ? dbUrl.replace(/^sqlite:(\/\/)?/, '')
            : path.join(dataDir, `${product.code}.db`),
        };

  const secretGenerated = !pe.SECRET;
  const secret =
    pe.SECRET ?? persisted(dataDir, 'secret.key', () => randomBytes(32).toString('base64url'));
  if (secret.length < 32) {
    throw new Error(
      `Invalid configuration:\n  - ${envKey('SECRET')}: must be at least 32 characters. Generate one with: openssl rand -base64 32`,
    );
  }

  const webDirCandidates = [
    pe.WEB_DIST,
    pe.WEB_DIR,
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../web/dist'),
  ].filter(Boolean) as string[];
  const webDir = webDirCandidates.find((d) => existsSync(path.join(d, 'index.html'))) ?? null;

  return {
    production,
    port: se.PORT,
    host: se.HOST,
    publicUrl,
    secureCookies: publicUrl.startsWith('https://'),
    dataDir,
    database,
    secret,
    secretGenerated,
    sourceUrl: pe.SOURCE_URL,
    logLevel: pe.LOG_LEVEL,
    maxUploadMb: pe.MAX_UPLOAD_MB,
    rateLimitPerMinute: pe.RATE_LIMIT_PER_MINUTE,
    trustProxy: pe.TRUST_PROXY,
    outboundPrivateHosts: pe.OUTBOUND_PRIVATE_HOSTS.map((h) => h.toLowerCase()),
    webPush: pe.WEB_PUSH,
    metrics: pe.METRICS ? { token: pe.METRICS_TOKEN ?? null } : null,
    webDir,
    contentUrl,
    filesDir: path.join(dataDir, 'files'),
    uploadsDir: path.join(dataDir, 'uploads'),
    render: {
      concurrency: pe.RENDER_CONCURRENCY ?? Math.max(1, availableParallelism() - 1),
      timeoutS: pe.RENDER_TIMEOUT_S,
      memoryMb: pe.RENDER_MEMORY_MB,
      maxInputMp: pe.MAX_INPUT_MP,
      maxPdfPages: pe.MAX_PDF_PAGES,
    },
    ffmpeg: pe.FFMPEG_PATH
      ? {
          ffmpeg: pe.FFMPEG_PATH,
          ffprobe:
            pe.FFPROBE_PATH ??
            path.join(
              path.dirname(pe.FFMPEG_PATH),
              path.basename(pe.FFMPEG_PATH).replace(/ffmpeg/, 'ffprobe'),
            ),
          alwaysProxy: pe.ALWAYS_PROXY,
          timeoutS: pe.MEDIA_TIMEOUT_S,
        }
      : null,
    s3: se.S3_BUCKET
      ? {
          endpoint: se.S3_ENDPOINT,
          region: se.S3_REGION,
          bucket: se.S3_BUCKET,
          accessKeyId: se.S3_ACCESS_KEY_ID,
          secretAccessKey: se.S3_SECRET_ACCESS_KEY,
          forcePathStyle: se.S3_FORCE_PATH_STYLE,
        }
      : null,
    vapid: {
      ...(se.VAPID_PUBLIC_KEY && se.VAPID_PRIVATE_KEY
        ? { publicKey: se.VAPID_PUBLIC_KEY, privateKey: se.VAPID_PRIVATE_KEY }
        : (JSON.parse(
            persisted(dataDir, 'vapid.json', () => JSON.stringify(generateVapidKeys())),
          ) as { publicKey: string; privateKey: string })),
      // Push services want an https URL or a mailto: contact.
      subject:
        se.VAPID_SUBJECT ??
        (publicUrl.startsWith('https://')
          ? publicUrl
          : `mailto:admin@${new URL(publicUrl).hostname}`),
    },
    smtp: se.SMTP_URL
      ? {
          url: se.SMTP_URL,
          from: se.SMTP_FROM ?? `${product.name} <no-reply@${new URL(publicUrl).hostname}>`,
        }
      : null,
    oidc:
      se.OIDC_ISSUER && se.OIDC_CLIENT_ID
        ? {
            issuer: se.OIDC_ISSUER.replace(/\/+$/, ''),
            clientId: se.OIDC_CLIENT_ID,
            clientSecret: se.OIDC_CLIENT_SECRET,
            label: se.OIDC_BUTTON_LABEL,
            autoCreate: se.OIDC_AUTO_CREATE,
            allowedDomains: se.OIDC_ALLOWED_DOMAINS.map((d) => d.toLowerCase()),
          }
        : null,
  };
}
