/**
 * Creature.tsx — the polymorphic creature (STORY.md §1, §10: love has no shape; the
 * sprite is stage × disposition). Drawn as deterministic SVG so it reads as *someone*:
 *  - Stage sculpts the silhouette: a Mote is a bare glowing orb; a Spark grows an
 *    antenna; a Velveteen fills out and grows soft ears and paws; a Bloom's light opens
 *    into a flower at its crown (on a Yim it stays a closed bud).
 *  - Disposition sculpts the feeling: an Amabo is round, warm and smiling; a Yim is
 *    taller, paler and uncanny (oversized eyes, a flat longing mouth).
 *  - A per-seed variation (deterministic, no randomness) gives each one its own tilt,
 *    hue and ears, so two creatures of the same stage still look like different souls.
 * Illness tints; sleep closes the eyes; ambra drives the glow.
 */

import { STAGES, type CreatureViewT } from '@amabo/shared';
import { useGame, type Emote } from '../store/useGame.js';
import { nameEgg, type NameEgg } from '../eggs.js';
import { isIridescent } from '../worldtime.js';
import { PixelCreature } from './PixelCreature.js';
import { variation } from './sprite.js';

const STAGE_SCALE: Record<string, number> = {
  mote: 0.5,
  spark: 0.68,
  velveteen: 0.85,
  bloom: 1,
};

/** A bright flash ring that punches out from the centre on the big care actions. */
function Flash({ cy = 56 }: { cy?: number }) {
  return (
    <circle className="p-flash" cx={50} cy={cy} r={12} fill="none" stroke="hsl(44 100% 78%)" />
  );
}

/** Layered floating particles per reaction (motes/sparkles/hearts), drawn in SVG space. */
function Particles({ emote }: { emote: Emote }) {
  const cx = 50;
  if (emote === 'feed') {
    // a warm shower of motes rising from below, plus a flash
    return (
      <g className="fx-particles">
        <Flash cy={70} />
        {[-16, -8, 0, 8, 16].map((dx, i) => (
          <circle
            key={i}
            className="p-mote"
            cx={cx + dx}
            cy={86 - (i % 2) * 6}
            r={2.4 + (i % 2)}
            fill="hsl(38 95% 62%)"
            style={{ animationDelay: `${i * 0.05}s` }}
          />
        ))}
      </g>
    );
  }
  if (emote === 'clean') {
    return (
      <g className="fx-particles">
        {[16, 34, 50, 66, 84].map((px, i) => (
          <text
            key={i}
            className="p-spark"
            x={px}
            y={26 + (i % 3) * 9}
            style={{ animationDelay: `${i * 0.06}s` }}
          >
            ✦
          </text>
        ))}
      </g>
    );
  }
  if (emote === 'play') {
    return (
      <g className="fx-particles">
        <Flash cy={52} />
        {[-16, -6, 6, 16].map((dx, i) => (
          <text
            key={i}
            className="p-heart"
            x={cx + dx}
            y={42 - (i % 2) * 6}
            style={{ animationDelay: `${i * 0.06}s` }}
          >
            ♥
          </text>
        ))}
      </g>
    );
  }
  if (emote === 'comfort') {
    // a double, nested ring of warmth
    return (
      <g className="fx-particles">
        <circle className="p-ring" cx={cx} cy={56} r={16} fill="none" stroke="hsl(38 90% 70%)" />
        <circle
          className="p-ring"
          cx={cx}
          cy={56}
          r={22}
          fill="none"
          stroke="hsl(38 90% 78%)"
          style={{ animationDelay: '0.12s' }}
        />
      </g>
    );
  }
  if (emote === 'peek') {
    return (
      <g className="fx-particles">
        {[14, 84].map((px, i) => (
          <text key={i} className="p-spark" x={px} y={26 + i * 8}>
            ✦
          </text>
        ))}
      </g>
    );
  }
  return null;
}

/** Geometry the egg marks need to attach themselves to the right spot on the face/body. */
type Geo = {
  cx: number;
  eyeY: number;
  eyeDx: number;
  rx: number;
  ry: number;
  bodyCy: number;
  shade: string;
};

/**
 * A quiet nod for a creature named after a touchstone (STORY.md §11): a worn seam for a
 * Velveteen, a long nose for Pinocchio, a wink for Galatea, neck bolts for Frankenstein,
 * a tiny perched raven for Nevermore. Drawn over the body; original art, not the source.
 */
