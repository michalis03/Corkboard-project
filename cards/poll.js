// =============================================================================
//  cards/poll.js — a question with 2–6 answers, on a sticky note.
// =============================================================================
//  Where things live:
//    item.content = { question, options: [..], multi, colour, closed }  (creator-owned)
//    items/{id}/votes/{uid} = { choices: [index…], ts }     one doc per voter
//    item.preview.tally = { uid: [index…] }                 mirror for the board
//
//  Everyone sees who voted for what (like a WhatsApp poll). The rules only let
//  you write YOUR vote doc, and not once the creator has closed the poll.
//  The board draws the bars from `preview.tally`, so it needs no listener.

import { html, useState, useEffect } from '../html.js';
import { watchVotes, castVote, updateContent, friendlyError } from '../firebase.js';
import { Modal, Avatar } from '../ui.js';
import { NOTE_COLOURS } from '../config.js';

const QUESTION_MAX = 200; // must match firestore.rules
const OPTION_MAX = 80;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;    // must match firestore.rules

// { uid: [i…] } → per-option list of uids.
function votersByOption(tally, n) {
  const out = Array.from({ length: n }, () => []);
  for (const [uid, choices] of Object.entries(tally || {})) {
    for (const i of choices || []) if (out[i]) out[i].push(uid);
  }
  return out;
}

// Bars + counts + avatars. `onPick(i)` makes the rows clickable (voting).
// `onBoard`: the buttons stop their pointer-down from reaching the card, so
// a tap votes instead of opening (or starting to drag) the card.
const stop = (e) => e.stopPropagation();
function Results({ c, tally, members, me, onPick, showVoters = true, onBoard = false }) {
  const options = c.options || [];
  const by = votersByOption(tally, options.length);
  const voters = Object.values(tally || {}).filter((v) => v && v.length).length;
  const most = Math.max(1, ...by.map((v) => v.length));
  const mine = tally?.[me] || [];
  return html`
    <ul className="poll-options">
      ${options.map((text, i) => {
        const n = by[i].length;
        const Tag = onPick ? 'button' : 'div';
        return html`
          <li key=${i}>
            <${Tag} className=${'poll-option' + (mine.includes(i) ? ' picked' : '') + (onBoard ? ' on-board' : '')}
              ...${onPick ? { type: 'button', onClick: () => onPick(i), ...(onBoard ? { onPointerDown: stop } : {}) } : {}}>
              <span className="poll-bar" style=${{ width: (n / most) * 100 + '%' }}></span>
              <span className="poll-text">${mine.includes(i) ? '✔ ' : ''}${text}</span>
              <span className="poll-count">${n}</span>
            <//>
            ${showVoters && by[i].length > 0 && html`
              <span className="poll-voters">
                ${by[i].slice(0, 8).map((uid) => html`<${Avatar} key=${uid} member=${members[uid]} size=${16} />`)}
              </span>`}
          </li>`;
      })}
    </ul>
    <div className="muted small">${voters} ${voters === 1 ? 'vote' : 'votes'}${c.closed ? ' · closed' : ''}${c.multi ? ' · several answers allowed' : ''}</div>`;
}

// ---------------------------------------------------------------------------
//  "New poll" dialog
// ---------------------------------------------------------------------------
function CreateDialog({ onCreate, onCancel }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const [colour, setColour] = useState(NOTE_COLOURS[0]);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const ok = question.trim() && filled.length >= MIN_OPTIONS;
  const setOpt = (i, v) => setOptions(options.map((o, j) => (j === i ? v : o)));

  function submit(e) {
    e.preventDefault();
    if (!ok) return;
    // Height grows with the number of answers.
    onCreate({
      h: 128 + filled.length * 38,
      content: { question: question.trim().slice(0, QUESTION_MAX), options: filled, multi, colour, closed: false },
      preview: { tally: {} },
    });
  }

  return html`
    <${Modal} title="📊 New poll" onClose=${onCancel}>
      <form className="poll-create" onSubmit=${submit}>
        <label>Question<input required autoFocus maxLength=${QUESTION_MAX} value=${question}
          onChange=${(e) => setQuestion(e.target.value)} placeholder="Where shall we eat on Friday?" /></label>
        ${options.map((o, i) => html`
          <div className="row poll-opt-row" key=${i}>
            <input value=${o} maxLength=${OPTION_MAX} aria-label=${'Answer ' + (i + 1)}
              placeholder=${'Answer ' + (i + 1)} onChange=${(e) => setOpt(i, e.target.value)} />
            ${options.length > MIN_OPTIONS && html`
              <button type="button" className="ghost icon-btn" aria-label="Remove answer"
                onClick=${() => setOptions(options.filter((_, j) => j !== i))}>✕</button>`}
          </div>`)}
        ${options.length < MAX_OPTIONS && html`
          <button type="button" className="ghost" onClick=${() => setOptions([...options, ''])}>＋ Add answer</button>`}
        <label className="check"><input type="checkbox" checked=${multi} onChange=${(e) => setMulti(e.target.checked)} /> Allow several answers</label>
        <div className="swatches">
          ${NOTE_COLOURS.map((c) => html`
            <button type="button" key=${c} className=${'swatch' + (c === colour ? ' on' : '')}
              style=${{ background: c }} onClick=${() => setColour(c)} aria-label=${'Colour ' + c}></button>`)}
        </div>
        <div className="row">
          <button type="button" className="ghost" onClick=${onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled=${!ok}>📌 Pin poll</button>
        </div>
      </form>
    <//>`;
}

