// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { snapFps } from '@opensuite/proof-shared';
import { readWebmVideoTrack, webmCodec } from './webm';

describe('WebM track header', () => {
  it('reads the frame duration and codec of the 23.976 fixture', () => {
    const file = path.resolve(__dirname, '../../../../../e2e/fixtures/media/f23976.webm');
    const head = new Uint8Array(readFileSync(file).subarray(0, 256 * 1024));
    const track = readWebmVideoTrack(head)!;
    expect(webmCodec(track.codec)).toBe('vp9');
    expect(snapFps(1e9 / track.defaultDurationNs!)).toEqual({ num: 24000, den: 1001 });
  });

  it('gives up quietly on other bytes', () => {
    expect(readWebmVideoTrack(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(readWebmVideoTrack(new Uint8Array(0))).toBeNull();
  });
});
