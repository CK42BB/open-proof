// SPDX-License-Identifier: AGPL-3.0-only
// Ported from Chat apps/server/src/lib/time.ts @ 6faa2f5.

export const nowIso = () => new Date().toISOString();
export const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