function NameEggMark({ egg, geo }: { egg: NameEgg; geo: Geo }) {
  const { cx, eyeY, eyeDx, rx, ry, bodyCy, shade } = geo;
  if (egg === 'velveteen') {
    // a worn stitched seam — loved soft, becoming Real
    return (
      <line
        className="egg-velveteen"
        x1={cx - rx * 0.5}
        y1={bodyCy + ry * 0.18}
        x2={cx + rx * 0.5}
        y2={bodyCy + ry * 0.1}
        stroke={shade}
        strokeWidth={1.2}
        strokeDasharray="2 2"
        strokeLinecap="round"
      />
    );
  }
  if (egg === 'pinocchio') {
    return (
      <line
        className="egg-pinocchio"
        x1={cx}
        y1={eyeY + 5}
        x2={cx + rx * 0.7}
        y2={eyeY + 4}
        stroke={shade}
        strokeWidth={2.2}
        strokeLinecap="round"
      />
    );
  }
  if (egg === 'galatea') {
    // a wink — the one who finally looks back (Pygmalion)
    return (
      <path
        className="egg-galatea"
        d={`M ${cx - eyeDx - 4} ${eyeY} Q ${cx - eyeDx} ${eyeY + 4} ${cx - eyeDx + 4} ${eyeY}`}
        stroke={shade}
        strokeWidth={2}
        fill="none"
        strokeLinecap="round"
      />
    );
  }
  if (egg === 'frankenstein') {
    return (
      <g className="egg-frankenstein" fill={shade}>
        <rect x={cx - rx * 0.78} y={bodyCy - 2} width={3} height={6} rx={1} />
        <rect x={cx + rx * 0.78 - 3} y={bodyCy - 2} width={3} height={6} rx={1} />
      </g>
    );
  }
  // raven — perched, longing (Poe)
  return (
    <path
      className="egg-raven"
      d={`M ${cx - 6} ${eyeY - ry * 0.62} q 5 -3 9 0 q -2 -4 3 -5 q -2 3 2 4 q 4 -1 5 -4 q -1 6 -7 7 q -7 1 -12 1 z`}
      fill={shade}
      transform={`translate(${rx * 0.3} 0)`}
    />
  );
}

