// ui.js — small reusable UI pieces: Modal and Avatar.
import { html, useEffect } from './html.js';

// A dialog. On desktop: centred box. On phones (narrow screens): full screen
// (done in styles.css). Closes on Escape, the ✕ button, or a backdrop click.
export function Modal({ title, onClose, children, size = 'small', footer }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return html`
    <div className="modal-backdrop" onPointerDown=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className=${'modal modal-' + size} role="dialog" aria-modal="true" aria-label=${title}>
        <header className="modal-head">
          <h2>${title}</h2>
          <button className="icon-btn" onClick=${onClose} aria-label="Close">✕</button>
        </header>
        <div className="modal-body">${children}</div>
        ${footer && html`<footer className="modal-foot">${footer}</footer>`}
      </div>
    </div>`;
}

// A coloured circle with the member's initial.
export function Avatar({ member, size = 22 }) {
  const name = member?.name || '?';
  return html`
    <span className="avatar" title=${name}
      style=${{ background: member?.colour || '#999', width: size, height: size, fontSize: size * 0.5 }}>
      ${name.slice(0, 1).toUpperCase()}
    </span>`;
}
