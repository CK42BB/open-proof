// SPDX-License-Identifier: AGPL-3.0-only
// Reads the human-readable description from an ICC profile ('desc' tag), for the color
// information panel (PRD F-17). Handles v2 'desc' (textDescriptionType) and v4 'mluc'.
// Defensive: profiles come from user files, so every offset is bounds-checked.

export function iccDescription(icc: Buffer | undefined | null): string | null {
  if (!icc || icc.length < 132) return null;
  try {
    const count = icc.readUInt32BE(128);
    if (count > 1000) return null;
    for (let i = 0; i < count; i++) {
      const at = 132 + i * 12;
      if (at + 12 > icc.length) return null;
      if (icc.toString('latin1', at, at + 4) !== 'desc') continue;
      const off = icc.readUInt32BE(at + 4);
      const size = icc.readUInt32BE(at + 8);
      if (off + size > icc.length || size < 12) return null;
      const tag = icc.subarray(off, off + size);
      const type = tag.toString('latin1', 0, 4);
      if (type === 'desc') {
        const len = tag.readUInt32BE(8);
        if (12 + len > tag.length) return null;
        return clean(tag.toString('latin1', 12, 12 + len));
      }
      if (type === 'mluc') {
        const records = tag.readUInt32BE(8);
        if (records < 1 || tag.length < 28) return null;
        const len = tag.readUInt32BE(20);
        const start = tag.readUInt32BE(24);
        if (start + len > tag.length) return null;
        // UTF-16BE → string.
        const be = tag.subarray(start, start + len);
        const le = Buffer.alloc(be.length);
        for (let j = 0; j + 1 < be.length; j += 2) {
          le[j] = be[j + 1]!;
          le[j + 1] = be[j]!;
        }
        return clean(le.toString('utf16le'));
      }
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

const clean = (s: string) => {
  // eslint-disable-next-line no-control-regex
  const v = s.replace(/[\u0000-\u001f]+/g, ' ').trim();
  return v ? v.slice(0, 200) : null;
};
