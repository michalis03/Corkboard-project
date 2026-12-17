// =============================================================================
//  cards/chess.js — a chess game between two members.
// =============================================================================
//  Where things live:
//    items/{id}/state/game = { fen, pgn, white, black, turn, status, updatedAt }
//    items/{id}.preview    = { fen, white, black, turn, status }   (board view)
//
//  status: 'active' | 'checkmate' | 'stalemate' | 'draw' | 'resigned:w' | 'resigned:b'
//
//  The rules decide WHO may move (only the player whose turn it is). Whether a
//  move is LEGAL is checked here by chess.js. A member with dev tools could
//  bypass that — accepted among friends (see README → Security model).
//
//  chess.js and react-chessboard are fairly big, so they are only downloaded
//  the first time a chess card is opened (dynamic import below). The small
//  board preview is plain HTML.

import { html, useState, useEffect, useMemo } from '../html.js';
import { chessStateRef, watchChess, saveChessMove, setChessStatus, serverTimestamp, friendlyError } from '../firebase.js';
import { Modal, Avatar } from '../ui.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Unicode chess pieces. \uFE0E asks for the plain text style (otherwise iOS
// shows ♟ as a coloured emoji).
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

// ---------------------------------------------------------------------------
//  Helpers shared by the board preview and the opened game
// ---------------------------------------------------------------------------
const nameOf = (uid, members, me) => (uid === me ? 'You' : members[uid]?.name || 'Someone');
const uidOfColour = (g, c) => (c === 'w' ? g.white : g.black);
const myColour = (g, me) => (me === g.white ? 'w' : me === g.black ? 'b' : null);

// One line describing the game: "Alice to move", "Checkmate — You win" …
export function statusText(g, members, me) {
  const n = (uid) => nameOf(uid, members, me);
  const winsOrWin = (uid) => (uid === me ? 'win' : 'wins');
  switch (g.status) {
    case 'active': {
      const uid = uidOfColour(g, g.turn);
      return uid === me ? 'Your move!' : `${n(uid)} to move`;
    }
    case 'checkmate': {
      const winner = uidOfColour(g, g.turn === 'w' ? 'b' : 'w'); // side to move is mated
      return `Checkmate — ${n(winner)} ${winsOrWin(winner)}`;
    }
    case 'stalemate': return 'Draw by stalemate';
    case 'draw': return 'Draw';
    default:
      if (g.status?.startsWith('resigned:')) {
        const loser = g.status.slice(9);
        const winner = uidOfColour(g, loser === 'w' ? 'b' : 'w');
        return `${n(uidOfColour(g, loser))} resigned — ${n(winner)} ${winsOrWin(winner)}`;
      }
      return '';
  }
}

// The preview stored on the card doc (keep it small).
const previewOf = (g) => ({ fen: g.fen, white: g.white, black: g.black, turn: g.turn, status: g.status });

