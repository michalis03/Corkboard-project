// =============================================================================
//  admin.js — "Boards & people" panel, shown only to the admin.
// =============================================================================
//  Boards tab:
//    • create a board (you're put on it), rename it
//    • see who's on a board, change their name / colour on that board,
//      take them off it (access ends at once, their cards stay)
//    • add an existing account, or make a new login straight onto the board
//  Accounts tab:
//    • every login: email, UID, which boards; default name / colour, admin
//    • send a password-reset email, delete an account (off every board)
//  Activity tab:
//    • who did what, newest first: logins, cards added / edited / deleted,
//      votes, chat (not the messages), chess moves, themes, board changes.
//      Filter by board or person; clear the whole log.
//  Setup banner:
//    • shown once, when no account is on any board yet (right after the move
//      to multiple boards): puts everyone on the existing board.
//
//  Hiding this panel from non-admins is just convenience: firestore.rules is
//  what actually stops anyone else from writing boards, people or accounts.

import { html, useState, useEffect } from './html.js';
import { Modal, Avatar } from './ui.js';
import {
  watchAccounts, watchBoards, watchPeople, saveMember, addToBoard, updatePerson,
  removeFromBoard, createBoard, renameBoard, deleteAccount, createMemberAccount,
  migrateDefaultBoard, addAccountByUid, resetPassword, friendlyError,
  watchActivity, clearActivity,
} from './firebase.js';
import { MEMBER_COLOURS } from './config.js';

export function AdminPanel({ me, account, onClose }) {
  const [tab, setTab] = useState('boards');
  const [accounts, setAccounts] = useState(null);
  const [boards, setBoards] = useState([]);
  const [msg, setMsg] = useState('');

  useEffect(() => watchAccounts(setAccounts, (e) => setMsg('⚠️ ' + friendlyError(e))), []);
  useEffect(() => watchBoards(setBoards, (e) => setMsg('⚠️ ' + friendlyError(e))), []);

  // Run an async action and show its outcome as a message.
  async function run(fn, ok) {
    setMsg('Working…');
    try { await fn(); setMsg(ok); } catch (e) { setMsg('⚠️ ' + friendlyError(e)); }
  }

  const needsSetup = accounts && Object.values(accounts).every((a) => !a.boards || a.boards.length === 0);

  return html`
    <${Modal} title="👥 Boards & people" onClose=${onClose} size="large">
      ${needsSetup && html`
        <div className="add-member setup-banner">
          <h3>One-time setup</h3>
          <p className="small">Nobody is on a board yet. Put every existing account on the current board, with their current name and colour?</p>
          <button className="primary" onClick=${() => run(() => migrateDefaultBoard(accounts),
            'Done. Everyone is on the current board.')}>Set up the current board</button>
        </div>`}
      <div className="seg admin-tabs">
        <button type="button" className=${tab === 'boards' ? 'on' : ''} onClick=${() => setTab('boards')}>Boards</button>
        <button type="button" className=${tab === 'accounts' ? 'on' : ''} onClick=${() => setTab('accounts')}>Accounts</button>
        <button type="button" className=${tab === 'activity' ? 'on' : ''} onClick=${() => setTab('activity')}>Activity</button>
      </div>
      ${!accounts
        ? html`<p className="muted">Loading…</p>`
        : tab === 'boards'
          ? html`<${BoardsTab} me=${me} account=${account} accounts=${accounts} boards=${boards} run=${run} />`
          : tab === 'accounts'
            ? html`<${AccountsTab} me=${me} accounts=${accounts} boards=${boards} run=${run} />`
            : html`<${ActivityTab} accounts=${accounts} boards=${boards} run=${run} />`}
      ${msg && html`<p className="status-msg">${msg}</p>`}
    <//>`;
}

// ---------------------------------------------------------------------------
//  Boards
// ---------------------------------------------------------------------------
function BoardsTab({ me, account, accounts, boards, run }) {
  const [sel, setSel] = useState(null);
  const [newName, setNewName] = useState('');
  const current = boards.find((b) => b.id === sel) || boards[0];

  function create(e) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    run(async () => {
      const id = await createBoard(name, me, account);
      setSel(id); setNewName('');
    }, `Board "${name}" created. You're on it; add people below.`);
  }

  return html`
    <div className="row">
      ${boards.length > 0 && html`
        <label className="grow">Board
          <select value=${current?.id || ''} onChange=${(e) => setSel(e.target.value)}>
            ${boards.map((b) => html`<option key=${b.id} value=${b.id}>${b.name}</option>`)}
          </select>
        </label>`}
      <form className="inline-form" onSubmit=${create}>
        <input value=${newName} maxLength="80" placeholder="New board name" aria-label="New board name"
          onChange=${(e) => setNewName(e.target.value)} />
        <button type="submit">＋ New board</button>
      </form>
    </div>
    ${current && html`<${BoardPeople} key=${current.id} board=${current} accounts=${accounts} me=${me} run=${run} />`}`;
}

