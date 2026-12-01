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

const HELP = `${product.name} ${VERSION} — administration CLI

Usage: ${product.cliName} <command> [options]

Commands:
  migrate                          Apply database migrations
  create-admin --email E [--name N] [--password P]
                                   Create an owner account (password generated if omitted)
  reset-password --email E [--password P]
                                   Set a new password and sign out every session
  doctor                           Check configuration, storage, database and optional services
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
