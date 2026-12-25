/**
 * sprite.ts — what both skins of a creature share: the glow its Ambra gives the glass
 * (STORY.md §10), and the seeded traits that make it the same soul in either skin.
 */

import type { CreatureViewT } from '@amabo/shared';

/** Amber LCD glow intensity (0..1) from ambient Ambra. */
export function glow(creature: CreatureViewT): number {
  return Math.max(0, Math.min(1, creature.state.stats.ambra / 100));
}

/** Deterministic per-creature variation from the seed (pure: no Math.random). */
export function variation(seed: number) {
  let x = (Math.abs(Math.trunc(seed)) * 2654435761 + 12345) >>> 0;
  const next = () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
  const earRoll = next();
  return {
    hueShift: Math.round((next() * 2 - 1) * 8), // ±8°
    tilt: (next() * 2 - 1) * 3, // ±3° personality lean
    earsSeed: earRoll < 0.5 ? 1 : 2, // 1–2 ears once they grow in
    tuft: 0.85 + next() * 0.4, // antenna length factor
  };
}
