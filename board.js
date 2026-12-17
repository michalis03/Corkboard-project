// =============================================================================
//  board.js — the pannable / zoomable corkboard and the cards on it.
// =============================================================================
//  How it works
//  ------------
//  <div .board>            fills the screen, catches pan / pinch / wheel
//    <div .world>          one big layer, moved with CSS
//                          transform: translate(x, y) scale(s)
//      <Card> …            each card is absolutely positioned at item.x/y in
//                          "world" coordinates (unaffected by zoom)
//
//  view = { x, y, s }: where the world's origin sits on screen (pixels) and
//  the zoom factor. Converting a screen point to a world point:
//      worldX = (screenX - view.x) / view.s
//
//  Input is done with Pointer Events, which cover mouse, pen AND touch with
//  one API. While dragging a card we only change local React state; the new
//  x/y is written to Firestore ONCE, when the finger/mouse is released.

import { html, useState, useEffect, useRef, useCallback, useMemo } from './html.js';
import { CARD_TYPES, CARD_TYPE_LIST } from './cards/index.js';
import { createItem, updateItem, deleteItem, friendlyError } from './firebase.js';
import { MIN_ZOOM, MAX_ZOOM } from './config.js';
import { Modal, Avatar } from './ui.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const VIEW_KEY = 'corkboard.view';

function loadView() {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY));
    if (v && isFinite(v.x) && isFinite(v.y) && isFinite(v.s)) return v;
  } catch { /* ignore */ }
  return { x: 40, y: 40, s: 1 };
}

