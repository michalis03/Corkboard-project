// =============================================================================
//  cards/note.js — a sticky note: short text on a coloured background.
// =============================================================================
//  Stored in the item doc:   content: { text, colour }
//  Only the creator may change `content` (enforced by firestore.rules), so
//  other members see the note read-only.

import { html, useState, useEffect, useRef } from '../html.js';
import { updateContent, friendlyError } from '../firebase.js';
import { NOTE_COLOURS } from '../config.js';

const MAX_LEN = 2000; // must match firestore.rules

// --- small view on the board -------------------------------------------------
function Preview({ item }) {
  const text = item.content?.text || '';
  return html`
    <div className="note-preview">
      ${text ? text : html`<span className="muted">Empty note — tap to write</span>`}
    </div>`;
}

// --- opened view (modal / full screen) ----------------------------------------
function Expanded({ item, me }) {
  const mine = item.createdBy === me;
  const [text, setText] = useState(item.content?.text || '');
  const [colour, setColour] = useState(item.content?.colour || NOTE_COLOURS[0]);
  const [status, setStatus] = useState(''); // "Saving…", "Saved", or an error
  const saved = useRef({ text, colour });   // what the database has
  const timer = useRef(null);

  // If someone else's note changes while we're looking at it, show the update.
  useEffect(() => {
    if (!mine) {
      setText(item.content?.text || '');
      setColour(item.content?.colour || NOTE_COLOURS[0]);
    }
  }, [item.content?.text, item.content?.colour]);

  // Save, but only if something changed (each save = 1 Firestore write).
  async function save(t = text, c = colour) {
    clearTimeout(timer.current);
    if (t === saved.current.text && c === saved.current.colour) return;
    saved.current = { text: t, colour: c };
    setStatus('Saving…');
    try {
      await updateContent(item.id, { text: t, colour: c });
      setStatus('Saved');
    } catch (e) {
      setStatus(friendlyError(e));
    }
  }

  // Typing: save 1 s after the last key press, so we don't write per key.
  function onType(e) {
    const t = e.target.value.slice(0, MAX_LEN);
    setText(t);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save(t, colour), 1000);
  }

  function pickColour(c) {
    setColour(c);
    save(text, c);
  }

  // Save anything pending when the modal closes.
  const latest = useRef();
  latest.current = () => save();
  useEffect(() => () => latest.current(), []);

  return html`
    <div className="note-expanded">
      <textarea
        className="note-text"
        style=${{ background: colour }}
        value=${text}
        onChange=${onType}
        onBlur=${() => save()}
        readOnly=${!mine}
        maxLength=${MAX_LEN}
        placeholder=${mine ? 'Write something…' : ''}
        autoFocus=${mine && !text}
      ></textarea>
      ${mine && html`
        <div className="row">
          <div className="swatches">
            ${NOTE_COLOURS.map((c) => html`
              <button key=${c} className=${'swatch' + (c === colour ? ' on' : '')}
                style=${{ background: c }} onClick=${() => pickColour(c)}
                aria-label=${'Colour ' + c}></button>`)}
          </div>
          <span className="muted small">${text.length}/${MAX_LEN} ${status && '· ' + status}</span>
        </div>`}
      ${!mine && html`<p className="muted small">Only the person who made this note can edit it.</p>`}
    </div>`;
}

export default {
  type: 'note',
  label: 'Note',
  icon: '📝',
  size: { w: 200, h: 170 },
  newItem: () => ({
    content: {
      text: '',
      colour: NOTE_COLOURS[Math.floor(Math.random() * NOTE_COLOURS.length)],
    },
  }),
  frameStyle: (item) => ({ background: item.content?.colour || NOTE_COLOURS[0] }),
  Preview,
  Expanded,
  subcollections: [],
  expandedSize: 'small',
};
