#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Administration CLI (suite CLI family, SUITE-PLAN §6). Run `<cli> help` for usage.
// Shape ported from Chat apps/server/src/cli.ts @ 6faa2f5. Proof adds render, seed-demo and,
// in M4, backup/restore (whole instance, modules/ops/backup.ts) and export/import (projects,
// portable, modules/ops/export.ts).
import { accessSync, constants, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
import { sql } from 'kysely';
import { migrate, MIGRATIONS, openDatabase } from './db/index.js';
import { hashPassword, randomToken } from './lib/crypto.js';
import { nowIso } from './lib/time.js';
import { ulid } from './lib/ids.js';
import { makePdf } from './lib/pdf-writer.js';
import { runIsolated } from './modules/render/runner.js';
import { createStorage } from './modules/files/storage.js';
import { clockCheck, contentOriginCheck, ffmpegCheck, type Check } from './lib/doctor.js';
import type { OpsEnv } from './modules/ops/backup.js';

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
  backup --out FILE [--no-renditions]
                                   Write the whole instance (database and files) to one .tar.gz;
                                   previews are left out with --no-renditions and prepared again
  restore FILE [--force]           Restore a backup into an EMPTY instance (--force erases this one first)
  export --out FILE [--project ID]...
                                   Export projects with originals and review history (no secrets)
  import FILE                      Import an export; unknown people become deactivated accounts
  import-folder DIR [--email ADMIN] [--project ID] [--yes]
                                   Import a folder on this server: top folders become projects,
                                   files named _v2, -r3 or _003 become versions. Shows the preview;
                                   --yes runs it (undo it later in Administration → Import)
  --version                        Print the version

Remote commands (talk to a running server with an API token; no data directory needed):
  upload FILE (--project ID [--folder ID] [--match-name NAME] | --proof ID) [--note TEXT]
         [--wait] [--json]         Upload a new proof, or a new version of a proof. With
                                   --match-name, a proof of that name in the project gets the
                                   version (a new proof otherwise). --wait waits for the preview.
  proofs list --project ID [--json]
                                   List a project's proofs
  Server and token: --url URL --token TOKEN, or ${product.envPrefix}URL and ${product.envPrefix}TOKEN.
  The token needs the "proofs:write" scope (upload) or "proofs:read" (list).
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

async function withOps<T>(fn: (env: OpsEnv) => Promise<T>, opts: { migrate?: boolean } = {}) {
  const config = quietConfig();
  const handle = await openDatabase(config);
  try {
    if (opts.migrate !== false) await migrate(handle);
    return await fn({ config, handle, storage: createStorage(config) });
  } finally {
    await handle.close();
  }
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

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
  checks.push(await storageCheck(config));
  checks.push(contentOriginCheck(config));
  checks.push(await smtpCheck(config));
  if (config.ffmpeg) checks.push(await ffmpegCheck(config.ffmpeg.ffmpeg));
  // Clock skew: compared with services the admin configured (no other outbound calls).
  const clocks: Array<{ source: string; at: number }> = [];
  if (config.database.kind === 'postgres') {
    try {
      const handle = await openDatabase(config);
      try {
        const r = await sql<{ now: Date | string }>`SELECT now() AS now`.execute(handle.db);
        clocks.push({ source: 'PostgreSQL', at: new Date(r.rows[0]!.now).getTime() });
      } finally {
        await handle.close();
      }
    } catch {
      /* reported by the database check */
    }
  }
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
      const date = res.headers.get('date');
      if (date) clocks.push({ source: 'the sign-on provider', at: Date.parse(date) });
    } catch (err) {
      checks.push({ name: 'Single sign-on', ok: false, detail: (err as Error).message });
    }
  }
  checks.push(clockCheck(clocks));
  return checks;
}

async function storageCheck(config: Config): Promise<Check> {
  const storage = createStorage(config);
  const key = `.doctor/${randomToken(8)}`;
  try {
    const { Readable } = await import('node:stream');
    await storage.put(key, Readable.from(Buffer.from('ok')), 2, 'text/plain');
    const st = await storage.stat(key);
    await storage.delete(key);
    if (st?.size !== 2) throw new Error('wrote a test file but could not read it back');
    return {
      name: 'File storage',
      ok: true,
      detail: storage.kind === 's3' ? `S3 bucket ${config.s3!.bucket}` : config.filesDir,
    };
  } catch (err) {
    return { name: 'File storage', ok: false, detail: (err as Error).message };
  }
}

