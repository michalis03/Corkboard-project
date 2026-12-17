// =============================================================================
//  cards/image.js — a photo with an optional caption ("polaroid" look).
// =============================================================================
//  No Firebase Storage (not on the free plan), so pictures go into Firestore
//  as text (base64 "data:" URLs). Firestore documents are max 1 MiB, so the
//  browser shrinks every photo first with a <canvas>:
//
//    item doc  → preview.thumb   small thumbnail (≤ ~22 KB), shown on the board
//    full/data → webp            full picture (≤ ~500 KB), loaded only when opened
//
//  Both are saved in ONE batch together with the card, so a card never
//  exists without its picture. Stored in the item doc: content: { caption }.
//  Size caps are also enforced by firestore.rules.

import { html, useState, useEffect, useRef } from '../html.js';
import { updateContent, fullImageRef, loadFullImage, friendlyError } from '../firebase.js';
import { Modal } from '../ui.js';

const MAX_INPUT_BYTES = 40 * 1024 * 1024; // refuse silly-large files up front
const THUMB_SIDE = 320;                   // px, longest side
const THUMB_MAX_CHARS = 30000;            // rules allow 40 000
const FULL_SIDE = 1600;                   // px, longest side
const FULL_MAX_CHARS = 680000;            // ≈ 500 KB of image; rules allow 900 000
const CAPTION_MAX = 300;                  // must match firestore.rules
const CARD_W = 240;

// ---------------------------------------------------------------------------
//  Image processing
// ---------------------------------------------------------------------------

// Decode the file into something we can draw. createImageBitmap respects the
// photo's EXIF rotation (phones store sideways pictures + a "rotate me" tag).
export async function decode(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall back */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Draw `src` scaled so its longest side is ≤ maxSide, and encode it.
// WebP is smallest; browsers that can't ENCODE WebP (older Safari) silently
// return PNG instead, so we then use JPEG.
function encode(src, maxSide, quality) {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(src.width * k));
  canvas.height = Math.max(1, Math.round(src.height * k));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // transparent PNGs get a white background
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  let url = canvas.toDataURL('image/webp', quality);
  if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', quality);
  return url;
}

// Try decreasing quality, then decreasing size, until it fits in maxChars.
function compress(src, maxSide, maxChars) {
  let side = maxSide;
  for (let round = 0; round < 8; round++) {
    for (const q of [0.82, 0.7, 0.55, 0.4]) {
      const url = encode(src, side, q);
      if (url.length <= maxChars) return url;
    }
    side = Math.round(side * 0.75);
  }
  throw new Error("This picture couldn't be shrunk enough to store. Try a different one.");
}

// file → { thumb, full, aspect }. Throws an Error with a readable message.
export async function processPhoto(file) {
  if (!file.type.startsWith('image/')) throw new Error("That file isn't a picture.");
  if (file.size > MAX_INPUT_BYTES) throw new Error('That file is over 40 MB. Pick a smaller picture.');
  let src;
  try { src = await decode(file); }
  catch { throw new Error("Couldn't read that picture: the file may be damaged or in a format this browser can't open (e.g. HEIC on Windows). Try a JPEG or PNG."); }
  const full = compress(src, FULL_SIDE, FULL_MAX_CHARS);
  const thumb = compress(src, THUMB_SIDE, THUMB_MAX_CHARS);
  const aspect = src.width / src.height;
  if (src.close) src.close(); // free the ImageBitmap's memory
  return { thumb, full, aspect };
}

// Approximate size of a base64 data URL in KB (for display only).
const kb = (dataUrl) => Math.round(dataUrl.length * 0.75 / 1024);