function BoardPeople({ board, accounts, me, run }) {
  const [people, setPeople] = useState(null);
  const [name, setName] = useState(board.name);
  useEffect(() => watchPeople(board.id, setPeople, () => setPeople({})), [board.id]);

  if (!people) return html`<p className="muted">Loading…</p>`;
  const list = Object.entries(people).sort((a, b) => a[1].name.localeCompare(b[1].name));
  const notOn = Object.entries(accounts).filter(([uid]) => !people[uid])
    .sort((a, b) => a[1].name.localeCompare(b[1].name));

  return html`
    <form className="row" onSubmit=${(e) => {
      e.preventDefault();
      const n = name.trim();
      if (n && n !== board.name) run(() => renameBoard(board.id, n), 'Board renamed.');
    }}>
      <input className="grow" value=${name} maxLength="80" aria-label="Board name" onChange=${(e) => setName(e.target.value)} />
      <button type="submit">Rename</button>
    </form>
    <p className="muted small">On this board (${list.length}). Only these people can see it, and they can't see any other board.</p>
    <ul className="member-list">
      ${list.map(([uid, p]) => html`
        <${PersonRow} key=${uid} board=${board} uid=${uid} p=${p} acc=${accounts[uid]} isMe=${uid === me} run=${run} />`)}
    </ul>
    <${AddToBoard} board=${board} notOn=${notOn} usedColours=${list.map(([, p]) => p.colour)} run=${run} />`;
}

function PersonRow({ board, uid, p, acc, isMe, run }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.name);
  const [colour, setColour] = useState(p.colour);

  if (editing) {
    return html`
      <li className="member-row editing">
        <input value=${name} maxLength="40" onChange=${(e) => setName(e.target.value)} aria-label="Name on this board" />
        <${ColourPicker} value=${colour} onChange=${setColour} />
        <button onClick=${() => run(async () => {
          await updatePerson(board.id, uid, { name: name.trim() || p.name, colour });
          setEditing(false);
        }, 'Saved.')}>Save</button>
        <button className="ghost" onClick=${() => setEditing(false)}>Cancel</button>
      </li>`;
  }

  return html`
    <li className="member-row">
      <${Avatar} member=${p} size=${28} />
      <div className="member-info">
        <strong>${p.name}</strong>${isMe && html` <span className="tag">you</span>`}
        <div className="muted small">${acc ? (acc.email || 'no email stored') : 'account deleted'}</div>
      </div>
      <div className="member-actions">
        <button className="ghost" onClick=${() => setEditing(true)}>Edit</button>
        <button className="ghost danger" onClick=${() => {
          const warn = isMe ? ' You will lose access to it too.' : '';
          if (confirm(`Take ${p.name} off "${board.name}"? They lose access immediately. Their cards stay.${warn}`)) {
            run(() => removeFromBoard(board.id, uid, !!acc), `${p.name} taken off "${board.name}".`);
          }
        }}>Remove</button>
      </div>
    </li>`;
}

