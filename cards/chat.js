// =============================================================================
//  cards/chat.js — a live group chat.
// =============================================================================
//  Where things live:
//    items/{id}.content   = { title }                 (creator may rename)
//    items/{id}.preview   = { text, uid, ts, mid }    last message, for the board
//    items/{id}/messages  = { uid, text, ts }         only listened to while open
//
//  Unread dot: each device remembers in localStorage when you last looked at
//  each chat. If the last message is newer (and not yours) → dot. This costs
//  no database writes, but it is per device: reading on the phone doesn't
//  clear the dot on the PC.

import { html, useState, useEffect, useRef, useSyncExternalStore } from '../html.js';
import { watchMessages, sendMessage, deleteMessage, updateContent, friendlyError } from '../firebase.js';
import { Avatar } from '../ui.js';

const MAX_LEN = 2000;     // must match firestore.rules
const PAGE = 50;          // messages loaded per "page"
const TITLE_MAX = 80;     // must match firestore.rules

// ---------------------------------------------------------------------------
//  "Last read" store (localStorage), shared by all chat cards on this device
// ---------------------------------------------------------------------------
const READ_KEY = 'corkboard.chatRead';
const listeners = new Set();
let readMap = {};
try { readMap = JSON.parse(localStorage.getItem(READ_KEY)) || {}; } catch { /* ignore */ }

function markRead(id, millis) {
  if ((readMap[id] || 0) >= millis) return;
  readMap = { ...readMap, [id]: millis };
  localStorage.setItem(READ_KEY, JSON.stringify(readMap));
  listeners.forEach((l) => l());
}
// Another tab on this device marked something read → update here too.
window.addEventListener('storage', (e) => {
  if (e.key !== READ_KEY) return;
  try { readMap = JSON.parse(e.newValue) || {}; } catch { readMap = {}; }
  listeners.forEach((l) => l());
});
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
const useLastRead = (id) => useSyncExternalStore(subscribe, () => readMap[id] || 0);

// ---------------------------------------------------------------------------
//  Helpers
// ---------------------------------------------------------------------------
const millisOf = (ts) => (ts?.toMillis ? ts.toMillis() : Date.now());

