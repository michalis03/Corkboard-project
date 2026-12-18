// =============================================================================
//  app.js — entry point: login screen → member check → board.
// =============================================================================
//  Flow:
//    1. Wait for Firebase Auth to tell us who (if anyone) is logged in.
//    2. Not logged in       → <Login>.
//    3. Logged in           → read your own /members doc (your account and the
//                             list of boards you're on). None → <NotMember>.
//    4. Pick the board: the last one used on this device, else the first.
//    5. Listen to that board's people and items → <Board>.
//
//  People on one board never see another board: the rules refuse it, and the
//  app only ever asks for the boards in your own list.

import { html, useState, useEffect } from './html.js';
import { createRoot } from 'react-dom/client';
import { NOT_CONFIGURED, USE_EMULATORS } from './config.js';
import {
  watchAuth, watchMyAccount, watchPeople, watchBoardInfo, watchItems, setBoard, setBoardTheme, logActivity,
  login, logout, resetPassword, friendlyError,
} from './firebase.js';
import { Board } from './board.js';
import { AdminPanel } from './admin.js';
import { Avatar, Modal } from './ui.js';
import { THEMES, DEFAULT_THEME, themeStyle, themeById, applyFrame } from './themes.js';

const LAST_BOARD_KEY = 'corkboard.board';

function App() {
  const [user, setUser] = useState(undefined);       // undefined = still checking
  const [account, setAccount] = useState(undefined); // undefined = loading, null = not a member
  const [chosen, setChosen] = useState(() => localStorage.getItem(LAST_BOARD_KEY));
  const [people, setPeople] = useState(null);        // people on the current board
  const [boardName, setBoardName] = useState('');
  const [boardTheme, setBoardTheme_] = useState(DEFAULT_THEME);
  const [items, setItems] = useState([]);
  const [badBoards, setBadBoards] = useState([]);    // in your list but the rules say no
  const [error, setError] = useState('');

  // 1. Who is logged in?
  useEffect(() => watchAuth(setUser), []);

  // 3. Your own account (also the membership check).
  useEffect(() => {
    setAccount(undefined);
    if (!user) return;
    setBadBoards([]);
    return watchMyAccount(user.uid, setAccount, (e) => {
      if (e.code === 'permission-denied') setAccount(null);
      else setError(friendlyError(e));
    });
  }, [user?.uid]);

  // 4. Which board? Only ever one from your own list.
  const boards = (account?.boards || []).filter((id) => !badBoards.includes(id));
  const boardId = boards.includes(chosen) ? chosen : boards[0] || null;
  function chooseBoard(id) {
    localStorage.setItem(LAST_BOARD_KEY, id);
    setChosen(id);
  }

  // 5. That board's people, name and cards.
  useEffect(() => {
    setPeople(null); setItems([]); setBoardName(''); setBoardTheme_(DEFAULT_THEME);
    if (!boardId) return;
    setBoard(boardId);
    // "Not allowed" here is handled by onPeopleErr below, so don't toast it.
    const onErr = (e) => { if (e.code !== 'permission-denied') setError(friendlyError(e)); };
    // Refused = you were taken off this board: skip it and use another.
    const onPeopleErr = (e) => {
      if (e.code === 'permission-denied') setBadBoards((b) => [...b, boardId]);
      else onErr(e);
    };
    const stops = [
      watchPeople(boardId, setPeople, onPeopleErr),
      watchBoardInfo(boardId, (b) => { setBoardName(b?.name || ''); setBoardTheme_(b?.theme || DEFAULT_THEME); }, onErr),
      watchItems(setItems, onErr),
    ];
    return () => stops.forEach((stop) => stop());
  }, [boardId, user?.uid]);

  // Auto-hide error messages.
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(''), 6000);
    return () => clearTimeout(t);
  }, [error]);

  let body;
  if (NOT_CONFIGURED && !USE_EMULATORS) body = html`<${NotConfigured} />`;
  else if (user === undefined) body = html`<div className="splash">📌 Loading…</div>`;
  else if (!user) body = html`<${Login} />`;
  else if (account === undefined) body = html`<div className="splash">📌 Loading…</div>`;
  else if (!account) body = html`<${NotMember} user=${user} />`;
  else if (!boardId && !account.admin) body = html`<${NoBoard} />`;
  else if (boardId && !people) body = html`<div className="splash">📌 Loading board…</div>`;
  else body = html`<${Main} me=${user.uid} account=${account} people=${people || {}}
    boardId=${boardId} boardName=${boardName} boardTheme=${boardTheme} boards=${boards} onChoose=${chooseBoard}
    items=${items} onError=${setError} />`;

  return html`
    ${body}
    ${error && html`<div className="toast" role="alert" onClick=${() => setError('')}>${error}</div>`}
    ${USE_EMULATORS && html`<div className="emu-badge">EMULATOR</div>`}`;
}