// Turn the piece-placement part of a FEN into an 8×8 array of 'K','p',null…
function fenRows(fen) {
  return (fen || START_FEN).split(' ')[0].split('/').map((row) => {
    const out = [];
    for (const ch of row) {
      if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) out.push(null);
      else out.push(ch);
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
//  Small board on the corkboard
// ---------------------------------------------------------------------------
function MiniBoard({ fen, flip }) {
  let rows = fenRows(fen);
  if (flip) rows = rows.map((r) => [...r].reverse()).reverse();
  return html`
    <div className="mini-board" aria-hidden="true">
      ${rows.flatMap((row, r) => row.map((p, c) => html`
        <div key=${r * 8 + c} className=${'sq ' + ((r + c) % 2 ? 'dark' : 'light')}>
          ${p && html`<span className=${p === p.toUpperCase() ? 'pw' : 'pb'}>${GLYPH[p.toLowerCase()] + "\uFE0E"}</span>`}
        </div>`))}
    </div>`;
}

function Preview({ item, members, me }) {
  const g = item.preview || {};
  const yourMove = g.status === 'active' && uidOfColour(g, g.turn) === me;
  return html`
    <div className="chess-preview">
      <${MiniBoard} fen=${g.fen} flip=${me === g.black} />
      <div className="chess-line">
        <span className="chess-players">${nameOf(g.white, members, me)} ⚪ vs ⚫ ${nameOf(g.black, members, me)}</span>
        <span className=${'chess-status' + (yourMove ? ' your-move' : '')}>${statusText(g, members, me)}</span>
      </div>
      ${yourMove && html`<span className="badge-dot" title="Your move"></span>`}
    </div>`;
}

// ---------------------------------------------------------------------------
//  "New chess game" dialog: pick opponent and colours
// ---------------------------------------------------------------------------
function CreateDialog({ me, members, onCreate, onCancel }) {
  const others = Object.entries(members).filter(([uid]) => uid !== me);
  const [opponent, setOpponent] = useState(others[0]?.[0] || null);
  const [colour, setColour] = useState('w'); // 'w' | 'b' | 'random'

  function start() {
    const mine = colour === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : colour;
    const g = {
      fen: START_FEN, pgn: '',
      white: mine === 'w' ? me : opponent,
      black: mine === 'w' ? opponent : me,
      turn: 'w', status: 'active',
    };
    onCreate(
      { w: 200, h: 262, preview: previewOf(g) },
      // Game state is created in the same batch as the card.
      (batch, itemRef) => batch.set(chessStateRef(itemRef), { ...g, updatedAt: serverTimestamp() }),
    );
  }

  return html`
    <${Modal} title="♟️ New chess game" onClose=${onCancel}>
      ${others.length === 0
        ? html`<p>You need at least one other member to play against.</p>`
        : html`
          <h3 className="small-h">Opponent</h3>
          <div className="pick-list">
            ${others.map(([uid, m]) => html`
              <button key=${uid} className=${'pick' + (uid === opponent ? ' on' : '')} onClick=${() => setOpponent(uid)}>
                <${Avatar} member=${m} size=${24} /> ${m.name}
              </button>`)}
          </div>
          <h3 className="small-h">You play</h3>
          <div className="seg">
            <button className=${colour === 'w' ? 'on' : ''} onClick=${() => setColour('w')}>⚪ White</button>
            <button className=${colour === 'b' ? 'on' : ''} onClick=${() => setColour('b')}>⚫ Black</button>
            <button className=${colour === 'random' ? 'on' : ''} onClick=${() => setColour('random')}>🎲 Random</button>
          </div>`}
      <div className="row">
        <button className="ghost" onClick=${onCancel}>Cancel</button>
        <button className="primary" disabled=${!opponent} onClick=${start}>Start game</button>
      </div>
    <//>`;
}

// ---------------------------------------------------------------------------
//  The opened game
// ---------------------------------------------------------------------------
let libsPromise = null;
const loadLibs = () => (libsPromise ||= Promise.all([import('chess.js'), import('react-chessboard')])
  .then(([c, rc]) => ({ Chess: c.Chess, Chessboard: rc.Chessboard })));

function Expanded({ item, members, me }) {
  const [libs, setLibs] = useState(null);
  const [game, setGame] = useState(undefined);  // undefined = loading, null = missing
  const [selected, setSelected] = useState(null); // square picked by tap/click
  const [promo, setPromo] = useState(null);       // { from, to } waiting for piece choice
  const [msg, setMsg] = useState('');

  useEffect(() => { loadLibs().then(setLibs).catch(() => setMsg("Couldn't load the chess engine. Check your connection.")); }, []);
  // Listen to the game only while the card is open.
  useEffect(() => watchChess(item.id, setGame, (e) => setMsg(friendlyError(e))), [item.id]);

  // Rebuild the game from its move list (PGN), so chess.js knows the history
  // (needed for threefold-repetition draws). Falls back to the FEN.
  const chess = useMemo(() => {
    if (!libs || !game) return null;
    const c = new libs.Chess();
    try { if (game.pgn) c.loadPgn(game.pgn); } catch { c.load(game.fen); }
    return c;
  }, [libs, game?.pgn, game?.fen]);

  if (game === undefined || !libs) return html`<p className="muted">${msg || 'Loading game…'}</p>`;
  if (game === null) return html`<p className="status-msg">This game's data is missing.</p>`;

  const colour = myColour(game, me);
  const canMove = !!chess && game.status === 'active' && colour === game.turn;

  // Try a move from → to. Returns true if it was made (or is waiting for
  // a promotion choice), false if illegal.
  function tryMove(from, to) {
    if (!canMove || !to) return false;
    const legal = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!legal.length) return false;
    if (legal.some((m) => m.promotion)) { setPromo({ from, to }); setSelected(null); return false; }
    commit(from, to);
    return true;
  }

  async function commit(from, to, promotion) {
    setSelected(null); setPromo(null);
    const c = new libs.Chess();
    c.loadPgn(chess.pgn());
    c.move({ from, to, promotion });
    const status = c.isCheckmate() ? 'checkmate'
      : c.isStalemate() ? 'stalemate'
      : c.isDraw() ? 'draw'
      : 'active';
    const next = { fen: c.fen(), pgn: c.pgn(), turn: c.turn(), status };
    try { await saveChessMove(item.id, next, previewOf({ ...game, ...next })); }
    catch (e) { setMsg(friendlyError(e)); }
  }

  async function resign() {
    if (!confirm('Resign this game?')) return;
    const status = 'resigned:' + colour;
    try { await setChessStatus(item.id, status, previewOf({ ...game, status })); }
    catch (e) { setMsg(friendlyError(e)); }
  }

  // Tap/click to move: tap your piece, then tap where it goes.
  function onSquareClick({ piece, square }) {
    if (!canMove) return;
    if (selected && tryMove(selected, square)) return;
    if (piece && piece.pieceType[0] === colour) setSelected(square === selected ? null : square);
    else setSelected(null);
  }

  // Highlights: last move (yellow), selected piece, dots on legal targets.
  const squareStyles = {};
  const last = chess?.history({ verbose: true }).at(-1);
  if (last) {
    squareStyles[last.from] = { background: 'rgba(255, 213, 0, 0.35)' };
    squareStyles[last.to] = { background: 'rgba(255, 213, 0, 0.5)' };
  }
  if (selected && chess) {
    squareStyles[selected] = { background: 'rgba(30, 144, 255, 0.45)' };
    for (const m of chess.moves({ square: selected, verbose: true })) {
      squareStyles[m.to] = { background: 'radial-gradient(circle, rgba(0,0,0,.28) 22%, transparent 24%)' };
    }
  }

  const Chessboard = libs.Chessboard;
  const moves = chess ? chess.history() : [];
  const pairs = [];
  for (let i = 0; i < moves.length; i += 2) pairs.push(`${i / 2 + 1}. ${moves[i]}${moves[i + 1] ? ' ' + moves[i + 1] : ''}`);
  const inCheck = game.status === 'active' && chess?.inCheck();

  return html`
    <div className="chess-expanded">
      <div className="chess-head">
        <span><${Avatar} member=${members[game.white]} size=${20} /> ⚪ ${nameOf(game.white, members, me)}</span>
        <span className="muted">vs</span>
        <span>⚫ ${nameOf(game.black, members, me)} <${Avatar} member=${members[game.black]} size=${20} /></span>
      </div>
      <p className=${'chess-status-big' + (canMove ? ' your-move' : '')}>
        ${statusText(game, members, me)}${inCheck ? ' — check!' : ''}
      </p>
      <div className="chess-board-wrap">
        <${Chessboard} options=${{
          id: 'board-' + item.id,
          position: game.fen,
          boardOrientation: colour === 'b' ? 'black' : 'white',
          allowDragging: canMove,
          canDragPiece: ({ piece }) => canMove && piece.pieceType[0] === colour,
          onPieceDrop: ({ sourceSquare, targetSquare }) => tryMove(sourceSquare, targetSquare),
          onSquareClick,
          squareStyles,
          darkSquareStyle: { backgroundColor: '#b58863' },
          lightSquareStyle: { backgroundColor: '#f0d9b5' },
          animationDurationInMs: 200,
        }} />
      </div>
      ${promo && html`
        <div className="promo">
          <span>Promote to:</span>
          ${['q', 'r', 'b', 'n'].map((p) => html`
            <button key=${p} onClick=${() => commit(promo.from, promo.to, p)} aria-label=${'Promote to ' + p}>
              ${GLYPH[p] + "\uFE0E"}
            </button>`)}
          <button className="ghost" onClick=${() => setPromo(null)}>Cancel</button>
        </div>`}
      ${msg && html`<p className="status-msg">${msg}</p>`}
      <div className="row">
        <div className="move-list">${pairs.length ? pairs.join('  ') : html`<span className="muted">No moves yet.</span>`}</div>
        ${colour && game.status === 'active' && html`<button className="ghost danger" onClick=${resign}>🏳️ Resign</button>`}
      </div>
      ${!colour && html`<p className="muted small">You're watching this game.</p>`}
    </div>`;
}

export default {
  type: 'chess',
  label: 'Chess',
  icon: '♟️',
  size: { w: 200, h: 262 },
  CreateDialog,
  Preview,
  Expanded,
  frameStyle: () => ({ padding: '22px 8px 8px' }),
  subcollections: ['state'],
  expandedSize: 'large',
};
