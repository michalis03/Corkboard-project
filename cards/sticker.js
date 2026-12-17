// =============================================================================
//  cards/sticker.js — a picture with no background, stuck straight on the cork.
// =============================================================================
//  Best with a PNG/WebP that has a transparent background (a cut-out): it
//  shows with no card around it, a white die-cut edge and a soft shadow, like
//  a real sticker. A picture WITH a background still works, it just looks
//  like a square sticker.
//
//  Stored in the item doc only: preview.thumb (a small WebP, or PNG where the
//  browser can't make WebP, both keep transparency). No content, no
//  sub-collections. Size cap is enforced by firestore.rules.

import { html, useState } from '../html.js';
import { Modal } from '../ui.js';
import { decode } from './image.js';

const MAX_INPUT_BYTES = 40 * 1024 * 1024;
const SIDE = 420;            // px, longest side
const MAX_CHARS = 30000;     // rules allow 40 000
const BOARD_SIDE = 170;      // longest side on the board, in board px

// Crop away fully transparent edges, so the sticker's size fits its shape.
// Returns { canvas, transparent } where transparent = it had see-through pixels.
function trimmed(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let top = height, left = width, right = -1, bottom = -1, transparent = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * 4 + 3];
      if (a < 250) transparent = true;
      if (a > 8) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) throw new Error('That picture is completely see-through.');
  const out = document.createElement('canvas');
  out.width = right - left + 1; out.height = bottom - top + 1;
  out.getContext('2d').drawImage(c, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return { canvas: out, transparent };
}

// Scale to ≤ side and encode keeping transparency (WebP, else PNG).
function encode(src, side, quality) {
  const k = Math.min(1, side / Math.max(src.width, src.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(src.width * k));
  c.height = Math.max(1, Math.round(src.height * k));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  let url = c.toDataURL('image/webp', quality);
  if (!url.startsWith('data:image/webp')) url = c.toDataURL('image/png');
  return url;
}

export async function processSticker(file) {
  if (!file.type.startsWith('image/')) throw new Error("That file isn't a picture.");
  if (file.size > MAX_INPUT_BYTES) throw new Error('That file is over 40 MB. Pick a smaller picture.');
  let src;
  try { src = await decode(file); }
  catch { throw new Error("Couldn't read that picture. Try a PNG with a transparent background."); }
  // Work on a reasonably sized copy (trimming a 12-megapixel photo pixel by
  // pixel would be slow).
  const pre = document.createElement('canvas');
  const k = Math.min(1, 1200 / Math.max(src.width, src.height));
  pre.width = Math.round(src.width * k); pre.height = Math.round(src.height * k);
  pre.getContext('2d').drawImage(src, 0, 0, pre.width, pre.height);
  if (src.close) src.close();
  const { canvas, transparent } = trimmed(pre);
  let side = SIDE;
  for (let round = 0; round < 8; round++) {
    for (const q of [0.85, 0.7, 0.55]) {
      const url = encode(canvas, side, q);
      if (url.length <= MAX_CHARS) return { url, aspect: canvas.width / canvas.height, transparent };
    }
    side = Math.round(side * 0.8);
  }
  throw new Error("This picture couldn't be shrunk enough to store. Try a smaller one.");
}

// Board size from the picture's shape.
function sizeFor(aspect) {
  return aspect >= 1
    ? { w: BOARD_SIDE, h: Math.max(50, Math.round(BOARD_SIDE / aspect)) }
    : { w: Math.max(50, Math.round(BOARD_SIDE * aspect)), h: BOARD_SIDE };
}

// ---------------------------------------------------------------------------
function CreateDialog({ onCreate, onCancel }) {
  const [st, setSt] = useState(null); // { url, aspect, transparent }
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function pick(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setMsg('Making the sticker…'); setSt(null);
    try { setSt(await processSticker(file)); setMsg(''); }
    catch (err) { setMsg('⚠️ ' + err.message); }
    setBusy(false);
  }

  return html`
    <${Modal} title="🏷️ Add a sticker" onClose=${onCancel}>
      <p className="muted small">Best with a picture that has no background (a transparent PNG), e.g. a cut-out you made on your phone.</p>
      <label className="file-pick">
        <input type="file" accept="image/png,image/webp,image/gif,image/*" onChange=${pick} disabled=${busy} />
        <span className="file-pick-btn">${st ? 'Choose a different picture' : 'Choose a picture'}</span>
      </label>
      ${st && html`
        <div className="sticker-pick-preview"><img className="sticker-img" src=${st.url} alt="" /></div>
        ${!st.transparent && html`<p className="muted small">This picture has a background, so it will be a square sticker.</p>`}`}
      ${msg && html`<p className="status-msg">${msg}</p>`}
      <div className="row">
        <button className="ghost" onClick=${onCancel}>Cancel</button>
        <button className="primary" disabled=${!st || busy}
          onClick=${() => onCreate({ ...sizeFor(st.aspect), preview: { thumb: st.url } })}>Stick it</button>
      </div>
    <//>`;
}

function Preview({ item }) {
  return item.preview?.thumb
    ? html`<img className="sticker-img" src=${item.preview.thumb} alt="sticker" draggable="false" />`
    : html`<div className="photo-missing">🏷️</div>`;
}

function Expanded({ item }) {
  const ext = item.preview?.thumb?.startsWith('data:image/png') ? 'png' : 'webp';
  return html`
    <div className="sticker-expanded">
      <img className="sticker-img" src=${item.preview?.thumb} alt="sticker" />
      ${item.preview?.thumb && html`<p><a className="muted small" href=${item.preview.thumb} download=${'corkboard-sticker.' + ext}>⬇ Download</a></p>`}
    </div>`;
}

export default {
  type: 'sticker',
  label: 'Sticker',
  icon: '🏷️',
  size: { w: BOARD_SIDE, h: BOARD_SIDE },
  CreateDialog,
  openAfterCreate: false,
  // No card: just the cut-out picture on the cork.
  frameStyle: () => ({ background: 'transparent', boxShadow: 'none', padding: 0 }),
  Preview,
  Expanded,
  subcollections: [],
  expandedSize: 'small',
};