function timeLabel(ts) {
  if (!ts?.toDate) return '';
  const d = ts.toDate();
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// ---------------------------------------------------------------------------
//  On the board
// ---------------------------------------------------------------------------
function Preview({ item, members, me }) {
  const p = item.preview || {};
  const lastRead = useLastRead(item.id);
  const unread = p.text && p.uid !== me && millisOf(p.ts) > lastRead;
  const who = p.uid === me ? 'You' : members[p.uid]?.name || 'Someone';
  return html`
    <div className="chat-preview">
      <div className="chat-title">💬 ${item.content?.title || 'Chat'}</div>
      ${p.text
        ? html`<div className=${'chat-last' + (unread ? ' unread' : '')}><b>${who}:</b> ${p.text}</div>
               <div className="chat-when muted">${timeLabel(p.ts)}</div>`
        : html`<div className="chat-last muted">No messages yet — tap to start</div>`}
      ${unread && html`<span className="badge-dot unread-dot" title="New messages"></span>`}
    </div>`;
}

// ---------------------------------------------------------------------------
//  Opened
// ---------------------------------------------------------------------------
function Expanded({ item, members, me }) {
  const [count, setCount] = useState(PAGE);
  const [msgs, setMsgs] = useState(null);   // null = loading
  const [hasMore, setHasMore] = useState(false);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const listRef = useRef(null);
  const stickToBottom = useRef(true);       // follow new messages unless scrolled up
  const keepScroll = useRef(null);          // restore position after "load older"

  // Listen to the newest `count` messages while open.
  useEffect(() => watchMessages(item.id, count,
    (list, more) => { setMsgs(list); setHasMore(more); },
    (e) => setErr(friendlyError(e))), [item.id, count]);

  // Opening the chat = reading it.
  useEffect(() => {
    if (msgs?.length) markRead(item.id, millisOf(msgs[msgs.length - 1].ts));
    else if (msgs) markRead(item.id, Date.now());
  }, [msgs, item.id]);

  // Scrolling: stay at the bottom for new messages; keep place when loading older.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (keepScroll.current != null) {
      el.scrollTop = el.scrollHeight - keepScroll.current;
      keepScroll.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [msgs]);

  function onScroll(e) {
    const el = e.currentTarget;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  }

  function loadOlder() {
    keepScroll.current = listRef.current.scrollHeight - listRef.current.scrollTop;
    setCount((c) => c + PAGE);
  }

  async function send(e) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText('');
    stickToBottom.current = true;
    try { await sendMessage(item.id, me, t.slice(0, MAX_LEN)); }
    catch (er) { setErr(friendlyError(er)); setText(t); }
  }

  // Enter sends, Shift+Enter makes a new line.
  function onKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  }

  async function remove(m) {
    if (!confirm('Delete this message?')) return;
    // If it's the message shown on the board, show the one before it instead.
    let newPreview = null;
    if (item.preview?.mid === m.id) {
      const prev = msgs.filter((x) => x.id !== m.id).at(-1);
      newPreview = prev
        ? { text: prev.text.slice(0, 120), uid: prev.uid, ts: prev.ts, mid: prev.id }
        : {};
    }
    try { await deleteMessage(item.id, m.id, newPreview); }
    catch (er) { setErr(friendlyError(er)); }
  }

  return html`
    <div className="chat-expanded">
      <${ChatTitle} item=${item} me=${me} />
      <div className="chat-list" ref=${listRef} onScroll=${onScroll}>
        ${hasMore && html`<button className="ghost load-older" onClick=${loadOlder}>Load older messages</button>`}
        ${msgs === null && html`<p className="muted">Loading…</p>`}
        ${msgs?.length === 0 && html`<p className="muted chat-empty">No messages yet. Say hi 👋</p>`}
        ${msgs?.map((m, i) => {
          const mine = m.uid === me;
          const firstOfRun = i === 0 || msgs[i - 1].uid !== m.uid;
          const member = members[m.uid];
          return html`
            <div key=${m.id} className=${'msg' + (mine ? ' mine' : '') + (firstOfRun ? ' first' : '')}>
              ${!mine && html`<span className="msg-avatar">${firstOfRun && html`<${Avatar} member=${member} size=${26} />`}</span>`}
              <div className="bubble" style=${mine ? null : { borderColor: member?.colour || '#ccc' }}>
                ${!mine && firstOfRun && html`<div className="msg-name" style=${{ color: member?.colour }}>${member?.name || 'Former member'}</div>`}
                <div className="msg-text">${m.text}</div>
                <div className="msg-meta">
                  ${m.pending ? 'sending…' : timeLabel(m.ts)}
                  ${mine && !m.pending && html`<button className="msg-del" onClick=${() => remove(m)} aria-label="Delete message">✕</button>`}
                </div>
              </div>
            </div>`;
        })}
      </div>
      ${err && html`<p className="status-msg" onClick=${() => setErr('')}>⚠️ ${err}</p>`}
      <form className="composer" onSubmit=${send}>
        <textarea value=${text} rows="1" maxLength=${MAX_LEN} placeholder="Message…"
          onChange=${(e) => setText(e.target.value)} onKeyDown=${onKey} aria-label="Message"></textarea>
        <button className="primary" disabled=${!text.trim()} aria-label="Send"
          onPointerDown=${(e) => e.preventDefault() /* keep focus (and the phone keyboard) in the message box */}>➤</button>
      </form>
    </div>`;
}

// The chat's name; the creator can rename it.
function ChatTitle({ item, me }) {
  const mine = item.createdBy === me;
  const [title, setTitle] = useState(item.content?.title || 'Chat');
  useEffect(() => { setTitle(item.content?.title || 'Chat'); }, [item.content?.title]);
  if (!mine) return html`<h3 className="chat-name">${title}</h3>`;
  const save = () => {
    const t = title.trim().slice(0, TITLE_MAX) || 'Chat';
    if (t !== item.content?.title) updateContent(item.id, { title: t }).catch(() => {});
  };
  return html`
    <input className="chat-name-input" value=${title} maxLength=${TITLE_MAX} aria-label="Chat name"
      onChange=${(e) => setTitle(e.target.value)} onBlur=${save}
      onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />`;
}

export default {
  type: 'chat',
  label: 'Chat',
  icon: '💬',
  size: { w: 220, h: 150 },
  newItem: () => ({ content: { title: 'Group chat' } }),
  frameStyle: () => ({ background: '#eef6ff' }),
  Preview,
  Expanded,
  subcollections: ['messages'],
  expandedSize: 'large',
};