function AddToBoard({ board, notOn, usedColours, run }) {
  const freeColour = MEMBER_COLOURS.find((c) => !usedColours.includes(c)) || MEMBER_COLOURS[0];
  const [mode, setMode] = useState(notOn.length ? 'existing' : 'new');
  const [f, setF] = useState({ uid: '', name: '', email: '', password: '', colour: freeColour });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  // Picking an existing account fills in its usual name and colour.
  function pick(uid) {
    const a = notOn.find(([u]) => u === uid)?.[1];
    setF({ ...f, uid, name: a?.name || '', colour: a?.colour || freeColour });
  }

  function submit(e) {
    e.preventDefault();
    const name = f.name.trim();
    if (!name) return;
    if (mode === 'existing') {
      if (!f.uid) return;
      run(async () => {
        await addToBoard(board.id, f.uid, { name, colour: f.colour });
        setF({ ...f, uid: '', name: '' });
      }, `${name} added to "${board.name}".`);
    } else if (mode === 'uid') {
      // A login that exists in Firebase Auth but has no account (e.g. deleted earlier).
      run(async () => {
        await addAccountByUid(f.uid.trim(), { name, colour: f.colour, email: f.email.trim(), board: board.id });
        setF({ ...f, uid: '', name: '', email: '' });
      }, `${name} added to "${board.name}".`);
    } else {
      run(async () => {
        await createMemberAccount({ email: f.email, password: f.password, name, colour: f.colour, admin: false, board: board.id });
        setF({ ...f, name: '', email: '', password: '' });
      }, `Account created for ${name} on "${board.name}". Send them the email + password (e.g. in person or by message) and ask them to change it with "Forgot password?".`);
    }
  }

  return html`
    <form className="add-member" onSubmit=${submit}>
      <h3>Add someone to "${board.name}"</h3>
      <div className="seg">
        <button type="button" className=${mode === 'existing' ? 'on' : ''} onClick=${() => setMode('existing')}>Existing account</button>
        <button type="button" className=${mode === 'new' ? 'on' : ''} onClick=${() => setMode('new')}>New login</button>
        <button type="button" className=${mode === 'uid' ? 'on' : ''} onClick=${() => setMode('uid')}>Login UID</button>
      </div>
      ${mode === 'existing'
        ? (notOn.length
          ? html`<label>Account<select required value=${f.uid} onChange=${(e) => pick(e.target.value)}>
              <option value="">Choose…</option>
              ${notOn.map(([uid, a]) => html`<option key=${uid} value=${uid}>${a.name}${a.email ? ` (${a.email})` : ''}</option>`)}
            </select></label>`
          : html`<p className="muted small">Every account is already on this board.</p>`)
        : mode === 'uid'
        ? html`
          <label>UID<input required value=${f.uid} onChange=${set('uid')} placeholder="from Firebase console → Authentication" /></label>
          <label>Email (optional)<input type="email" value=${f.email} onChange=${set('email')} autoComplete="off" /></label>`
        : html`
          <label>Email<input type="email" required value=${f.email} onChange=${set('email')} placeholder="alice@example.com" autoComplete="off" /></label>
          <label>Starting password<input type="text" required minLength="6" value=${f.password} onChange=${set('password')} placeholder="at least 6 characters" autoComplete="new-password" /></label>`}
      <label>Name on this board<input required maxLength="40" value=${f.name} onChange=${set('name')} placeholder="Alice" /></label>
      <div className="row"><${ColourPicker} value=${f.colour} onChange=${(c) => setF({ ...f, colour: c })} /></div>
      <button type="submit" className="primary">Add to board</button>
    </form>`;
}

// ---------------------------------------------------------------------------
//  Accounts
// ---------------------------------------------------------------------------
function AccountsTab({ me, accounts, boards, run }) {
  const list = Object.entries(accounts).sort((a, b) => a[1].name.localeCompare(b[1].name));
  const boardName = (id) => boards.find((b) => b.id === id)?.name || id;
  return html`
    <p className="muted small">Every login. People never see this list; each board only shows its own people.</p>
    <ul className="member-list">
      ${list.map(([uid, a]) => html`
        <${AccountRow} key=${uid} uid=${uid} a=${a} isMe=${uid === me} boardName=${boardName} run=${run} />`)}
    </ul>
    <p className="muted small">To add a new person, open the Boards tab and use "New login" on their board.</p>`;
}

function AccountRow({ uid, a, isMe, boardName, run }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(a.name);
  const [colour, setColour] = useState(a.colour);
  const [admin, setAdmin] = useState(!!a.admin);
  const onBoards = a.boards || [];

  if (editing) {
    return html`
      <li className="member-row editing">
        <input value=${name} maxLength="40" onChange=${(e) => setName(e.target.value)} aria-label="Default name" />
        <${ColourPicker} value=${colour} onChange=${setColour} />
        <label className="check"><input type="checkbox" checked=${admin} disabled=${isMe}
          onChange=${(e) => setAdmin(e.target.checked)} /> admin</label>
        <button onClick=${() => run(async () => {
          await saveMember(uid, { name: name.trim() || a.name, colour, admin });
          setEditing(false);
        }, 'Saved. (Names on boards are changed in the Boards tab.)')}>Save</button>
        <button className="ghost" onClick=${() => setEditing(false)}>Cancel</button>
      </li>`;
  }

  return html`
    <li className="member-row">
      <${Avatar} member=${a} size=${28} />
      <div className="member-info">
        <strong>${a.name}</strong>${a.admin && html` <span className="tag">admin</span>`}${isMe && html` <span className="tag">you</span>`}
        <div className="muted small">${a.email || 'no email stored'} · <code title="Firebase Auth UID">${uid}</code></div>
        <div className="muted small">${onBoards.length ? 'Boards: ' + onBoards.map(boardName).join(', ') : 'Not on any board'}</div>
      </div>
      <div className="member-actions">
        <button className="ghost" onClick=${() => setEditing(true)}>Edit</button>
        ${a.email && html`<button className="ghost" onClick=${() => run(() => resetPassword(a.email), `Password-reset email sent to ${a.email}.`)}>Reset password</button>`}
        ${!isMe && html`<button className="ghost danger" onClick=${() => {
          if (confirm(`Delete ${a.name}'s account? They're taken off every board and lose access immediately. Their cards stay. (Their login still exists in Firebase Authentication; delete it there if you like.)`)) {
            run(() => deleteAccount(uid, onBoards), `${a.name}'s account deleted.`);
          }
        }}>Delete</button>`}
      </div>
    </li>`;
}