export function Creature({
  creature,
  emote = null,
  emoteNonce = 0,
}: {
  creature: CreatureViewT;
  emote?: Emote | null;
  emoteNonce?: number;
}) {
  // The opt-in pixel-art skin (default off, reversible) — a pure render swap.
  const pixelMode = useGame((g) => g.pixelMode);
  if (pixelMode) return <PixelCreature creature={creature} />;

  const { stage, uncanny, asleep, ill, alive, seed, traits } = creature.state;
  const ambra = Math.max(0, Math.min(100, creature.state.stats.ambra)) / 100;
  const scale = STAGE_SCALE[stage] ?? 1;
  const stageIdx = STAGES.indexOf(stage);
  const v = variation(seed);

  // Stage gates the anatomy.
  const showAntenna = stageIdx >= 1; // Spark and up
  const showMouth = stageIdx >= 1;
  const showEars = stageIdx >= 2; // Velveteen and up
  const ears = showEars ? v.earsSeed : 0;
  const trait = Object.keys(traits ?? {}).length > 0; // a distinguishing mark, if any
  const egg = alive ? nameEgg(creature.name) : null; // a nod for a canon-named creature
  // A rare iridescent Mote — a one-in-many shimmering soul (STORY.md §11).
  const iridescent = alive && stage === 'mote' && isIridescent(seed);

  // Palette: warm amber for an Amabo, pale lavender-grey for a Yim, dim when gone.
  const hue = (uncanny ? 254 : 36) + v.hueShift;
  const sat = alive ? (uncanny ? 16 : 92) : 6;
  const light = !alive ? 32 : ill ? 52 : 60;
  const body = `hsl(${hue} ${sat}% ${light}%)`;
  const shade = `hsl(${hue} ${sat}% ${Math.max(20, light - 18)}%)`;
  const cheeks = alive && !uncanny && !ill && stageIdx >= 1;
  const paws = !uncanny && stageIdx >= 2; // a Yim has none: it does not quite stand
  const blooming = stage === 'bloom' && alive;
  const tuftTip = alive ? `hsl(${hue} 95% 72%)` : shade; // its light has gone out

  // Idle posture: droops & dims when its inner light is low, drowsy when tired.
  const energy = creature.state.stats.energy;
  const tired = alive && !asleep && energy < 25;
  const dim = alive && !asleep && ambra < 0.25;
  // A per-creature blink rhythm so a row of them doesn't blink in unison.
  const blinkDelay = -((Math.abs(Math.trunc(seed)) % 55) / 10);

  // The face shrinks with the body, but less than it: the young have big eyes.
  const face = 0.35 + 0.65 * scale;
  const eyeR = (uncanny ? 7.6 : 4.2) * face; // a Yim's enormous, quiet wanting
  const cx = 50;
  const cy = 52;
  const bodyR = 30 * scale;
  // Disposition sculpts the silhouette: Amabo round; Yim taller and narrower (uncanny).
  const rx = bodyR * (uncanny ? 0.8 : 1);
  const ry = bodyR * (uncanny ? 1.12 : 0.92);
  const bodyCy = Math.min(cy + ry * 0.5, 94 - ry); // a tall Yim still stands in frame
  const eyeDx = 9 * (uncanny ? 0.85 : 1) * face;
  const eyeY = bodyCy - ry * 0.45;

  const tuftY = bodyCy - ry * (0.5 + 0.7 * v.tuft); // where the antenna ends
  const petal = `hsl(${uncanny ? hue : hue - 22} ${uncanny ? 40 : 96}% 74%)`;

  // Living light & depth: the body is lit from within (a radial gradient from a bright
  // core to a shaded edge), with a soft inner glow, a glossy specular highlight, and a
  // contact shadow on the glass floor — so it reads as a luminous *thing*, not a sticker.
  // Gradient/filter ids are scoped per-creature so many sprites can share the screen.
  const uid = `cr-${String(creature.id).replace(/[^a-z0-9]/gi, '') || 'x'}-${Math.abs(Math.trunc(seed))}`;
  const core = `hsl(${hue} ${Math.min(100, sat + 6)}% ${Math.min(94, light + 24)}%)`;
  const glowTint = `hsl(${hue} 100% ${Math.min(96, light + 32)}%)`;

  return (
    <svg
      className={`creature${asleep ? ' is-asleep' : ''}${uncanny ? ' is-yim' : ''}${tired ? ' is-tired' : ''}${dim ? ' is-dim' : ''}${iridescent ? ' is-iridescent' : ''}`}
      data-stage={stage}
      viewBox="0 0 100 100"
      width="100%"
      height="100%"
      role="presentation"
      style={{
        filter: alive
          ? `drop-shadow(0 0 ${(6 + 18 * ambra).toFixed(1)}px hsl(${hue} 90% 60% / ${(0.25 + 0.5 * ambra).toFixed(2)}))`
          : 'none',
      }}
    >
      <defs>
        {/* lit-from-within body: bright core off-centre toward the light, shaded rim */}
        <radialGradient id={`${uid}-body`} cx="38%" cy="30%" r="78%">
          <stop offset="0%" stopColor={core} />
          <stop offset="55%" stopColor={body} />
          <stop offset="100%" stopColor={shade} />
        </radialGradient>
        {/* an inner glow that fades to nothing — the Ambra burning inside */}
        <radialGradient id={`${uid}-glow`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={glowTint} stopOpacity={alive ? 0.7 : 0.12} />
          <stop offset="100%" stopColor={glowTint} stopOpacity="0" />
        </radialGradient>
        {/* a soft blur for the contact shadow on the floor */}
        <filter id={`${uid}-soft`} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
      </defs>

      {/* contact shadow: grounds the creature on the glass floor (doesn't tilt/float) */}
      {alive ? (
        <ellipse
          className="creature-shadow"
          cx={cx}
          cy={bodyCy + ry * 1.04}
          rx={rx * 0.82}
          ry={ry * 0.12}
          fill="#000"
          opacity={0.22 + 0.12 * ambra}
          filter={`url(#${uid}-soft)`}
        />
      ) : null}

      {/* key on the nonce so the same reaction replays each time it fires */}
      <g className={`creature-float${emote ? ` fx-${emote}` : ''}`} key={emoteNonce}>
        {/* a static personality lean (kept off the float group so emotes still animate) */}
        <g transform={`rotate(${v.tilt.toFixed(2)} ${cx} ${bodyCy})`}>
          {/* soft ears (Velveteen and up): rooted behind the crown, standing clear of it.
              The lean sits on a wrapper because the sway animates the ear's own transform. */}
          {[-1, 1].slice(0, ears).map((side) => {
            const ex = cx + side * rx * 0.58;
            const ey = bodyCy - ry * 0.88;
            return (
              <g key={side} transform={`rotate(${side * (uncanny ? 34 : 20)} ${ex} ${ey})`}>
                <g className={`creature-ear-g${side > 0 ? ' creature-ear-r' : ''}`}>
                  <ellipse
                    className="creature-ear"
                    cx={ex}
                    cy={ey}
                    rx={rx * 0.2}
                    ry={ry * 0.36}
                    fill={shade}
                  />
                  <ellipse
                    cx={ex}
                    cy={ey - ry * 0.03}
                    rx={rx * 0.11}
                    ry={ry * 0.25}
                    fill={core}
                    opacity={0.65}
                  />
                </g>
              </g>
            );
          })}

          {/* soft paws, just peeking out from under */}
          {paws
            ? [-1, 1].map((side) => (
                <ellipse
                  key={side}
                  className="creature-paw"
                  cx={cx + side * rx * 0.38}
                  cy={bodyCy + ry * 0.95}
                  rx={rx * 0.21}
                  ry={ry * 0.13}
                  fill={shade}
                />
              ))
            : null}

          {/* body — lit from within */}
          <ellipse
            className="creature-body"
            cx={cx}
            cy={bodyCy}
            rx={rx}
            ry={ry}
            fill={`url(#${uid}-body)`}
          />
          {/* inner glow rising from the core */}
          {alive ? (
            <ellipse
              className="creature-core"
              cx={cx}
              cy={bodyCy + ry * 0.12}
              rx={rx * 0.72}
              ry={ry * 0.72}
              fill={`url(#${uid}-glow)`}
            />
          ) : null}
          {/* glossy specular highlight near the top-left */}
          <ellipse
            cx={cx - rx * 0.32}
            cy={bodyCy - ry * 0.44}
            rx={rx * 0.3}
            ry={ry * 0.18}
            fill="#fff"
            opacity={alive ? 0.22 : 0.06}
            transform={`rotate(-20 ${cx - rx * 0.32} ${bodyCy - ry * 0.44})`}
          />

          {/* antenna / tuft of light (Spark and up) — sways as a unit (secondary motion) */}
          {showAntenna ? (
            <g
              className="creature-antenna-g"
              style={{ ['--pivot-x' as string]: `${cx}px`, ['--pivot-y' as string]: `${bodyCy}px` }}
            >
              <line
                className="creature-antenna"
                x1={cx}
                y1={bodyCy - ry * 0.75}
                x2={cx}
                y2={tuftY}
                stroke={shade}
                strokeWidth={2}
                strokeLinecap="round"
              />
              {blooming && !uncanny
                ? [0, 1, 2, 3, 4].map((k) => (
                    <ellipse
                      key={k}
                      className="creature-petal"
                      cx={cx}
                      cy={tuftY - 5.6}
                      rx={2.1}
                      ry={3.2}
                      fill={petal}
                      transform={`rotate(${k * 72} ${cx} ${tuftY - 2})`}
                    />
                  ))
                : null}
              {blooming && uncanny ? (
                <path
                  className="creature-petal"
                  d={`M ${cx} ${tuftY + 1} q -4.4 -4 0 -10 q 4.4 6 0 10 z`}
                  fill={petal}
                />
              ) : (
                <circle cx={cx} cy={tuftY - 2} r={2.6} fill={tuftTip} />
              )}
            </g>
          ) : null}

          {/* eyes */}
          {asleep || !alive ? (
            <>
              <path d={eyeArc(cx - eyeDx, eyeY, face)} stroke={shade} strokeWidth={2} fill="none" />
              <path d={eyeArc(cx + eyeDx, eyeY, face)} stroke={shade} strokeWidth={2} fill="none" />
              {alive ? (
                <text
                  x={cx + rx * 0.7}
                  y={bodyCy - ry * 0.8}
                  className="creature-z"
                  fontSize={9}
                  fill={body}
                >
                  z
                </text>
              ) : null}
            </>
          ) : (
            // .creature-eyes blinks (scaleY); .creature-gaze drifts toward the last
            // tap (--look-x/--look-y) so the creature looks back at the Light.
            <g className="creature-eyes" style={{ animationDelay: `${blinkDelay}s` }}>
              <g className="creature-gaze">
                <circle
                  className="creature-eye"
                  cx={cx - eyeDx}
                  cy={eyeY}
                  r={eyeR}
                  fill="#241a12"
                />
                <circle
                  className="creature-eye"
                  cx={cx + eyeDx}
                  cy={eyeY}
                  r={eyeR}
                  fill="#241a12"
                />
                {/* light caught low in the eye, so it is wet and deep, not a dot */}
                {[-1, 1].map((side) => (
                  <circle
                    key={side}
                    cx={cx + side * eyeDx - eyeR * 0.28}
                    cy={eyeY + eyeR * 0.36}
                    r={eyeR * 0.34}
                    fill={body}
                    opacity={0.4}
                  />
                ))}
                <circle
                  cx={cx - eyeDx + eyeR * 0.3}
                  cy={eyeY - eyeR * 0.3}
                  r={eyeR * 0.3}
                  fill="#fff"
                />
                <circle
                  cx={cx + eyeDx + eyeR * 0.3}
                  cy={eyeY - eyeR * 0.3}
                  r={eyeR * 0.3}
                  fill="#fff"
                />
              </g>
            </g>
          )}

          {/* the warmth of being cared for, on an Amabo's cheeks */}
          {cheeks
            ? [-1, 1].map((side) => (
                <ellipse
                  key={side}
                  className="creature-cheek"
                  cx={cx + side * eyeDx * 1.62}
                  cy={eyeY + 7.4 * face}
                  rx={3.3 * face}
                  ry={2.1 * face}
                  fill="hsl(10 90% 58%)"
                  opacity={0.34}
                />
              ))
            : null}

          {/* mouth: Amabo smiles; an ill one can't quite; Yim is a flat, longing line (a
              Mote has none yet, and one that is gone needs none) */}
          {alive && !asleep && showMouth ? (
            uncanny ? (
              <line
                className="creature-mouth"
                x1={cx - 6 * face}
                y1={eyeY + 14 * face}
                x2={cx + 6 * face}
                y2={eyeY + 14 * face}
                stroke={shade}
                strokeWidth={1.8}
                strokeLinecap="round"
              />
            ) : (
              <path
                className="creature-mouth"
                d={
                  ill
                    ? `M ${cx - 6 * face} ${eyeY + 13 * face} q ${3 * face} -3 ${6 * face} 0 t ${6 * face} 0`
                    : `M ${cx - 7 * face} ${eyeY + 11 * face} Q ${cx} ${eyeY + 17 * face} ${cx + 7 * face} ${eyeY + 11 * face}`
                }
                stroke={shade}
                strokeWidth={1.8}
                fill="none"
                strokeLinecap="round"
              />
            )
          ) : null}

          {/* a distinguishing trait mark, if the creature has earned any (styled by attribute: the
              share card rasterises this SVG without the page's stylesheet) */}
          {trait && alive ? (
            <text
              className="creature-trait"
              x={cx - rx * 0.6}
              y={bodyCy + ry * 0.45}
              fontSize={6}
              textAnchor="middle"
              fill="hsl(44 100% 82%)"
            >
              ✦
            </text>
          ) : null}

          {/* illness: a small bead */}
          {ill && alive ? <circle cx={cx + rx * 0.6} cy={bodyCy} r={2.2} fill="#7fd1a0" /> : null}

          {/* a quiet nod for a creature named after a touchstone */}
          {egg && !asleep ? (
            <NameEggMark egg={egg} geo={{ cx, eyeY, eyeDx, rx, ry, bodyCy, shade }} />
          ) : null}
        </g>

        {/* reaction particles */}
        {emote ? <Particles emote={emote} /> : null}
      </g>
    </svg>
  );
}

function eyeArc(x: number, y: number, k: number): string {
  return `M ${x - 4 * k} ${y} q ${4 * k} ${4 * k} ${8 * k} 0`;
}
