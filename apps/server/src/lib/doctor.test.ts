// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { clockCheck, contentOriginCheck, ffmpegCheck } from './doctor.js';

describe('doctor checks', () => {
  it('content origin must differ from the app', () => {
    const app = 'https://proof.example.com';
    expect(contentOriginCheck({ publicUrl: app, contentUrl: null }).ok).toBe('warn');
    expect(contentOriginCheck({ publicUrl: app, contentUrl: app }).ok).toBe(false);
    expect(
      contentOriginCheck({ publicUrl: app, contentUrl: 'https://c.proof.example.com' }).ok,
    ).toBe('warn');
    expect(
      contentOriginCheck({ publicUrl: app, contentUrl: 'https://proofusercontent.net' }).ok,
    ).toBe(true);
  });

  it('clock skew: fine, warning, failure', () => {
    const now = 1_000_000_000;
    expect(clockCheck([], now).ok).toBe(true);
    expect(clockCheck([{ source: 'PostgreSQL', at: now + 2000 }], now).ok).toBe(true);
    expect(clockCheck([{ source: 'PostgreSQL', at: now + 12_000 }], now)).toMatchObject({
      ok: 'warn',
      detail: expect.stringMatching(/12 s behind PostgreSQL/),
    });
    expect(clockCheck([{ source: 'x', at: now - 60_000 }], now).ok).toBe(false);
  });

  it('a missing ffmpeg fails clearly', async () => {
    const c = await ffmpegCheck('/nonexistent/ffmpeg');
    expect(c.ok).toBe(false);
    expect(c.detail).toContain('/nonexistent/ffmpeg');
  });
});
