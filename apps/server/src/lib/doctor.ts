// SPDX-License-Identifier: AGPL-3.0-only
// `doctor` checks that don't need a running server (PRD C-8), kept apart from the CLI so they
// can be tested.
import { envKey, type Config } from '../config.js';

export type Check = { name: string; ok: boolean | 'warn'; detail: string };

/** Banner packages need a separate origin: same origin would let a banner read the app. */
export function contentOriginCheck(config: Pick<Config, 'contentUrl' | 'publicUrl'>): Check {
  if (!config.contentUrl)
    return {
      name: 'Content origin',
      ok: 'warn',
      detail: `not set; HTML5 banner review stays off until ${envKey('CONTENT_URL')} is configured`,
    };
  const app = new URL(config.publicUrl);
  const content = new URL(config.contentUrl);
  if (app.origin === content.origin)
    return {
      name: 'Content origin',
      ok: false,
      detail: `${config.contentUrl} is the app's own origin; use a separate hostname`,
    };
  const sameSite =
    app.hostname === content.hostname ||
    content.hostname.endsWith(`.${app.hostname}`) ||
    app.hostname.endsWith(`.${content.hostname}`);
  return {
    name: 'Content origin',
    ok: sameSite ? 'warn' : true,
    detail: sameSite
      ? `${config.contentUrl} shares a parent domain with the app; a separate registrable domain isolates cookies best`
      : `${config.contentUrl} (separate from the app origin)`,
  };
}

/** ffmpeg's version, and whether the build is GPL (the admin's licensing to check, ADR 0008). */
export async function ffmpegCheck(bin: string): Promise<Check> {
  try {
    const { execFile } = await import('node:child_process');
    const out = await new Promise<string>((resolve, reject) =>
      execFile(bin, ['-hide_banner', '-version'], { timeout: 10_000 }, (err, stdout) =>
        err ? reject(err) : resolve(stdout),
      ),
    );
    const version = /ffmpeg version (\S+)/.exec(out)?.[1] ?? 'unknown version';
    const gpl = /--enable-gpl/.test(out);
    const nonfree = /--enable-nonfree/.test(out);
    return {
      name: 'ffmpeg (optional)',
      ok: nonfree ? 'warn' : true,
      detail: `${version}, ${nonfree ? 'non-free build: it may not be redistributable' : gpl ? 'GPL build' : 'LGPL build'}. You supplied it, so its licence terms are yours to meet (admin guide, Video and audio).`,
    };
  } catch (err) {
    return { name: 'ffmpeg (optional)', ok: false, detail: `${bin}: ${(err as Error).message}` };
  }
}

/** TOTP codes and sign-in link expiry need a correct clock. */
export function clockCheck(clocks: Array<{ source: string; at: number }>, now = Date.now()): Check {
  if (!clocks.length)
    return {
      name: 'Clock',
      ok: true,
      detail: 'nothing configured to compare with; keep NTP on (two-factor codes depend on it)',
    };
  const worst = clocks.reduce((a, b) => (Math.abs(b.at - now) > Math.abs(a.at - now) ? b : a));
  const skew = Math.round((worst.at - now) / 1000);
  return {
    name: 'Clock',
    ok: Math.abs(skew) > 30 ? false : Math.abs(skew) > 5 ? 'warn' : true,
    detail:
      Math.abs(skew) <= 5
        ? `in step with ${clocks.map((c) => c.source).join(' and ')}`
        : `${Math.abs(skew)} s ${skew > 0 ? 'behind' : 'ahead of'} ${worst.source}; turn on NTP (two-factor codes fail beyond 30 s)`,
  };
}
