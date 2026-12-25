// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('the installed app icons', () => {
  // icon-192.png once shipped as a flat, empty square: 538 bytes of nothing.
  it.each([192, 512])('icon-%i.png is the right size and has a picture in it', (size) => {
    const png = readFileSync(new URL(`../public/icon-${size}.png`, import.meta.url));
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
    expect(png.length).toBeGreaterThan(4000);
  });
});
