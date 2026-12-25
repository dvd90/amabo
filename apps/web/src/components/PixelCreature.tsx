/**
 * PixelCreature.tsx — an alternate, pixel-art rendering of the creature (an opt-in skin).
 * It mirrors the smooth <Creature>'s anatomy on a low-resolution grid: same param mapping
 * (stage scales it, a Yim is taller/narrower with enormous eyes, hue follows disposition,
 * the seed varies hue + ears), so it is the *same soul*, just rendered in chunky pixels.
 *
 * Pure (props only, deterministic — no store, no Date/Math.random beyond the seeded
 * variation), so it composes anywhere the smooth creature does, including the share card.
 * Reversible by construction: <Creature> delegates here only when Pixel mode is on.
 */

import type { ReactElement } from 'react';
import { STAGES, type CreatureViewT } from '@amabo/shared';
import { variation } from './sprite.js';

const STAGE_SCALE: Record<string, number> = {
  mote: 0.62,
  spark: 0.74,
  velveteen: 0.88,
  bloom: 1,
};

const GRID = 22; // the balanced resolution from the idea sweep

export function PixelCreature({ creature }: { creature: CreatureViewT }) {
  const { stage, uncanny, asleep, ill, alive, seed } = creature.state;
  const v = variation(seed);
  const s = 100 / GRID;
  const stageIdx = STAGES.indexOf(stage);
  const scale = STAGE_SCALE[stage] ?? 1;

  // Palette — amber Amabo / lavender Yim / dim when ill or gone.
  const hue = (uncanny ? 254 : 36) + v.hueShift;
  const sat = !alive ? 8 : uncanny ? 18 : 92;
  const lightL = !alive ? 34 : ill ? 52 : 62;
  const base = `hsl(${hue} ${sat}% ${lightL}%)`;
  const litC = `hsl(${hue} ${Math.min(100, sat + 6)}% ${Math.min(92, lightL + 20)}%)`;
  const shade = `hsl(${hue} ${sat}% ${Math.max(22, lightL - 20)}%)`;
  const ink = `hsl(${hue} ${Math.min(40, sat)}% ${Math.max(12, lightL - 44)}%)`;
  const tip = alive ? `hsl(${hue} 95% 74%)` : shade;

  const cx = 50;
  const bodyR = 34 * scale;
  const rx = bodyR * (uncanny ? 0.78 : 1);
  const ry = bodyR * (uncanny ? 1.16 : 0.94);
  const cy = 54 + (1 - scale) * 6;
  const lpx = cx - rx * 0.4; // light source (top-left) for 3-tone shading
  const lpy = cy - ry * 0.5;

  const rects: ReactElement[] = [];
  let k = 0;
  const px = (i: number) => i * s;
  const fullCell = (i: number, j: number, fill: string, className?: string) =>
    rects.push(
      <rect
        key={k++}
        className={className}
        x={px(i).toFixed(2)}
        y={px(j).toFixed(2)}
        width={s.toFixed(2)}
        height={s.toFixed(2)}
        fill={fill}
      />,
    );
  // a partial cell (for pupils / glints), centred in the cell at pixel coords
  const dot = (cxp: number, cyp: number, size: number, fill: string) =>
    rects.push(
      <rect
        key={k++}
        x={(cxp - (s * size) / 2).toFixed(2)}
        y={(cyp - (s * size) / 2).toFixed(2)}
        width={(s * size).toFixed(2)}
        height={(s * size).toFixed(2)}
        fill={fill}
      />,
    );
  const inBody = (i: number, j: number) => {
    const x = (i + 0.5) * s;
    const y = (j + 0.5) * s;
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  };

  // 1) outline ring
  for (let i = 0; i < GRID; i++)
    for (let j = 0; j < GRID; j++) {
      if (inBody(i, j)) continue;
      if (inBody(i - 1, j) || inBody(i + 1, j) || inBody(i, j - 1) || inBody(i, j + 1))
        fullCell(i, j, ink);
    }
  // 2) body, 3-tone shaded
  for (let i = 0; i < GRID; i++)
    for (let j = 0; j < GRID; j++) {
      if (!inBody(i, j)) continue;
      const x = (i + 0.5) * s;
      const y = (j + 0.5) * s;
      const d = Math.hypot(x - lpx, y - lpy) / (Math.max(rx, ry) * 1.5);
      fullCell(i, j, d < 0.42 ? litC : d > 0.82 ? shade : base);
    }

  // 3) ears (velveteen+), standing clear of the outline
  if (stageIdx >= 2) {
    const out = Math.round((rx * 0.55) / s - 0.5);
    const row = Math.floor((cy - ry * 0.84) / s);
    const cols = [GRID / 2 - 1 - out, GRID / 2 + out].slice(0, v.earsSeed);
    for (const col of cols)
      for (const up of [0, 1, 2]) fullCell(col, row - up, up ? base : shade, 'px-ear');
  }
  // 4) antenna (spark+); at Bloom its light opens into a flower (a Yim's stays shut)
  if (stageIdx >= 1) {
    const col = Math.floor((cx + s * 0.5) / s);
    const row = Math.floor((cy - ry) / s);
    const open = stage === 'bloom' && alive && !uncanny;
    fullCell(col, row - 1, shade);
    if (open) {
      const petal = `hsl(${hue - 22} 96% 74%)`;
      for (const [dx, dy] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ] as const)
        fullCell(col + dx, row - 3 + dy, petal);
    } else fullCell(col, row - 2, shade);
    fullCell(col, row - 3, tip);
  }

  // 5) the face, placed in whole cells mirrored about the grid's centre line, so rounding
  // can never give it a crooked mouth. `out` counts cells outward from the middle (0 = next
  // to it).
  const both = (out: number, j: number, fill: string) => {
    fullCell(GRID / 2 - 1 - out, j, fill, 'px-face');
    fullCell(GRID / 2 + out, j, fill, 'px-face');
  };
  const eyeRow = Math.floor((cy - ry * 0.1) / s);
  const eyeOut = Math.max(1, Math.round((rx * 0.42) / s - 0.5));
  if (asleep || !alive) {
    both(eyeOut, eyeRow, ink);
    both(eyeOut - 1, eyeRow, ink);
  } else if (uncanny) {
    // enormous and dark: the quiet wanting
    // (one cell wide on the small ones, or the two eyes would run together)
    for (const out of eyeOut > 1 ? [eyeOut, eyeOut - 1] : [eyeOut])
      for (const row of [eyeRow - 1, eyeRow, eyeRow + 1]) both(out, row, ink);
    both(eyeOut, eyeRow - 1, '#e8e3f2');
  } else {
    both(eyeOut, eyeRow, ink);
    both(eyeOut, eyeRow - 1, ink);
    dot((GRID / 2 - 1 - eyeOut + 0.7) * s, (eyeRow - 0.7) * s, 0.45, '#ffffff'); // glints
    dot((GRID / 2 + eyeOut + 0.7) * s, (eyeRow - 0.7) * s, 0.45, '#ffffff');
  }

  // 6) cheeks and mouth (spark+): a small smile, or a flat longing line for a Yim
  if (stageIdx >= 1 && alive) {
    if (!uncanny && !ill) both(eyeOut + 1, eyeRow + 1, `hsl(${hue - 20} 90% 62%)`);
    if (!asleep) {
      const row = eyeRow + (uncanny ? 3 : 2);
      both(0, row, ink);
      both(1, uncanny || ill ? row : row - 1, ink);
    }
  }

  return (
    <svg
      className={`creature pixel-creature${uncanny ? ' is-yim' : ''}`}
      data-stage={stage}
      viewBox="0 0 100 100"
      width="100%"
      height="100%"
      shapeRendering="crispEdges"
      role="presentation"
      style={{
        filter: alive ? `drop-shadow(0 0 6px hsl(${hue} 90% 60% / 0.45))` : 'none',
      }}
    >
      {rects}
    </svg>
  );
}