async function smtpCheck(config: Config): Promise<Check> {
  if (!config.smtp)
    return {
      name: 'Email (SMTP)',
      ok: 'warn',
      detail: 'not set; reviewers won’t get email invitations or reminders',
    };
  if (config.smtp.url.startsWith('outbox:'))
    return {
      name: 'Email (SMTP)',
      ok: 'warn',
      detail: 'writing mail to a file (development only)',
    };
  try {
    const nodemailer = (await import('nodemailer')).default;
    const t = nodemailer.createTransport(config.smtp.url);
    await Promise.race([
      t.verify(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timed out after 15 s')), 15_000),
      ),
    ]);
    t.close();
    return {
      name: 'Email (SMTP)',
      ok: true,
      detail: `server accepted a connection; from ${config.smtp.from}`,
    };
  } catch (err) {
    return { name: 'Email (SMTP)', ok: false, detail: (err as Error).message };
  }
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
      out: { type: 'string' },
      'no-renditions': { type: 'boolean' },
      force: { type: 'boolean' },
      project: { type: 'string', multiple: true },
      proof: { type: 'string' },
      folder: { type: 'string' },
      note: { type: 'string' },
      'match-name': { type: 'string' },
      wait: { type: 'boolean' },
      json: { type: 'boolean' },
      url: { type: 'string' },
      token: { type: 'string' },
      yes: { type: 'boolean' },
    },
    allowPositionals: true,
  });
  const positionals = rest.filter((a) => !a.startsWith('-'));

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
            bot_description: '',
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
    case 'backup': {
      if (!values.out) fail(`Use "${product.cliName} backup --out FILE [--no-renditions]".`);
      const { backup } = await import('./modules/ops/backup.js');
      const out = path.resolve(values.out);
      await withOps(async (env) => {
        const r = await backup(env, out, { renditions: !values['no-renditions'] });
        const rows = Object.values(r.manifest.tables).reduce((a, b) => a + b, 0);
        console.log(`Backup written to ${out}`);
        console.log(
          `  ${Object.keys(r.manifest.tables).length} tables, ${rows} rows, ${r.manifest.files.count} files (${mb(r.manifest.files.bytes)})${r.manifest.renditions ? '' : ', previews left out'}`,
        );
        console.log(`  ${env.handle.dialect}, schema ${r.manifest.migrations.at(-1) ?? 'empty'}`);
        for (const w of r.warnings) console.log(`Warning: ${w}`);
        if (r.manifest.secret === 'included')
          console.log(
            `\nWarning: this backup contains the instance secret (secret.key), which decrypts share links\nand Chat webhook URLs. Store it as carefully as the server itself.`,
          );
        else
          console.log(
            `\nReminder: ${envKey('SECRET')} comes from the environment and isn't in the backup. Keep that\nvalue with the backup; a restore needs it for share links and Chat webhook URLs.`,
          );
      });
      return;
    }
    case 'restore': {
      const file = positionals[0];
      if (!file) fail(`Use "${product.cliName} restore FILE [--force]".`);
      const { restore, RestoreRefused } = await import('./modules/ops/backup.js');
      await withOps(
        async (env) => {
          try {
            console.log('Checking the backup…');
            const r = await restore(env, path.resolve(file), { force: values.force });
            const rows = Object.values(r.tables).reduce((a, b) => a + b, 0);
            console.log(
              `Restored ${rows} rows in ${Object.keys(r.tables).length} tables and ${r.files} files from a ${r.manifest.dialect} backup made ${r.manifest.createdAt} (${product.name} ${r.manifest.appVersion}).`,
            );
            if (r.migratedAfter.length)
              console.log(`Upgraded the database afterwards: ${r.migratedAfter.join(', ')}`);
            if (r.requeued)
              console.log(
                `The backup has no previews: ${r.requeued} version(s) are queued and are prepared when the server starts (or run "${product.cliName} render --rebuild" now).`,
              );
            for (const w of r.warnings) console.log(`Warning: ${w}`);
          } catch (err) {
            if (err instanceof RestoreRefused) fail(err.message);
            throw err;
          }
        },
        { migrate: false },
      );
      return;
    }
    case 'export': {
      if (!values.out) fail(`Use "${product.cliName} export --out FILE [--project ID]...".`);
      const { exportData } = await import('./modules/ops/export.js');
      const out = path.resolve(values.out);
      await withOps(async (env) => {
        const r = await exportData(env, out, { projects: values.project });
        console.log(`Export written to ${out}`);
        for (const p of r.manifest.projects)
          console.log(`  ${p.name} (${p.id}): ${p.proofs} proofs, ${p.versions} versions`);
        console.log(`  ${r.people} people referenced, ${r.files} originals (${mb(r.bytes)})`);
      });
      return;
    }
    case 'import': {
      const file = positionals[0];
      if (!file) fail(`Use "${product.cliName} import FILE".`);
      const { importData, ALREADY_HERE } = await import('./modules/ops/export.js');
      await withOps(async (env) => {
        const r = await importData(env, path.resolve(file));
        for (const p of r.imported) {
          const rows = Object.entries(p.rows)
            .filter(([, n]) => n)
            .map(([t, n]) => `${n} ${t}`)
            .join(', ');
          console.log(`Imported ${p.name} (${p.id}): ${p.originals} originals; ${rows}`);
        }
        for (const s of r.skipped) console.log(`Skipped ${s.name} (${s.id}): ${s.reason}`);
        if (r.createdUsers.length) {
          console.log(
            `Created ${r.createdUsers.length} deactivated account(s) for people who aren't here yet (reactivate them in Administration → People):`,
          );
          for (const u of r.createdUsers) console.log(`  - ${u.name} <${u.email}>`);
        }
        if (r.createdGuests) console.log(`Added ${r.createdGuests} guest reviewer(s).`);
        if (r.renderJobs)
          console.log(
            `${r.renderJobs} version(s) are queued to be prepared when the server starts.`,
          );
        // Projects that are already here are fine (importing twice is safe); failures aren't.
        if (r.skipped.some((s) => s.reason !== ALREADY_HERE)) process.exitCode = 1;
      });
      return;
    }
    case 'import-folder': {
      const dir = positionals[0];
      if (!dir)
        fail(`Use "${product.cliName} import-folder DIR [--email ADMIN] [--project ID] [--yes]".`);
      const root = path.resolve(dir);
      if (!statSync(root, { throwIfNoEntry: false })?.isDirectory())
        fail(`${root} isn't a folder.`);
      const { buildApp } = await import('./app.js');
      const svc = await import('./modules/import/service.js');
      const built = await buildApp(quietConfig(), {
        scheduler: false,
        logger: false,
        renders: false,
      });
      try {
        const ctx = built.ctx;
        let q = ctx.db
          .selectFrom('users')
          .select(['id', 'email'])
          .where('role', 'in', ['owner', 'admin'])
          .where('deactivated_at', 'is', null);
        q = values.email
          ? q.where('email', '=', values.email.toLowerCase())
          : q.orderBy('created_at');
        const admin = await q.executeTakeFirst();
        if (!admin)
          fail(
            values.email
              ? `No active admin with the email ${values.email}.`
              : 'Create an admin first.',
          );
        const intoProjectId = values.project?.[0] ?? null;
        if (intoProjectId) {
          const p = await ctx.db
            .selectFrom('projects')
            .select('id')
            .where('id', '=', intoProjectId)
            .executeTakeFirst();
          if (!p) fail('No project with that id.');
        }
        const row = await svc.createImport(ctx, {
          source: 'archive',
          name: path.basename(root),
          createdBy: admin.id,
        });
        await ctx.db
          .updateTable('imports')
          .set({
            options_json: JSON.stringify({
              ...JSON.parse(row.options_json),
              folderPath: root,
              intoProjectId,
            }),
          })
          .where('id', '=', row.id)
          .execute();
        await svc.prepare(ctx, row.id);
        const ready = (await svc.importRow(ctx, row.id))!;
        if (ready.status !== 'ready') fail(ready.error ?? 'The folder couldn’t be read.');
        const pv = svc.toRun(ready).preview!;
        for (const p of pv.projects)
          console.log(
            `${p.name}: ${p.proofs} proofs, ${p.versions} versions, ${p.folders} folders (${mb(p.bytes)})`,
          );
        for (const u of pv.unconvertible)
          console.log(`Not imported: ${u.count} ${u.what} (${u.reason})`);
        if (!values.yes) {
          await svc.discard(ctx, ready);
          console.log(`Nothing imported yet. Run again with --yes to import.`);
          return;
        }
        await svc.startRun(ctx, row.id);
        await ctx.tasks.idle();
        const done = svc.toRun((await svc.importRow(ctx, row.id))!);
        if (done.status !== 'done') fail(done.error ?? 'The import stopped.');
        const created = Object.entries(done.report!.created)
          .filter(([, n]) => n)
          .map(([k, n]) => `${n} ${k}`)
          .join(', ');
        console.log(`Imported: ${created}.`);
        for (const s of done.report!.skipped) console.log(`Skipped ${s.name}: ${s.reason}`);
        console.log(
          `Previews are prepared when the server runs. Undo this import in Administration → Import.`,
        );
      } finally {
        await built.stop();
      }
      return;
    }
    case 'upload': {
      const file = positionals[0];
      if (!file) fail(`Use "${product.cliName} upload FILE --project ID" (see help).`);
      const { remoteFrom, upload } = await import('./cli-remote.js');
      const r = remoteFrom(values);
      if (!values.json) r.log = (l) => process.stderr.write(`${l}\n`);
      const res = await upload(r, {
        file: path.resolve(file),
        projectId: values.project?.[0],
        proofId: values.proof,
        folderId: values.folder,
        note: values.note,
        matchName: values['match-name'],
        wait: values.wait,
      });
      if (values.json) console.log(JSON.stringify(res));
      else {
        console.log(`Uploaded version ${res.versionNumber}: ${res.url}`);
        if (res.duplicateOf)
          console.log(`  Same file as version ${res.duplicateOf} (uploaded anyway).`);
        if (res.renderStatus) console.log(`  Preview: ${res.renderStatus}`);
      }
      if (res.renderStatus === 'failed') process.exitCode = 2;
      return;
    }
    case 'proofs': {
      if (positionals[0] !== 'list' || !values.project?.[0])
        fail(`Use "${product.cliName} proofs list --project ID".`);
      const { listProofs, remoteFrom } = await import('./cli-remote.js');
      const items = await listProofs(remoteFrom(values), values.project[0]);
      if (values.json) console.log(JSON.stringify(items));
      else
        for (const p of items)
          console.log(
            `${p.id}  v${p.currentVersion?.number ?? '-'}  ${p.status.padEnd(18)}  ${p.name}`,
          );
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