function ColourPicker({ value, onChange }) {
  return html`
    <div className="swatches">
      ${MEMBER_COLOURS.map((c) => html`
        <button type="button" key=${c} className=${'swatch' + (c === value ? ' on' : '')}
          style=${{ background: c }} onClick=${() => onChange(c)} aria-label=${'Colour ' + c}></button>`)}
    </div>`;
}

// ---------------------------------------------------------------------------
//  Activity log
// ---------------------------------------------------------------------------
const ACTIVITY_COUNT = 300; // newest entries loaded

// How each action reads in the list.
const VERB = {
  login: '🔑 logged in',
  open: '👀 opened the board',
  add: '➕ added',
  edit: '✏️ edited',
  delete: '🗑️ deleted',
  vote: '📊 voted on',
  unvote: '📊 took back a vote on',
  'close poll': '🔒 closed',
  'reopen poll': '🔓 reopened',
  chat: '💬 wrote in',
  'chess move': '♟️ played',
  chess: '♟️ chess game:',
  theme: '🎨 changed the theme to',
  'new board': '📌 made the board',
  'rename board': '📌 renamed the board to',
  'add person': '👤 added',
  'remove person': '👤 took off',
};

function when(ts) {
  const d = ts?.toDate ? ts.toDate() : null;
  if (!d) return '';
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return today ? time : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + time;
}

function ActivityTab({ accounts, boards, run }) {
  const [entries, setEntries] = useState(null);
  const [err, setErr] = useState('');
  const [board, setBoard] = useState('');   // '' = all boards
  const [who, setWho] = useState('');       // '' = everyone

  useEffect(() => watchActivity(ACTIVITY_COUNT, setEntries, (e) => setErr(friendlyError(e))), []);

  const boardName = (id) => boards.find((b) => b.id === id)?.name || id;
  const shown = (entries || []).filter((e) =>
    (!board || e.board === board) && (!who || e.uid === who));

  function clear() {
    if (!confirm('Delete the whole activity log? This cannot be undone.')) return;
    run(clearActivity, 'Activity log cleared.');
  }

  return html`
    <div className="activity">
      <div className="inline-form">
        <select value=${board} onChange=${(e) => setBoard(e.target.value)} aria-label="Board">
          <option value="">All boards</option>
          ${boards.map((b) => html`<option key=${b.id} value=${b.id}>${b.name}</option>`)}
        </select>
        <select value=${who} onChange=${(e) => setWho(e.target.value)} aria-label="Person">
          <option value="">Everyone</option>
          ${Object.entries(accounts).map(([uid, a]) => html`<option key=${uid} value=${uid}>${a.name}</option>`)}
        </select>
      </div>
      ${err && html`<p className="status-msg">⚠️ ${err}</p>`}
      ${!entries
        ? html`<p className="muted">Loading…</p>`
        : shown.length === 0
          ? html`<p className="muted">Nothing here yet. Things people do from now on show up here.</p>`
          : html`
            <ul className="activity-list">
              ${shown.map((e) => {
                const a = accounts[e.uid];
                const detail = e.action === 'remove person' ? (accounts[e.detail]?.name || 'someone') : e.detail;
                return html`
                  <li key=${e.id}>
                    <${Avatar} member=${a || { name: '?' }} size=${22} />
                    <div className="activity-text">
                      <b>${a?.name || 'Someone'}</b> ${VERB[e.action] || e.action} ${detail}
                      <div className="muted small">${when(e.ts)}${e.board ? ' · ' + boardName(e.board) : ''}</div>
                    </div>
                  </li>`;
              })}
            </ul>`}
      <p className="muted small">
        Showing the newest ${ACTIVITY_COUNT}. Card moves aren't logged, and chat shows only that someone wrote, not what.
        Only you can see this log.
      </p>
      <button className="danger ghost" onClick=${clear}>Clear the log</button>
    </div>`;
}