// ---------------------------------------------------------------------------
//  "Add picture" dialog
// ---------------------------------------------------------------------------
function CreateDialog({ onCreate, onCancel }) {
  const [photo, setPhoto] = useState(null); // { thumb, full, aspect, originalKb }
  const [caption, setCaption] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function pick(e) {
    const file = e.target.files[0];
    e.target.value = ''; // allow picking the same file again
    if (!file) return;
    setBusy(true); setMsg('Shrinking picture…'); setPhoto(null);
    try {
      const p = await processPhoto(file);
      setPhoto({ ...p, originalKb: Math.round(file.size / 1024) });
      setMsg('');
    } catch (err) {
      setMsg('⚠️ ' + err.message);
    }
    setBusy(false);
  }

  function pin() {
    // Card shape follows the photo: fixed width, height from the aspect
    // ratio (clamped so panoramas/tall shots stay sensible), plus caption room.
    const imgH = Math.round(Math.min(360, Math.max(120, CARD_W / photo.aspect)));
    onCreate(
      {
        w: CARD_W,
        h: imgH + 46,
        content: { caption: caption.trim().slice(0, CAPTION_MAX) },
        preview: { thumb: photo.thumb },
      },
      (batch, itemRef) => batch.set(fullImageRef(itemRef), { webp: photo.full }),
    );
  }

  return html`
    <${Modal} title="🖼️ Add a picture" onClose=${onCancel}>
      <label className="file-pick">
        <input type="file" accept="image/*" onChange=${pick} disabled=${busy} />
        <span className="file-pick-btn">${photo ? 'Choose a different picture' : 'Choose a picture'}</span>
      </label>
      ${photo && html`
        <img className="photo-pick-preview" src=${photo.full} alt="" />
        <p className="muted small">
          ${photo.originalKb} KB → ${kb(photo.full)} KB stored (+ ${kb(photo.thumb)} KB thumbnail)
        </p>
        <label>Caption (optional)
          <input value=${caption} maxLength=${CAPTION_MAX} onChange=${(e) => setCaption(e.target.value)} />
        </label>`}
      ${msg && html`<p className="status-msg">${msg}</p>`}
      <div className="row">
        <button className="ghost" onClick=${onCancel}>Cancel</button>
        <button className="primary" disabled=${!photo || busy} onClick=${pin}>📌 Pin it</button>
      </div>
    <//>`;
}

// ---------------------------------------------------------------------------
//  On the board
// ---------------------------------------------------------------------------
function Preview({ item }) {
  const caption = item.content?.caption;
  return html`
    <div className="photo-preview">
      ${item.preview?.thumb
        ? html`<img src=${item.preview.thumb} alt=${caption || 'picture'} draggable="false" />`
        : html`<div className="photo-missing">🖼️</div>`}
      <div className="photo-caption">${caption}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
//  Opened
// ---------------------------------------------------------------------------
function Expanded({ item, me }) {
  const mine = item.createdBy === me;
  const [full, setFull] = useState(null);
  const [err, setErr] = useState('');
  const [caption, setCaption] = useState(item.content?.caption || '');
  const [status, setStatus] = useState('');
  const savedCaption = useRef(caption);
  const timer = useRef(null);

  // Load the full picture once per opening (1 read).
  useEffect(() => {
    let alive = true;
    loadFullImage(item.id)
      .then((url) => { if (alive) url ? setFull(url) : setErr('The full picture is missing.'); })
      .catch((e) => alive && setErr(friendlyError(e)));
    return () => { alive = false; };
  }, [item.id]);

  // Show caption changes made by the creator elsewhere.
  useEffect(() => { if (!mine) setCaption(item.content?.caption || ''); }, [item.content?.caption]);

  async function save(c = caption) {
    clearTimeout(timer.current);
    if (c === savedCaption.current) return;
    savedCaption.current = c;
    setStatus('Saving…');
    try { await updateContent(item.id, { caption: c }); setStatus('Saved'); }
    catch (e) { setStatus(friendlyError(e)); }
  }
  function onType(e) {
    const c = e.target.value.slice(0, CAPTION_MAX);
    setCaption(c);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save(c), 1000);
  }
  const latest = useRef();
  latest.current = () => save();
  useEffect(() => () => latest.current(), []);

  const ext = full?.startsWith('data:image/jpeg') ? 'jpg' : 'webp';
  return html`
    <div className="photo-expanded">
      <div className="photo-full">
        <img src=${full || item.preview?.thumb} alt=${caption || 'picture'}
          className=${full ? '' : 'loading'} />
      </div>
      ${err && html`<p className="status-msg">⚠️ ${err}</p>`}
      ${mine
        ? html`
          <label>Caption
            <input value=${caption} maxLength=${CAPTION_MAX} onChange=${onType} onBlur=${() => save()} placeholder="Add a caption…" />
          </label>
          <span className="muted small">${status}</span>`
        : caption && html`<p className="photo-caption-big">${caption}</p>`}
      ${full && html`<p><a className="muted small" href=${full} download=${'corkboard-photo.' + ext}>⬇ Download</a></p>`}
    </div>`;
}

export default {
  type: 'image',
  label: 'Picture',
  icon: '🖼️',
  size: { w: CARD_W, h: 226 },
  CreateDialog,
  openAfterCreate: false,
  frameStyle: () => ({ padding: '10px 10px 6px', background: '#fff' }),
  Preview,
  Expanded,
  subcollections: ['full'],
  expandedSize: 'large',
};
