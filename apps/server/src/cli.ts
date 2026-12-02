#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Administration CLI (suite CLI family, SUITE-PLAN §6). Run `<cli> help` for usage.
// Shape ported from Chat apps/server/src/cli.ts @ 6faa2f5. backup/restore/export land in M4.
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { product } from '@opensuite/brand';
import {
  displayName as displayNameSchema,
  email as emailSchema,
  password as passwordSchema,
  VERSION,
} from '@opensuite/proof-shared';
import { envKey, loadConfig, type Config } from './config.js';
import { migrate, MIGRATIONS, openDatabase } from './db/index.js';
import { hashPassword, randomToken } from './lib/crypto.js';
import { nowIso } from './lib/time.js';
import { ulid } from './lib/ids.js';
import { makePdf } from './lib/pdf-writer.js';
import { runIsolated } from './modules/render/runner.js';

const HELP = `${product.name} ${VERSION} — administration CLI

Usage: ${product.cliName} <command> [options]

Commands:
  migrate                          Apply database migrations
  create-admin --email E [--name N] [--password P]
                                   Create an owner account (password generated if omitted)
  reset-password --email E [--password P]
                                   Set a new password and sign out every session
  doctor                           Check configuration, storage, database, renderers and optional services
  render --rebuild [--version ID]  Prepare previews again for every version (or one); renditions are a cache
  seed-demo [--password P]         Fill an EMPTY instance with a fictional agency and its clients to explore
  --version                        Print the version
`;