// ---------------------------------------------------------------------------
function Main({ me, account, people, boardId, boardName, boardTheme, boards, onChoose, items, onError }) {
  const [showAdmin, setShowAdmin] = useState(false);
  const [showThemes, setShowThemes] = useState(false);
  // The theme also recolours the frame around the board; back to cork on the way out.
  useEffect(() => { applyFrame(themeById(boardTheme)); }, [boardTheme]);
  useEffect(() => () => applyFrame(themeById(DEFAULT_THEME)), []);
  // Activity log: 'opened the board', once per board per browser visit.
  useEffect(() => {
    if (!boardId || !people) return;
    const key = 'corkboard.opened.' + me + '.' + boardId;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch { /* private mode */ }
    logActivity('open', '', { board: boardId });
  }, [boardId, !!people]);
  // How you appear on this board (falls back to your account's defaults).
  const meM = people[me] || account;
  return html`
    <div className="app">
      <header className="topbar">
        <div className="brand">📌 ${boards.length > 1
          ? html`<${BoardSwitcher} boards=${boards} current=${boardId} currentName=${boardName} onChoose=${onChoose} />`
          : boardName || 'Corkboard'}</div>
        <div className="who">
          ${boardId && html`<button className="ghost" onClick=${() => setShowThemes(true)} aria-label="Board theme" title="Board theme">🎨</button>`}
          ${account.admin && html`<button className="ghost" onClick=${() => setShowAdmin(true)} aria-label="Boards and people">👥<span className="hide-narrow"> Boards</span></button>`}
          <${Avatar} member=${meM} size=${26} />
          <span className="hide-narrow">${meM.name}</span>
          <button className="ghost" onClick=${logout}>Log out</button>
        </div>
      </header>
      ${boardId
        ? html`<${Board} key=${boardId} items=${items} members=${people} me=${me} theme=${boardTheme} onError=${onError} />`
        : html`<div className="splash">No boards yet. Open 👥 Boards to create one.</div>`}
      ${showThemes && html`<${ThemePicker} boardId=${boardId} current=${boardTheme} onError=${onError} onClose=${() => setShowThemes(false)} />`}
      ${showAdmin && html`<${AdminPanel} me=${me} account=${account} onClose=${() => setShowAdmin(false)} />`}
    </div>`;
}

// Pick the board's look. It changes for everyone on this board.
function ThemePicker({ boardId, current, onError, onClose }) {
  async function pick(id) {
    onClose(); // on a phone the picker covers the board: close it to show the result
    try { await setBoardTheme(boardId, id); } catch (e) { onError(friendlyError(e)); }
  }
  return html`
    <${Modal} title="🎨 Board theme" onClose=${onClose}>
      <p className="muted small">Changes the background for everyone on this board.</p>
      <div className="theme-grid">
        ${THEMES.map((t) => html`
          <button key=${t.id} className=${'theme-tile' + (t.id === current ? ' on' : '')}
            onClick=${() => pick(t.id)} aria-pressed=${t.id === current}>
            <span className="theme-swatch" style=${{ ...themeStyle(t, 0.5), boxShadow: `inset 0 0 0 5px ${t.frame}` }}></span>
            <span className="theme-name">${t.name}</span>
          </button>`)}
      </div>
    <//>`;
}

// A drop-down of the boards you're on. Names of the other boards are read one
// by one (each is a board you're on, so the rules allow it).
function BoardSwitcher({ boards, current, currentName, onChoose }) {
  const [names, setNames] = useState({});
  useEffect(() => {
    const stops = boards.map((id) => watchBoardInfo(id,
      (b) => setNames((n) => ({ ...n, [id]: b?.name || id })), () => {}));
    return () => stops.forEach((stop) => stop());
  }, [boards.join(',')]);
  return html`
    <select className="board-switcher" value=${current} aria-label="Board"
      onChange=${(e) => onChoose(e.target.value)}>
      ${boards.map((id) => html`<option key=${id} value=${id}>${id === current ? currentName || names[id] || '…' : names[id] || '…'}</option>`)}
    </select>`;
}

// ---------------------------------------------------------------------------
function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setMsg('');
    try { await login(email, password); }
    catch (err) { setMsg(friendlyError(err)); setBusy(false); }
  }

  async function forgot() {
    if (!email) return setMsg('Type your email above first.');
    try { await resetPassword(email); setMsg('If that email has an account, a reset link is on its way.'); }
    catch (err) { setMsg(friendlyError(err)); }
  }

  return html`
    <div className="center-page">
      <form className="login" onSubmit=${submit}>
        <h1>📌 Corkboard</h1>
        <p className="muted">A private board for friends. Accounts are made by the admin.</p>
        <label>Email<input type="email" autoComplete="username" required value=${email}
          onChange=${(e) => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value=${password}
          onChange=${(e) => setPassword(e.target.value)} /></label>
        <button className="primary" disabled=${busy}>${busy ? 'Logging in…' : 'Log in'}</button>
        <button type="button" className="link" onClick=${forgot}>Forgot password?</button>
        ${msg && html`<p className="status-msg">${msg}</p>`}
      </form>
    </div>`;
}

function NotMember({ user }) {
  return html`
    <div className="center-page">
      <div className="login">
        <h1>🚫 Not on the list</h1>
        <p>You're logged in as <strong>${user.email}</strong>, but this account isn't a member.</p>
        <p className="muted small">Ask the admin to add you. Your UID: <code>${user.uid}</code></p>
        <button className="primary" onClick=${logout}>Log out</button>
      </div>
    </div>`;
}

function NoBoard() {
  return html`
    <div className="center-page">
      <div className="login">
        <h1>📌 No board yet</h1>
        <p>Your account is ready, but you haven't been added to a board yet. Ask the admin.</p>
        <button className="primary" onClick=${logout}>Log out</button>
      </div>
    </div>`;
}

function NotConfigured() {
  return html`
    <div className="center-page">
      <div className="login">
        <h1>📌 Almost there</h1>
        <p>This Corkboard isn't connected to a Firebase project yet.</p>
        <p className="muted small">Paste your Firebase web-app config into <code>config.js</code> (see README → Setup).</p>
      </div>
    </div>`;
}

createRoot(document.getElementById('root')).render(html`<${App} />`);
