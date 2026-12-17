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
//  On touch screens a card must be held for a moment before it moves, so a
//  finger that lands on a card can still pan the board.

import { html, useState, useEffect, useRef, useCallback, useMemo } from './html.js';
import { CARD_TYPES, CARD_TYPE_LIST } from './cards/index.js';
import { createItem, updateItem, deleteItem, friendlyError } from './firebase.js';
import { MIN_ZOOM, MAX_ZOOM } from './config.js';
import { Modal, Avatar } from './ui.js';
import { themeById, themeStyle } from './themes.js';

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
export function Board({ items, members, me, theme, onError }) {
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

  // ---- touch / mouse gestures -------------------------------------------------
  //  Everything (background AND cards) is handled here, so one finger on a
  //  card can still pan the board on a phone:
  //
  //   Mouse / pen on a card:   press + move  → drag the card
  //   Finger on a card:        tap           → open it
  //                            move at once  → pan the board (like the background)
  //                            hold ~0.3 s   → the card "lifts" (phone buzzes);
  //                                            now moving drags the card
  //   Finger on background:    move → pan
  //   Two fingers anywhere:    pinch-zoom (and pan)
  //
  //  The board captures every pointer, so moves keep arriving here even when
  //  the finger slides off the card or the board.
  const HOLD_MS = 300;    // how long to hold a card before it lifts
  const SLOP = 8;         // px a finger may wobble and still count as a tap/hold
  const pointers = useRef(new Map()); // pointerId → {x, y} (board-local px)
  const gesture = useRef(null);
  const [drag, setDrag] = useState(null); // {id, x, y, dropped?} card being dragged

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

  // A finger/mouse went down on the background (item = null) or a card.
  function onDown(e, item = null) {
    if (e.button !== 0) return;              // left mouse button / touch / pen only
    const g = gesture.current;
    if (g && g.kind === 'card') return;      // already carrying a card: ignore other fingers
    boardRef.current.setPointerCapture(e.pointerId);
    const p = localPoint(e);
    pointers.current.set(e.pointerId, p);
    if (g && g.kind === 'press') clearTimeout(g.timer); // 2nd finger: a pinch, not a hold
    if (item && pointers.current.size === 1) {
      const touch = e.pointerType === 'touch';
      gesture.current = {
        kind: 'press', item, id: e.pointerId, sx: p.x, sy: p.y, v: viewRef.current, touch,
        timer: touch ? setTimeout(lift, HOLD_MS) : null,
      };
    } else {
      startGesture();
    }
  }

  // The hold timer fired: the finger stayed still, so pick the card up.
  function lift() {
    const g = gesture.current;
    if (!g || g.kind !== 'press') return;
    g.kind = 'card';
    if (navigator.vibrate) navigator.vibrate(15);
    setDrag({ id: g.item.id, x: g.item.x, y: g.item.y });
    markTipSeen();
  }

  function onMove(e) {
    if (!pointers.current.has(e.pointerId)) return;
    const p = localPoint(e);
    pointers.current.set(e.pointerId, p);
    let g = gesture.current;
    if (!g) return;

    if (g.kind === 'press') {
      if (Math.hypot(p.x - g.sx, p.y - g.sy) < (g.touch ? SLOP : 6)) return; // still a tap
      clearTimeout(g.timer);
      if (g.touch) {
        // Finger moved before the hold time: it's a pan, not a card drag.
        // Start from where the finger went down, so the board doesn't jump.
        g = gesture.current = { kind: 'pan', sx: g.sx, sy: g.sy, v: g.v };
      } else {
        g.kind = 'card';                     // mouse: drag straight away
      }
    }

    if (g.kind === 'card') {
      if (e.pointerId !== g.id) return;
      const k = viewRef.current.s;
      setDrag({ id: g.item.id, x: g.item.x + (p.x - g.sx) / k, y: g.item.y + (p.y - g.sy) / k });
    } else if (g.kind === 'pan') {
      const pt = [...pointers.current.values()][0];
      setView({ ...g.v, x: g.v.x + pt.x - g.sx, y: g.v.y + pt.y - g.sy });
    } else if (g.kind === 'pinch') {
      const pts = [...pointers.current.values()];
      if (pts.length < 2) return;
      const [a, b] = pts;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const s = clamp(g.v.s * dist / g.dist, MIN_ZOOM, MAX_ZOOM);
      // The world point that was under the fingers' midpoint stays under it.
      const wx = (g.mx - g.v.x) / g.v.s, wy = (g.my - g.v.y) / g.v.s;
      setView({ s, x: mx - wx * s, y: my - wy * s });
    }
  }

  function onUp(e) {
    if (!pointers.current.has(e.pointerId)) return;
    const p = localPoint(e);
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    const cancelled = e.type === 'pointercancel';

    if (g && (g.kind === 'press' || g.kind === 'card') && g.id === e.pointerId) {
      clearTimeout(g.timer);
      gesture.current = null;
      // Use the freshest copy of the card (it may have changed meanwhile).
      const item = items.find((i) => i.id === g.item.id) || g.item;
      if (g.kind === 'press') {
        if (!cancelled) onOpen(item);        // a tap
      } else if (cancelled) {
        setDrag(null);
      } else {
        const k = viewRef.current.s;
        const nx = Math.round(g.item.x + (p.x - g.sx) / k);
        const ny = Math.round(g.item.y + (p.y - g.sy) / k);
        if (nx === item.x && ny === item.y) { setDrag(null); return; }
        // Keep showing the dropped position until Firestore reports it
        // (see the effect below); also clear it if the write fails.
        setDrag({ id: item.id, x: nx, y: ny, dropped: true });
        onDrop(item, nx, ny).finally(() => setDrag((d) => (d && d.id === item.id && d.dropped ? null : d)));
      }
      if (pointers.current.size) startGesture();
      return;
    }
    startGesture(); // e.g. lifting one finger of a pinch continues as a pan
  }

  // Once the database has the dropped position, stop overriding it.
  useEffect(() => {
    if (!drag?.dropped) return;
    const it = items.find((i) => i.id === drag.id);
    if (!it || (it.x === drag.x && it.y === drag.y)) setDrag(null);
  }, [items, drag]);

  // One-time tip for touch screens: how to move a card.
  const isTouch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const [tipSeen, setTipSeen] = useState(() => localStorage.getItem('corkboard.tipSeen') === '1');
  function markTipSeen() { localStorage.setItem('corkboard.tipSeen', '1'); setTipSeen(true); }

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

  const openItem = items.find((i) => i.id === openId);

  // Close the modal if the open card was deleted (by us or someone else).
  useEffect(() => { if (openId && !openItem) setOpenId(null); }, [openId, openItem]);

  // ---- render -------------------------------------------------------------------
  const look = themeById(theme);
  // Note: controls and modals sit OUTSIDE .board, so the board's pointer
  // capture (used for panning) never steals their clicks.
  return html`
   <div className="board-wrap">
    <div className="board" ref=${boardRef}
      style=${themeStyle(look, view.s, view.x, view.y)}
      onPointerDown=${(e) => onDown(e)} onPointerMove=${onMove}
      onPointerUp=${onUp} onPointerCancel=${onUp}>

      <div className="world" style=${{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}>
        ${items.map((item) => html`
          <${Card} key=${item.id} item=${item} member=${members[item.createdBy]}
            members=${members} me=${me} drag=${drag && drag.id === item.id ? drag : null}
            onDown=${onDown} onOpen=${onOpen} />`)}
      </div>

      ${items.length === 0 && html`
        <div className="empty-hint" style=${{ color: look.hint }}>The board is empty. Add something with the ＋ button ↘</div>`}
    </div>

      ${isTouch && !tipSeen && items.length > 0 && html`
        <div className="touch-tip" role="status">
          <span>Drag to look around · pinch to zoom · <b>press and hold</b> a card to move it</span>
          <button className="icon-btn" onClick=${markTipSeen} aria-label="Dismiss tip">✕</button>
        </div>`}

      <div className="zoom-controls">
        <button className="icon-btn" onClick=${() => zoomBy(1 / 1.25)} aria-label="Zoom out">−</button>
        <button className="zoom-pct" onClick=${() => zoomBy(1 / view.s)} title="Reset to 100%">${Math.round(view.s * 100)}%</button>
        <button className="icon-btn" onClick=${() => zoomBy(1.25)} aria-label="Zoom in">+</button>
        <button className="icon-btn" onClick=${fitAll} title="Fit all cards" aria-label="Fit all cards">⤢</button>
      </div>

      <${AddMenu} onAdd=${onAdd} />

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
//  The ＋ button (bottom right). Tap it and every card type fans out above it.
// =============================================================================
function AddMenu({ onAdd }) {
  const [open, setOpen] = useState(false);

  // Escape closes it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return html`
    ${open && html`<div className="add-scrim" onPointerDown=${() => setOpen(false)}></div>`}
    <div className=${'add-menu' + (open ? ' open' : '')}>
      ${open && html`
        <ul className="add-options" role="menu">
          ${CARD_TYPE_LIST.map((def, i) => html`
            <li key=${def.type} style=${{ animationDelay: (CARD_TYPE_LIST.length - 1 - i) * 25 + 'ms' }}>
              <button className="add-option" role="menuitem"
                onClick=${() => { setOpen(false); onAdd(def); }}>
                <span className="add-option-label">${def.label}</span>
                <span className="add-option-icon">${def.icon}</span>
              </button>
            </li>`)}
        </ul>`}
      <button className="add-fab" onClick=${() => setOpen(!open)}
        aria-expanded=${open} aria-label=${open ? 'Close add menu' : 'Add something'}>＋</button>
    </div>`;
}

// =============================================================================
//  One card on the board.
// =============================================================================
function Card({ item, member, members, me, drag, onDown, onOpen }) {
  // Pointer handling lives in Board (see "touch / mouse gestures"); the card
  // just reports where it was pressed. `drag` is set while it's being moved.
  const def = CARD_TYPES[item.type];
  const x = drag ? drag.x : item.x;
  const y = drag ? drag.y : item.y;
  const lifted = drag && !drag.dropped;

  return html`
    <div className=${'card card-' + item.type + (lifted ? ' dragging' : '')}
      tabIndex="0" role="button" aria-label=${(def?.label || 'Card') + ' by ' + (member?.name || 'someone')}
      onKeyDown=${(e) => { if (e.key === 'Enter') onOpen(item); }}
      onContextMenu=${(e) => e.preventDefault()}
      style=${{
        left: x, top: y, width: item.w, height: item.h, zIndex: drag ? 1e9 : item.z,
        transform: lifted ? 'rotate(0deg) scale(1.04)' : `rotate(${item.rot || 0}deg)`,
        ...(def?.frameStyle ? def.frameStyle(item) : {}),
      }}
      onPointerDown=${(e) => { e.stopPropagation(); onDown(e, item); }}>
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