function fail(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function parse<T>(
  schema: {
    safeParse(v: unknown): {
      success: boolean;
      data?: T;
      error?: { issues: { message: string }[] };
    };
  },
  v: unknown,
  what: string,
): T {
  const r = schema.safeParse(v);
  if (!r.success) fail(`${what}: ${r.error?.issues[0]?.message ?? 'invalid'}`);
  return r.data as T;
}

function quietConfig(): Config {
  return loadConfig({ ...process.env, [envKey('LOG_LEVEL')]: 'warn' });
}

async function withDb<T>(fn: (h: Awaited<ReturnType<typeof openDatabase>>) => Promise<T>) {
  const handle = await openDatabase(quietConfig());
  try {
    await migrate(handle);
    return await fn(handle);
  } finally {
    await handle.close();
  }
}

type Check = { name: string; ok: boolean | 'warn'; detail: string };

async function doctor(): Promise<Check[]> {
  const checks: Check[] = [];
  let config: Config;
  try {
    config = quietConfig();
    checks.push({ name: 'Configuration', ok: true, detail: `public URL ${config.publicUrl}` });
  } catch (err) {
    checks.push({ name: 'Configuration', ok: false, detail: (err as Error).message });
    return checks;
  }
  if (config.production && config.secretGenerated)
    checks.push({
      name: 'Secret',
      ok: 'warn',
      detail: `generated and stored in the data directory; set ${envKey('SECRET')} or back up that directory`,
    });
  try {
    accessSync(config.dataDir, constants.W_OK);
    const dir = mkdtempSync(path.join(config.dataDir, '.doctor-'));
    writeFileSync(path.join(dir, 'probe'), 'ok');
    rmSync(dir, { recursive: true, force: true });
    checks.push({ name: 'Data directory', ok: true, detail: `${config.dataDir} is writable` });
  } catch (err) {
    checks.push({
      name: 'Data directory',
      ok: false,
      detail: `${config.dataDir}: ${(err as Error).message}`,
    });
  }
  try {
    const handle = await openDatabase(config);
    try {
      const done = await migrate(handle);
      checks.push({
        name: 'Database',
        ok: true,
        detail: `${config.database.kind}, ${Object.keys(MIGRATIONS).length} migrations (${done.length} applied now)`,
      });
    } finally {
      await handle.close();
    }
  } catch (err) {
    checks.push({ name: 'Database', ok: false, detail: (err as Error).message });
  }
  // Render a small SVG and a PDF in an isolated worker, as uploads are.
  for (const [renderer, file, bytes] of [
    [
      'svg',
      'probe.svg',
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48"/></svg>',
      ),
    ],
    ['pdf', 'probe.pdf', makePdf(1)],
  ] as const) {
    const dir = mkdtempSync(path.join(config.dataDir, '.doctor-'));
    const started = Date.now();
    try {
      writeFileSync(path.join(dir, file), bytes);
      await runIsolated(
        {
          renderer,
          format: renderer,
          src: path.join(dir, file),
          outDir: dir,
          limits: { maxInputMp: config.render.maxInputMp, maxPdfPages: config.render.maxPdfPages },
        },
        { timeoutS: Math.min(config.render.timeoutS, 60), memoryMb: config.render.memoryMb },
        () => {},
      );
      checks.push({
        name: `Renderer (${renderer.toUpperCase()})`,
        ok: true,
        detail: `prepared a test file in ${Date.now() - started} ms in an isolated worker`,
      });
    } catch (err) {
      checks.push({
        name: `Renderer (${renderer.toUpperCase()})`,
        ok: false,
        detail: `${(err as { code?: string }).code ?? (err as Error).message}`,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  checks.push({
    name: 'Content origin',
    ok: config.contentUrl ? true : 'warn',
    detail: config.contentUrl
      ? `${config.contentUrl} (separate from the app origin)`
      : `not set; HTML5 banner review stays off until ${envKey('CONTENT_URL')} is configured`,
  });
  checks.push({
    name: 'Email (SMTP)',
    ok: config.smtp ? true : 'warn',
    detail: config.smtp ? 'configured' : 'not set; reviewers won’t get email invitations',
  });
  if (config.oidc) {
    try {
      const res = await fetch(`${config.oidc.issuer}/.well-known/openid-configuration`, {
        signal: AbortSignal.timeout(10_000),
      });
      checks.push({
        name: 'Single sign-on',
        ok: res.ok,
        detail: res.ok ? config.oidc.issuer : `discovery returned HTTP ${res.status}`,
      });
    } catch (err) {
      checks.push({ name: 'Single sign-on', ok: false, detail: (err as Error).message });
    }
  }
  return checks;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      password: { type: 'string' },
      rebuild: { type: 'boolean' },
      version: { type: 'string' },
    },
    allowPositionals: true,
  });

  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return;
    case '--version':
    case 'version':
      console.log(VERSION);
      return;

    case 'migrate': {
      const handle = await openDatabase(quietConfig());
      try {
        const done = await migrate(handle);
        console.log(done.length ? `Applied: ${done.join(', ')}` : 'Database is up to date.');
      } finally {
        await handle.close();
      }
      return;
    }

    case 'create-admin': {
      const email = parse<string>(emailSchema, values.email, '--email');
      const name = parse<string>(displayNameSchema, values.name ?? email.split('@')[0], '--name');
      const generated = !values.password;
      const pw = parse<string>(passwordSchema, values.password ?? randomToken(12), '--password');
      await withDb(async ({ db }) => {
        if (await db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst())
          fail(`${email} already has an account. Use reset-password instead.`);
        await db
          .insertInto('users')
          .values({
            id: ulid(),
            email,
            display_name: name,
            role: 'owner',
            avatar_file_id: null,
            timezone: 'UTC',
            password_hash: await hashPassword(pw),
            totp_secret: null,
            totp_enabled: 0,
            recovery_codes: null,
            preferences: '{}',
            bot_owner_id: null,
            deactivated_at: null,
            last_seen_at: null,
            created_at: nowIso(),
          })
          .execute();
        // A CLI-created owner completes setup, so the web wizard doesn't appear.
        await db
          .insertInto('org_settings')
          .values({ key: 'setupComplete', value: 'true' })
          .onConflict((oc) => oc.column('key').doUpdateSet({ value: 'true' }))
          .execute();
      });
      console.log(
        `Created owner ${email}.${generated ? `\nPassword: ${pw}\nChange it after signing in.` : ''}`,
      );
      return;
    }

    case 'reset-password': {
      const email = parse<string>(emailSchema, values.email, '--email');
      const generated = !values.password;
      const pw = parse<string>(passwordSchema, values.password ?? randomToken(12), '--password');
      await withDb(async ({ db }) => {
        const user = await db
          .selectFrom('users')
          .select('id')
          .where('email', '=', email)
          .executeTakeFirst();
        if (!user) fail(`No account for ${email}.`);
        await db
          .updateTable('users')
          .set({ password_hash: await hashPassword(pw) })
          .where('id', '=', user.id)
          .execute();
        await db.deleteFrom('sessions').where('user_id', '=', user.id).execute();
      });
      console.log(`Password reset for ${email}.${generated ? `\nNew password: ${pw}` : ''}`);
      return;
    }

    case 'render': {
      if (!values.rebuild) fail(`Use "${product.cliName} render --rebuild [--version ID]".`);
      const { buildApp } = await import('./app.js');
      const built = await buildApp(quietConfig(), {
        scheduler: false,
        logger: false,
        renders: false,
      });
      try {
        const ctx = built.ctx;
        let q = ctx.db.selectFrom('proof_versions').select(['id', 'number', 'original_name']);
        if (values.version) q = q.where('id', '=', values.version);
        const versions = await q.execute();
        if (!versions.length)
          fail(values.version ? 'No version with that id.' : 'There are no versions yet.');
        for (const v of versions) {
          await ctx.db
            .updateTable('proof_versions')
            .set({ render_status: 'queued', render_error_code: null, render_error_detail: null })
            .where('id', '=', v.id)
            .execute();
          await ctx.renders.enqueue(v.id);
        }
        console.log(`Preparing ${versions.length} version(s)…`);
        await ctx.renders.start();
        await ctx.renders.idle(24 * 3600_000, { includeDelayed: true });
        const rows = await ctx.db
          .selectFrom('proof_versions')
          .select(['render_status', 'render_error_code'])
          .where(
            'id',
            'in',
            versions.map((v) => v.id),
          )
          .execute();
        const failed = rows.filter((r) => r.render_status !== 'ready');
        console.log(`Done: ${rows.length - failed.length} ready, ${failed.length} failed.`);
        for (const f of failed) console.log(`  - ${f.render_error_code ?? f.render_status}`);
        process.exitCode = failed.length ? 1 : 0;
      } finally {
        await built.stop();
      }
      break;
    }
    case 'seed-demo': {
      const { buildApp } = await import('./app.js');
      const { seedDemo } = await import('./demo/seed.js');
      const built = await buildApp(quietConfig(), { scheduler: false, logger: false });
      try {
        const password =
          values.password ??
          `${randomToken(6)}-${randomToken(6)}`.replace(/[^A-Za-z0-9-]/g, 'x').toLowerCase();
        const r = await seedDemo(built, { password });
        console.log(
          `Demo studio "Harrow & Pine Studio" created: ${r.people} people, ${r.projects} projects, ${r.proofs} proofs.`,
        );
        console.log(`Sign in as ${r.email} with password: ${r.password}`);
        console.log(
          '(Every demo account uses this password: theo@, ines@, sam@, lena@harrowpine.example.)',
        );
      } catch (err) {
        fail((err as Error).message);
      } finally {
        await built.stop();
      }
      break;
    }
    case 'doctor': {
      const checks = await doctor();
      for (const c of checks) {
        const mark = c.ok === true ? 'ok  ' : c.ok === 'warn' ? 'warn' : 'FAIL';
        console.log(`[${mark}] ${c.name}: ${c.detail}`);
      }
      if (checks.some((c) => c.ok === false)) process.exit(1);
      return;
    }

    default:
      fail(`Unknown command "${cmd}". Run "${product.cliName} help".`);
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
