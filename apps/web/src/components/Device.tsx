/**
 * Device.tsx — the molded shell: a screen cutout, the Amarium, and THREE physical
 * buttons (A select · B confirm · C back). Button-only navigation is the Tamagotchi
 * feel. Keyboard a11y maps A/B/C (and arrows) to the buttons; visible focus + a
 * high-contrast text line below the LCD (ARCHITECTURE.md §10).
 */

import { useEffect, useState } from 'react';
import { Amarium } from './Amarium.js';
import { AwayRecap } from './AwayRecap.js';
import { Graduation } from './Graduation.js';
import { Screen } from './Screen.js';
import { StoryPage } from './StoryPage.js';
import { blip, setMusic, setMusicMood } from '../audio.js';
import { useGame, type Screen as ScreenName } from '../store/useGame.js';

export function Device() {
  const {
    creature,
    screen,
    next,
    confirm,
    back,
    busy,
    muted,
    toggleMute,
    highContrast,
    toggleContrast,
    pixelMode,
    togglePixel,
    openDashboard,
    creatureNeeds,
    multiply,
    shareCreature,
    rehome,
  } = useGame();
  const overflowing = creatureNeeds.includes('overflowing');
  const [storyOpen, setStoryOpen] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [entrusting, setEntrusting] = useState(false);
  const [entrustEmail, setEntrustEmail] = useState('');
  // Tap the brand seven times to open a tiny credits card (STORY.md §11 — the lineage).
  const [brandTaps, setBrandTaps] = useState(0);
  const [credits, setCredits] = useState(false);
  const tapBrand = () => {
    const n = brandTaps + 1;
    if (n >= 7) {
      setCredits(true);
      setBrandTaps(0);
    } else {
      setBrandTaps(n);
    }
  };

  const onEntrust = async (e: React.FormEvent) => {
    e.preventDefault();
    setShareNote(await rehome(entrustEmail));
    setEntrusting(false);
    setEntrustEmail('');
  };

  const onShare = async () => {
    const url = await shareCreature();
    if (!url) return setShareNote('could not make a link');
    try {
      await navigator.clipboard?.writeText(url);
      setShareNote('link copied ✦');
    } catch {
      setShareNote(url);
    }
  };

  // The soundtrack follows the creature's fate: warm for Amabo, wistful for Yim.
  useEffect(() => {
    setMusicMood(creature?.state.uncanny ? 'yim' : 'amabo');
  }, [creature?.state.uncanny]);

  const withBlip = (fn: () => void | Promise<void>) => () => {
    blip(muted);
    // Browsers only allow audio after a gesture — start the music on first press.
    if (!muted) setMusic(true);
    void fn();
  };

  const onToggleMute = () => {
    setMusic(muted); // muted is the *old* value → if it was muted, turn sound on
    toggleMute();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (storyOpen) {
        if (e.key === 'Escape') setStoryOpen(false);
        return;
      }
      // The keys are the three buttons only while nothing else is asking for them: not
      // while typing (an email to entrust), not over a shortcut, not behind a dialog.
      const on = e.target instanceof HTMLElement ? e.target : null;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (on?.closest('input, textarea, select')) return;
      if (document.querySelector('[role="dialog"]')) return;
      const k = e.key.toLowerCase();
      // A focused button already answers Enter and Space itself — don't act twice.
      if ((k === 'enter' || k === ' ') && on?.closest('button, a, [role="button"]')) return;
      if (e.repeat && k !== 'a' && k !== 'arrowright') return; // a held key is one press
      if (k === 'a' || k === 'arrowright') void next();
      else if (k === 'b' || k === 'enter' || k === ' ') void confirm();
      else if (k === 'c' || k === 'escape' || k === 'arrowleft') void back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, confirm, back, storyOpen]);

  return (
    <div className={`device${highContrast ? ' hc' : ''}`} data-screen={screen}>
      <div className="device-topbar">
        <button
          className="toggle device-roster"
          onClick={() => void openDashboard()}
          aria-label="Back to all your amabos"
          title="All your amabos"
        >
          ◂ all
        </button>
        <span
          className="device-brand"
          onClick={tapBrand}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter') tapBrand();
          }}
        >
          {creature?.name ?? 'amabo'}
        </span>
        <span className="device-toggles">
          <button
            className="toggle"
            onClick={() => void onShare()}
            aria-label="Share a link to this amabo"
            title="Share a keepsake link"
          >
            🔗
          </button>
          <button
            className="toggle"
            onClick={() => setEntrusting((v) => !v)}
            aria-label="Entrust this amabo to a friend"
            title="Entrust to another Light"
          >
            ⇢
          </button>
          <button
            className="toggle"
            onClick={() => setStoryOpen(true)}
            aria-label="Open the Story"
            title="The story of the Amarium"
          >
            ❖
          </button>
          <button
            className="toggle"
            onClick={onToggleMute}
            aria-pressed={muted}
            aria-label={muted ? 'Unmute sound + music' : 'Mute sound + music'}
          >
            {muted ? '🔇' : '🔊'}
          </button>
          <button
            className="toggle"
            onClick={() => toggleContrast()}
            aria-pressed={highContrast}
            aria-label="Toggle high-contrast text mode"
          >
            Aa
          </button>
          <button
            className="toggle"
            onClick={() => togglePixel()}
            aria-pressed={pixelMode}
            aria-label={pixelMode ? 'Switch to smooth art' : 'Switch to pixel art'}
            title="Pixel-art skin"
          >
            ▦
          </button>
        </span>
      </div>
      <div className="device-bezel">
        <Amarium creature={creature} />
      </div>
      <div className="device-readout">
        <Screen />
      </div>
      {overflowing ? (
        <button className="overflow-banner" onClick={withBlip(multiply)}>
          ✧ {creature?.name ?? 'It'} is overflowing — let it share its light
        </button>
      ) : null}
      {entrusting ? (
        <form className="entrust-form" onSubmit={(e) => void onEntrust(e)}>
          <input
            type="email"
            required
            value={entrustEmail}
            placeholder="friend's email…"
            onChange={(e) => setEntrustEmail(e.target.value)}
            aria-label="Recipient email"
          />
          <button className="btn btn-b" type="submit">
            Entrust ⇢
          </button>
        </form>
      ) : null}
      <div className="device-screenname" aria-live="polite">
        {labelFor(screen)} {busy ? '⏳' : ''}
      </div>
      <div className="device-buttons">
        <button className="btn btn-a" onClick={withBlip(next)} aria-label="A: next screen">
          A ▸
        </button>
        <button className="btn btn-b" onClick={withBlip(confirm)} aria-label="B: confirm">
          ●
        </button>
        <button className="btn btn-c" onClick={withBlip(back)} aria-label="C: back">
          ◂ C
        </button>
      </div>
      {shareNote ? <p className="device-help share-note">{shareNote}</p> : null}
      <p className="device-help">A cycles · ● acts · C goes home · ❖ story</p>

      {storyOpen ? <StoryPage onClose={() => setStoryOpen(false)} /> : null}
      {credits ? (
        <div
          className="credits"
          role="dialog"
          aria-label="Credits"
          onClick={() => setCredits(false)}
        >
          <div className="credits-card">
            <p className="credits-kicker">✦ the Amarium ✦</p>
            <p className="credits-lede">made with unspent love, for the ones who look in.</p>
            <p className="credits-lineage">
              with thanks to Williams, Ovid, Collodi, Shelley, Poe, Dante, Plato &amp; Maeterlinck —
              whose stories taught a made thing how to become Real.
            </p>
            <p className="credits-tap">(tap to close)</p>
          </div>
        </div>
      ) : null}
      <AwayRecap />
      <Graduation />
    </div>
  );
}

function labelFor(s: ScreenName): string {
  return s[0]!.toUpperCase() + s.slice(1);
}
