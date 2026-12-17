// =============================================================================
//  themes.js — looks for a board's background: colours and patterns.
// =============================================================================
//  A board's theme is stored on its doc: board/{id}.theme = 'cork' | …
//  Anyone on the board can change it (the rules allow only that field), and
//  it changes for everyone on that board.
//
//  Each theme is a background colour plus CSS gradient layers. `tile` is the
//  size, in board pixels, of one repeat of the pattern; the board scales it
//  with the zoom so the pattern moves and zooms with the cards.
//  `fixed`: one big gradient that stays put instead of a repeating pattern.
//  `frame` colours the top bar and the edge around the board (white text on it,
//  so keep it dark).
//  `hint` is the colour of the "board is empty" text on top of it.

export const DEFAULT_THEME = 'cork';

export const THEMES = [
  {
    id: 'cork', frame: '#5c3d22', name: 'Cork', colour: '#c69c6d', tile: 240, hint: '#fffc',
    image: `radial-gradient(circle at 20% 30%, #0000000f 1px, transparent 2px),
      radial-gradient(circle at 70% 60%, #ffffff14 1px, transparent 2px),
      radial-gradient(circle at 40% 80%, #00000012 1.5px, transparent 2.5px)`,
  },
  {
    id: 'dark-cork', frame: '#3b2614', name: 'Dark cork', colour: '#7a5534', tile: 240, hint: '#fffc',
    image: `radial-gradient(circle at 25% 35%, #00000026 1.5px, transparent 2.5px),
      radial-gradient(circle at 65% 70%, #ffffff12 1px, transparent 2px),
      radial-gradient(circle at 85% 20%, #0000001f 1px, transparent 2px)`,
  },
  {
    id: 'chalkboard', frame: '#6b4a2e', name: 'Chalkboard', colour: '#2f4a3a', tile: 300, hint: '#ffffffd9',
    image: `radial-gradient(ellipse at 30% 40%, #ffffff10 0, transparent 60%),
      radial-gradient(ellipse at 75% 70%, #ffffff0a 0, transparent 50%)`,
  },
  {
    id: 'graph', frame: '#3d5a80', name: 'Graph paper', colour: '#f6f7f2', tile: 40, hint: '#0008',
    image: `linear-gradient(#5b8bd433 1px, transparent 1px),
      linear-gradient(90deg, #5b8bd433 1px, transparent 1px)`,
  },
  {
    id: 'notebook', frame: '#2f4f6f', name: 'Notebook', colour: '#fbfaf3', tile: 32, hint: '#0008',
    image: `linear-gradient(transparent 31px, #6aa0e04d 31px)`,
  },
  {
    id: 'dots', frame: '#b0446a', name: 'Polka dots', colour: '#ffd6e0', tile: 36, hint: '#0008',
    image: `radial-gradient(circle at 50% 50%, #ffffffcc 5px, transparent 6px)`,
  },
  {
    id: 'stripes', frame: '#2d6f8e', name: 'Deckchair', colour: '#bfe3f2', tile: 60, hint: '#0008',
    image: `linear-gradient(90deg, #ffffff99 50%, transparent 50%)`,
  },
  {
    id: 'checks', frame: '#a83232', name: 'Picnic', colour: '#fbeaea', tile: 48, hint: '#0008',
    image: `linear-gradient(90deg, #e0525240 50%, transparent 50%),
      linear-gradient(#e0525240 50%, transparent 50%)`,
  },
  {
    id: 'felt', frame: '#5a3a1e', name: 'Pool table', colour: '#1f7a4d', tile: 240, hint: '#ffffffd9',
    image: `radial-gradient(circle at 20% 30%, #00000014 1px, transparent 2px),
      radial-gradient(circle at 60% 75%, #ffffff0d 1px, transparent 2px),
      radial-gradient(ellipse at 50% 50%, #ffffff0f 0, transparent 70%)`,
  },
  {
    id: 'night', frame: '#2a3358', name: 'Night sky', colour: '#141b33', tile: 200, hint: '#ffffffd9',
    image: `radial-gradient(circle at 15% 20%, #fff 1px, transparent 1.5px),
      radial-gradient(circle at 70% 35%, #ffffffb3 1px, transparent 1.5px),
      radial-gradient(circle at 40% 70%, #fff9 1.5px, transparent 2px),
      radial-gradient(circle at 85% 85%, #ffffffcc 1px, transparent 1.5px),
      radial-gradient(circle at 55% 10%, #ffffff80 1px, transparent 1.5px)`,
  },
  {
    id: 'wood', frame: '#3e2a18', name: 'Wood', colour: '#b07a48', tile: 120, hint: '#fffc',
    image: `linear-gradient(#00000014 2px, transparent 2px),
      linear-gradient(#ffffff0d 50%, transparent 50%)`,
  },
  {
    id: 'mint', frame: '#2f7a5d', name: 'Mint', colour: '#cdeee0', tile: 240, hint: '#0008', image: 'none',
  },
  {
    id: 'sunset', frame: '#7b3f61', name: 'Sunset', colour: '#f6b17a', tile: 0, fixed: true, hint: '#fffc',
    image: `linear-gradient(160deg, #f6d365 0%, #fda085 50%, #f093fb 100%)`,
  },
];

export const themeById = (id) => THEMES.find((t) => t.id === id) || THEMES[0];

// Inline style for a background showing theme `t` at zoom `s`, offset (x, y).
export function themeStyle(t, s = 1, x = 0, y = 0) {
  if (t.fixed) return { backgroundColor: t.colour, backgroundImage: t.image, backgroundSize: 'cover', backgroundPosition: 'center' };
  const size = t.tile * s;
  return {
    backgroundColor: t.colour,
    backgroundImage: t.image,
    backgroundSize: `${size}px ${size}px`,
    backgroundPosition: `${x}px ${y}px`,
  };
}

// Recolour the frame (top bar, board edge, page) and the phone's browser bar.
export function applyFrame(t) {
  document.documentElement.style.setProperty('--frame', t.frame);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.frame);
}