// ---------------------------------------------------------------------------
//  On the board
// ---------------------------------------------------------------------------
// Your new choices after tapping answer i: tap again = take it back; one
// answer replaces the other unless several are allowed.
function nextChoices(c, tally, me, i) {
  const cur = tally?.[me] || [];
  if (cur.includes(i)) return cur.filter((x) => x !== i);
  return c.multi ? [...cur, i].sort() : [i];
}

// Vote right on the board: the answers are buttons that keep their taps to
// themselves (no card drag / open), the rest of the card still opens it.
function Preview({ item, members, me }) {
  const c = item.content || {};
  const [err, setErr] = useState('');
  async function pick(i) {
    setErr('');
    try { await castVote(item.id, me, nextChoices(c, item.preview?.tally, me, i)); }
    catch (e) { setErr(friendlyError(e)); }
  }
  return html`
    <div className="poll-preview">
      <div className="poll-question">📊 ${c.question}</div>
      <${Results} c=${c} tally=${item.preview?.tally} members=${members} me=${me}
        showVoters=${false} onPick=${c.closed ? null : pick} onBoard=${true} />
      ${err && html`<div className="poll-err">⚠️ ${err}</div>`}
    </div>`;
}

// ---------------------------------------------------------------------------
//  Opened: vote here
// ---------------------------------------------------------------------------
function Expanded({ item, members, me }) {
  const c = item.content || {};
  const mine = item.createdBy === me;
  const [votes, setVotes] = useState(null); // { uid: [i…] } from the votes docs
  const [msg, setMsg] = useState('');

  // The real votes while the poll is open in front of you.
  useEffect(() => watchVotes(item.id, setVotes, (e) => setMsg(friendlyError(e))), [item.id]);
  const tally = votes || item.preview?.tally || {};

  async function pick(i) {
    if (c.closed) return;
    setMsg('');
    try { await castVote(item.id, me, nextChoices(c, tally, me, i)); } catch (e) { setMsg(friendlyError(e)); }
  }

  async function setClosed(closed) {
    try { await updateContent(item.id, { ...c, closed }); } catch (e) { setMsg(friendlyError(e)); }
  }

  return html`
    <div className="poll-expanded" style=${{ background: c.colour || NOTE_COLOURS[0] }}>
      <h3 className="poll-question big">${c.question}</h3>
      <p className="muted small">${c.closed ? 'This poll is closed.' : c.multi ? 'Tap the answers you like. Tap again to take it back.' : 'Tap an answer. Tap again to take it back.'}</p>
      <${Results} c=${c} tally=${tally} members=${members} me=${me} onPick=${c.closed ? null : pick} />
      ${mine && html`
        <div className="row">
          <button className="ghost" onClick=${() => setClosed(!c.closed)}>${c.closed ? '🔓 Reopen poll' : '🔒 Close poll'}</button>
        </div>`}
      ${msg && html`<p className="status-msg">⚠️ ${msg}</p>`}
    </div>`;
}

export default {
  type: 'poll',
  label: 'Poll',
  icon: '📊',
  size: { w: 230, h: 180 },
  CreateDialog,
  openAfterCreate: false,
  frameStyle: (item) => ({ background: item.content?.colour || NOTE_COLOURS[0] }),
  Preview,
  Expanded,
  subcollections: ['votes'],
  expandedSize: 'small',
};