// =============================================================================
export function Board({ items, members, me, onError }) {
  const boardRef = useRef(null);
  const [view, setViewState] = useState(loadView);
  const viewRef = useRef(view);           // always-current copy for event handlers
  const [openId, setOpenId] = useState(null);
  const [creating, setCreating] = useState(null); // card type showing a CreateDialog

  const setView = useCallback((v) => {
    viewRef.current = v;
    setViewState(v);
    localStorage.setItem(VIEW_KEY, JSON.stringify(v));
  }, []);

  // Highest z on the board: "bring to front" sets z = maxZ + 1.
  const maxZ = useMemo(() => items.reduce((m, it) => Math.max(m, it.z || 0), 0), [items]);

  // Zoom by `factor`, keeping the screen point (sx, sy) fixed under the cursor.
  const zoomAt = useCallback((factor, sx, sy) => {
    const v = viewRef.current;
    const s = clamp(v.s * factor, MIN_ZOOM, MAX_ZOOM);
    const k = s / v.s;
    setView({ s, x: sx - (sx - v.x) * k, y: sy - (sy - v.y) * k });
  }, [setView]);

  const centre = () => {
    const r = boardRef.current.getBoundingClientRect();
    return [r.width / 2, r.height / 2];
  };

  // ---- mouse wheel / trackpad ------------------------------------------------
  // Like Figma: two-finger scroll pans; Ctrl+wheel (or trackpad pinch, which
  // browsers report as Ctrl+wheel) zooms. Needs a non-passive listener so
  // we can stop the page from scrolling/zooming.
  useEffect(() => {
    const el = boardRef.current;
    const onWheel = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      } else {
        const v = viewRef.current;
        const unit = e.deltaMode === 1 ? 20 : 1; // lines → pixels
        setView({ ...v, x: v.x - e.deltaX * unit, y: v.y - e.deltaY * unit });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    // Stop Safari's own pinch-zoom of the whole page.
    const stop = (e) => e.preventDefault();
    document.addEventListener('gesturestart', stop);
    return () => {
      el.removeEventListener('wheel', onWheel);
      document.removeEventListener('gesturestart', stop);
    };
  }, [zoomAt, setView]);

  // ---- panning (1 pointer) and pinch-zoom (2 pointers) on the background ----
  const pointers = useRef(new Map()); // pointerId → {x, y}
  const gesture = useRef(null);

  function startGesture() {
    const pts = [...pointers.current.values()];
    const v = viewRef.current;
    if (pts.length === 1) {
      gesture.current = { kind: 'pan', sx: pts[0].x, sy: pts[0].y, v };
    } else if (pts.length >= 2) {
      const [a, b] = pts;
      gesture.current = {
        kind: 'pinch', v,
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2,
      };
    } else {
      gesture.current = null;
    }
  }

  function localPoint(e) {
    const r = boardRef.current.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onBgDown(e) {
    // Cards stop propagation, so anything arriving here is the background.
    boardRef.current.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, localPoint(e));
    startGesture();
  }

  function onBgMove(e) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, localPoint(e));
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (g.kind === 'pan') {
      setView({ ...g.v, x: g.v.x + pts[0].x - g.sx, y: g.v.y + pts[0].y - g.sy });
    } else if (pts.length >= 2) {
      const [a, b] = pts;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const s = clamp(g.v.s * dist / g.dist, MIN_ZOOM, MAX_ZOOM);
      // The world point that was under the fingers' midpoint stays under it.
      const wx = (g.mx - g.v.x) / g.v.s, wy = (g.my - g.v.y) / g.v.s;
      setView({ s, x: mx - wx * s, y: my - wy * s });
    }
  }

  function onBgUp(e) {
    pointers.current.delete(e.pointerId);
    startGesture(); // e.g. lifting one finger of a pinch continues as a pan
  }

  // ---- zoom buttons -----------------------------------------------------------
  const zoomBy = (f) => zoomAt(f, ...centre());

  // Fit every card on screen.
  function fitAll() {
    if (!items.length) return setView({ x: 40, y: 40, s: 1 });
    const r = boardRef.current.getBoundingClientRect();
    const minX = Math.min(...items.map((i) => i.x)), minY = Math.min(...items.map((i) => i.y));
    const maxX = Math.max(...items.map((i) => i.x + i.w)), maxY = Math.max(...items.map((i) => i.y + i.h));
    const pad = 60;
    const s = clamp(Math.min((r.width - pad * 2) / (maxX - minX), (r.height - pad * 2) / (maxY - minY)), MIN_ZOOM, 1.2);
    setView({ s, x: (r.width - (maxX - minX) * s) / 2 - minX * s, y: (r.height - (maxY - minY) * s) / 2 - minY * s });
  }

  // ---- creating cards ---------------------------------------------------------
  // New cards appear in the middle of what you're looking at, slightly
  // rotated for that pinned-paper look.
  function placement(def) {
    const v = viewRef.current;
    const [cx, cy] = centre();
    const jitter = () => Math.round((Math.random() - 0.5) * 60);
    return {
      x: Math.round((cx - v.x) / v.s - def.size.w / 2 + jitter()),
      y: Math.round((cy - v.y) / v.s - def.size.h / 2 + jitter()),
      w: def.size.w, h: def.size.h,
      rot: Math.round((Math.random() - 0.5) * 6 * 10) / 10,
      z: maxZ + 1,
    };
  }

  async function create(def, fields = {}, extraWrites) {
    try {
      const id = await createItem(me, { type: def.type, ...placement(def), ...fields }, extraWrites);
      // Open it straight away (e.g. so you can start typing a note), unless
      // the card type says not to (pictures: you've just seen it).
      if (def.openAfterCreate !== false) setOpenId(id);
    } catch (e) {
      onError(friendlyError(e));
    }
  }

  function onAdd(def) {
    if (def.CreateDialog) setCreating(def);
    else create(def, def.newItem ? def.newItem() : {});
  }

  // ---- moving / opening cards -------------------------------------------------
  const isTop = (item) => item.z >= maxZ && items.filter((i) => i.z === maxZ).length === 1;

  function onDrop(item, x, y) {
    const patch = { x: Math.round(x), y: Math.round(y) };
    if (!isTop(item)) patch.z = maxZ + 1;
    return updateItem(item.id, patch).catch((e) => onError(friendlyError(e)));
  }

  function onOpen(item) {
    if (!isTop(item)) updateItem(item.id, { z: maxZ + 1 }).catch(() => {});
    setOpenId(item.id);
  }

  // First visit on this device (no saved view yet): fit all cards on
  // screen once they have loaded, so a phone doesn't start on empty cork.
  const needsFirstFit = useRef(localStorage.getItem(VIEW_KEY) === null);
  useEffect(() => {
    if (needsFirstFit.current && items.length) {
      needsFirstFit.current = false;
      fitAll();
    }
  }, [items.length]);

  const getScale = useCallback(() => viewRef.current.s, []);
  const openItem = items.find((i) => i.id === openId);

  // Close the modal if the open card was deleted (by us or someone else).
  useEffect(() => { if (openId && !openItem) setOpenId(null); }, [openId, openItem]);

  // ---- render -------------------------------------------------------------------
  const gridSize = 40 * view.s;
  // Note: controls and modals sit OUTSIDE .board, so the board's pointer
  // capture (used for panning) never steals their clicks.
  return html`
   <div className="board-wrap">
    <div className="board" ref=${boardRef}
      style=${{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${gridSize * 6}px ${gridSize * 6}px` }}
      onPointerDown=${onBgDown} onPointerMove=${onBgMove}
      onPointerUp=${onBgUp} onPointerCancel=${onBgUp}>

      <div className="world" style=${{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}>
        ${items.map((item) => html`
          <${Card} key=${item.id} item=${item} member=${members[item.createdBy]}
            members=${members} me=${me}
            getScale=${getScale} onDrop=${onDrop} onOpen=${onOpen} />`)}
      </div>

      ${items.length === 0 && html`
        <div className="empty-hint">The board is empty. Add a card with the buttons below ↓</div>`}
    </div>

      <div className="zoom-controls">
        <button className="icon-btn" onClick=${() => zoomBy(1 / 1.25)} aria-label="Zoom out">−</button>
        <button className="zoom-pct" onClick=${() => zoomBy(1 / view.s)} title="Reset to 100%">${Math.round(view.s * 100)}%</button>
        <button className="icon-btn" onClick=${() => zoomBy(1.25)} aria-label="Zoom in">+</button>
        <button className="icon-btn" onClick=${fitAll} title="Fit all cards" aria-label="Fit all cards">⤢</button>
      </div>

      <div className="add-bar">
        ${CARD_TYPE_LIST.map((def) => html`
          <button key=${def.type} className="add-btn" onClick=${() => onAdd(def)}
            title=${'Add ' + def.label.toLowerCase()} aria-label=${'Add ' + def.label.toLowerCase()}>
            <span>${def.icon}</span><span className="add-label"> ${def.label}</span>
          </button>`)}
      </div>

      ${openItem && html`
        <${CardModal} item=${openItem} members=${members} me=${me}
          close=${() => setOpenId(null)} onError=${onError} />`}

      ${creating && html`
        <${creating.CreateDialog} me=${me} members=${members}
          onCancel=${() => setCreating(null)}
          onCreate=${(fields, extra) => { const d = creating; setCreating(null); create(d, fields, extra); }} />`}
   </div>`;
}

// =============================================================================
//  One card on the board.
// =============================================================================
function Card({ item, member, members, me, getScale, onDrop, onOpen }) {
  const def = CARD_TYPES[item.type];
  const [drag, setDrag] = useState(null); // {x, y} while being dragged
  const start = useRef(null);

  // When the database position changes (our drop arrived, or someone else
  // moved it), stop showing the local drag position.
  useEffect(() => { setDrag(null); }, [item.x, item.y]);

  function down(e) {
    if (e.button !== 0) return;      // left mouse button / touch / pen only
    e.stopPropagation();             // don't start panning the board
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: item.x, y: item.y, moved: false };
  }

  function move(e) {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.sx, dy = e.clientY - s.sy;
    if (!s.moved && Math.hypot(dx, dy) < 6) return; // small wobble = still a tap
    s.moved = true;
    const k = getScale();
    setDrag({ x: s.x + dx / k, y: s.y + dy / k });
  }

  function up(e) {
    const s = start.current;
    start.current = null;
    if (!s || s.id !== e.pointerId) return;
    if (s.moved) {
      const k = getScale();
      const nx = s.x + (e.clientX - s.sx) / k, ny = s.y + (e.clientY - s.sy) / k;
      if (Math.round(nx) === item.x && Math.round(ny) === item.y) { setDrag(null); return; }
      // The effect above clears `drag` once the new x/y arrives; this also
      // clears it if the write fails.
      onDrop(item, nx, ny).finally(() => setDrag(null));
    } else {
      onOpen(item);
    }
  }

  function cancel() { start.current = null; setDrag(null); }

  const x = drag ? drag.x : item.x;
  const y = drag ? drag.y : item.y;

  return html`
    <div className=${'card card-' + item.type + (drag ? ' dragging' : '')}
      tabIndex="0" role="button" aria-label=${(def?.label || 'Card') + ' by ' + (member?.name || 'someone')}
      onKeyDown=${(e) => { if (e.key === 'Enter') onOpen(item); }}
      style=${{
        left: x, top: y, width: item.w, height: item.h, zIndex: drag ? 1e9 : item.z,
        transform: `rotate(${drag ? 0 : item.rot || 0}deg)`,
        ...(def?.frameStyle ? def.frameStyle(item) : {}),
      }}
      onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${cancel}>
      <span className="pin" aria-hidden="true"></span>
      ${def
        ? html`<${def.Preview} item=${item} members=${members} me=${me} />`
        : html`<div className="muted">Unknown card type “${item.type}”. Reload the page?</div>`}
      <span className="card-avatar"><${Avatar} member=${member} size=${20} /></span>
    </div>`;
}

// =============================================================================
//  The opened card: modal on desktop, full screen on phones.
// =============================================================================
function CardModal({ item, members, me, close, onError }) {
  const def = CARD_TYPES[item.type];
  const author = members[item.createdBy];
  const mine = item.createdBy === me;
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!confirm(`Delete this ${def?.label.toLowerCase() || 'card'}? This can't be undone.`)) return;
    setBusy(true);
    try {
      await deleteItem(item.id, def?.subcollections || []);
      close();
    } catch (e) {
      onError(friendlyError(e));
      setBusy(false);
    }
  }

  const when = item.createdAt?.toDate ? item.createdAt.toDate().toLocaleString() : 'just now';
  const footer = html`
    <span className="by"><${Avatar} member=${author} size=${18} /> ${author?.name || 'Former member'} · ${when}</span>
    ${mine && html`<button className="danger" disabled=${busy} onClick=${remove}>${busy ? 'Deleting…' : 'Delete'}</button>`}`;

  return html`
    <${Modal} title=${(def?.icon || '') + ' ' + (def?.label || 'Card')} onClose=${close}
      size=${def?.expandedSize || 'small'} footer=${footer}>
      ${def
        ? html`<${def.Expanded} item=${item} members=${members} me=${me} close=${close} />`
        : html`<p>This card type isn't supported by this version of the app.</p>`}
    <//>`;
}
