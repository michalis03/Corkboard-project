// =============================================================================
//  admin.js — "Members" panel, shown only to admins.
// =============================================================================
//  Lets an admin:
//    • create a login for a friend (email + starting password) and give it access
//    • re-add an existing login by its UID (e.g. someone removed earlier)
//    • change a member's name / colour / admin flag
//    • send a password-reset email
//    • remove a member (their login still exists in Firebase Auth but can no
//      longer read or write anything — delete it in the console if you like)
//
//  Hiding this panel from non-admins is just convenience: firestore.rules is
//  what actually stops a non-admin from writing /members.

import { html, useState } from './html.js';
import { Modal, Avatar } from './ui.js';
import { createMemberAccount, saveMember, removeMember, resetPassword, friendlyError } from './firebase.js';
import { MEMBER_COLOURS } from './config.js';

export function AdminPanel({ members, me, onClose }) {
  const list = Object.entries(members).sort((a, b) => a[1].name.localeCompare(b[1].name));
  const [msg, setMsg] = useState('');

  // Run an async action and show its outcome as a message.
  async function run(fn, ok) {
    setMsg('Working…');
    try { await fn(); setMsg(ok); } catch (e) { setMsg('⚠️ ' + friendlyError(e)); }
  }

  return html`
    <${Modal} title="👥 Members" onClose=${onClose} size="large">
      <ul className="member-list">
        ${list.map(([uid, m]) => html`
          <${MemberRow} key=${uid} uid=${uid} m=${m} isMe=${uid === me} run=${run} />`)}
      </ul>
      <${AddMember} run=${run} usedColours=${list.map(([, m]) => m.colour)} />
      ${msg && html`<p className="status-msg">${msg}</p>`}
    <//>`;
}

function MemberRow({ uid, m, isMe, run }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(m.name);
  const [colour, setColour] = useState(m.colour);
  const [admin, setAdmin] = useState(!!m.admin);

  if (editing) {
    return html`
      <li className="member-row editing">
        <input value=${name} maxLength="40" onChange=${(e) => setName(e.target.value)} aria-label="Name" />
        <${ColourPicker} value=${colour} onChange=${setColour} />
        <label className="check"><input type="checkbox" checked=${admin} disabled=${isMe}
          onChange=${(e) => setAdmin(e.target.checked)} /> admin</label>
        <button onClick=${() => run(async () => {
          await saveMember(uid, { name: name.trim() || m.name, colour, admin });
          setEditing(false);
        }, 'Saved.')}>Save</button>
        <button className="ghost" onClick=${() => setEditing(false)}>Cancel</button>
      </li>`;
  }

  return html`
    <li className="member-row">
      <${Avatar} member=${m} size=${28} />
      <div className="member-info">
        <strong>${m.name}</strong>${m.admin && html` <span className="tag">admin</span>`}${isMe && html` <span className="tag">you</span>`}
        <div className="muted small">${m.email || 'no email stored'} · <code title="Firebase Auth UID">${uid}</code></div>
      </div>
      <div className="member-actions">
        <button className="ghost" onClick=${() => setEditing(true)}>Edit</button>
        ${m.email && html`<button className="ghost" onClick=${() => run(() => resetPassword(m.email), `Password-reset email sent to ${m.email}.`)}>Reset password</button>`}
        ${!isMe && html`<button className="ghost danger" onClick=${() => {
          if (confirm(`Remove ${m.name}? They lose access immediately. Their cards stay on the board.`)) {
            run(() => removeMember(uid), `${m.name} removed.`);
          }
        }}>Remove</button>`}
      </div>
    </li>`;
}

function AddMember({ run, usedColours }) {
  const freeColour = MEMBER_COLOURS.find((c) => !usedColours.includes(c)) || MEMBER_COLOURS[0];
  const [mode, setMode] = useState('new'); // 'new' account or existing 'uid'
  const [f, setF] = useState({ name: '', email: '', password: '', uid: '', colour: freeColour, admin: false });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  function submit(e) {
    e.preventDefault();
    const name = f.name.trim();
    if (!name) return;
    if (mode === 'new') {
      run(async () => {
        await createMemberAccount({ ...f, name });
        setF({ ...f, name: '', email: '', password: '' });
      }, `Account created for ${name}. Send them the email + password (e.g. in person or by message) and ask them to change it with "Reset password".`);
    } else {
      run(async () => {
        await saveMember(f.uid.trim(), { name, colour: f.colour, admin: f.admin, ...(f.email ? { email: f.email.trim() } : {}) });
        setF({ ...f, name: '', email: '', uid: '' });
      }, `${name} added.`);
    }
  }

  return html`
    <form className="add-member" onSubmit=${submit}>
      <h3>Add a member</h3>
      <div className="seg">
        <button type="button" className=${mode === 'new' ? 'on' : ''} onClick=${() => setMode('new')}>New login</button>
        <button type="button" className=${mode === 'uid' ? 'on' : ''} onClick=${() => setMode('uid')}>Existing login (UID)</button>
      </div>
      <label>Name<input required maxLength="40" value=${f.name} onChange=${set('name')} placeholder="Alice" /></label>
      <label>Email<input type="email" required=${mode === 'new'} value=${f.email} onChange=${set('email')} placeholder="alice@example.com" autoComplete="off" /></label>
      ${mode === 'new'
        ? html`<label>Starting password<input type="text" required minLength="6" value=${f.password} onChange=${set('password')} placeholder="at least 6 characters" autoComplete="new-password" /></label>`
        : html`<label>UID<input required value=${f.uid} onChange=${set('uid')} placeholder="from Firebase console → Authentication" /></label>`}
      <div className="row">
        <${ColourPicker} value=${f.colour} onChange=${(c) => setF({ ...f, colour: c })} />
        <label className="check"><input type="checkbox" checked=${f.admin} onChange=${set('admin')} /> admin</label>
      </div>
      <button type="submit" className="primary">Add member</button>
    </form>`;
}

function ColourPicker({ value, onChange }) {
  return html`
    <div className="swatches">
      ${MEMBER_COLOURS.map((c) => html`
        <button type="button" key=${c} className=${'swatch' + (c === value ? ' on' : '')}
          style=${{ background: c }} onClick=${() => onChange(c)} aria-label=${'Colour ' + c}></button>`)}
    </div>`;
}
