// =============================================================================
//  firebase.js — every call to Firebase goes through this file.
// =============================================================================
//  The rest of the app never imports Firebase directly; it calls the small
//  functions exported here. That keeps database paths in one place.
//
//  Remember: nothing here is "security". The page is public and anyone could
//  call Firebase without it. firestore.rules decides what is allowed.

import { initializeApp } from 'firebase/app';
import {
  getAuth, initializeAuth, inMemoryPersistence, connectAuthEmulator,
  onAuthStateChanged, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, createUserWithEmailAndPassword,
} from 'firebase/auth';
import {
  initializeFirestore, connectFirestoreEmulator,
  persistentLocalCache, persistentMultipleTabManager, memoryLocalCache,
  collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, getDoc, getDocs,
  writeBatch, serverTimestamp, query, limit, orderBy, arrayUnion, arrayRemove,
} from 'firebase/firestore';
import { firebaseConfig, USE_EMULATORS, DEFAULT_BOARD_ID } from './config.js';

// In emulator mode we use a fake "demo-" project: the emulators accept any
// project id that starts with "demo-" and never touch the real cloud.
const config = USE_EMULATORS
  ? { apiKey: 'demo-key', projectId: 'demo-corkboard', authDomain: 'localhost' }
  : firebaseConfig;

export const app = initializeApp(config);
export const auth = getAuth(app);

// Firestore with an on-device cache shared by all open tabs. Reads come from
// the cache when possible (cheaper + works offline-ish); writes made offline
// are queued and sent when the connection returns.
// (In emulator mode we keep the cache in memory so restarting the emulator
// doesn't leave stale data in the browser.)
export const db = initializeFirestore(app, {
  localCache: USE_EMULATORS
    ? memoryLocalCache()
    : persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

if (USE_EMULATORS) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

// ---------------------------------------------------------------------------
//  Paths
// ---------------------------------------------------------------------------
//  /members/{uid}                  the account: { name, colour, admin, email, boards }
//  /board/{boardId}                { name }
//  /board/{boardId}/people/{uid}   who is on the board: { name, colour }
//  /board/{boardId}/items/…        the cards
//
//  The app shows one board at a time. setBoard() picks it; every card
//  function below works on that board, so card modules don't need to know.
let boardId = DEFAULT_BOARD_ID;
export const setBoard = (id) => { boardId = id; };
export const currentBoard = () => boardId;

const boardRef = (id) => doc(db, 'board', id);
const peopleCol = (id) => collection(db, 'board', id, 'people');
const itemsCol = () => collection(db, 'board', boardId, 'items');
const itemRef = (id) => doc(itemsCol(), id);
const membersCol = collection(db, 'members');

// Make a new random id for a card without writing anything yet.
export const newItemId = () => doc(itemsCol()).id;

// ---------------------------------------------------------------------------
//  Activity log: activity/{id} = { uid, board, action, detail, item?, ts }
//  Only the admin can read it (the "Activity" tab). Everyone writes their own
//  entries as they do things; the rules check the author and the time.
//  Logging never gets in the way: a failed log entry is silently dropped.
// ---------------------------------------------------------------------------
const activityCol = collection(db, 'activity');

// Last known copy of each card on the current board (filled by watchItems),
// so a log entry can say "voted on: Where shall we eat?" and not just an id.
const itemCache = new Map();

// A short human description of a card: 'note "buy milk"', 'poll "…"'.
function describe(item) {
  if (!item) return 'a card';
  const c = item.content || {};
  const text = c.text || c.question || c.caption || c.title || '';
  const short = text.length > 60 ? text.slice(0, 59) + '…' : text;
  return short ? `${item.type} "${short}"` : (item.type || 'card');
}

// Typing in a note saves every second and a chat can be busy: log those at
// most once per card every QUIET_MS, so the log stays readable.
const QUIET_MS = 2 * 60 * 1000;
const QUIET_ACTIONS = new Set(['edit', 'chat']);
const lastLogged = new Map(); // 'action:item' → time

export function logActivity(action, detail = '', { board = boardId, item = null } = {}) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  if (item && QUIET_ACTIONS.has(action)) {
    const key = action + ':' + item, now = Date.now();
    if (now - (lastLogged.get(key) || 0) < QUIET_MS) return;
    lastLogged.set(key, now);
  }
  const entry = { uid, board: board || '', action, detail: String(detail).slice(0, 160), ts: serverTimestamp() };
  if (item) entry.item = item;
  setDoc(doc(activityCol), entry).catch(() => {});
}

// The newest `count` entries, newest first: onData([{ id, ...entry }]).
export const watchActivity = (count, onData, onError) =>
  onSnapshot(query(activityCol, orderBy('ts', 'desc'), limit(count)),
    (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))), onError);

// Admin: empty the log (in batches of 400).
export async function clearActivity() {
  for (;;) {
    const snap = await getDocs(query(activityCol, limit(400)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

// ---------------------------------------------------------------------------
//  Auth
// ---------------------------------------------------------------------------
export const watchAuth = (cb) => onAuthStateChanged(auth, cb);
export async function login(email, password) {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  logActivity('login', '', { board: '' });
  return cred;
}
export const logout = () => signOut(auth);
export const resetPassword = (email) => sendPasswordResetEmail(auth, email.trim());

// ---------------------------------------------------------------------------
//  Your account and the boards you're on
// ---------------------------------------------------------------------------

// Snapshot of a collection as { id: data }.
const toMap = (snap) => { const m = {}; snap.forEach((d) => { m[d.id] = d.data(); }); return m; };

// Your own /members doc. onData(null) if there is none (not a member).
export function watchMyAccount(uid, onData, onError) {
  return onSnapshot(doc(membersCol, uid), (snap) => onData(snap.exists() ? snap.data() : null), onError);
}

// The people on one board: onData({ uid: { name, colour } }).
export const watchPeople = (id, onData, onError) =>
  onSnapshot(peopleCol(id), (snap) => onData(toMap(snap)), onError);

// A board's name: onData({ name } | null).
export const watchBoardInfo = (id, onData, onError) =>
  onSnapshot(boardRef(id), (snap) => onData(snap.exists() ? snap.data() : null), onError);

// ---------------------------------------------------------------------------
//  Admin only (the rules refuse these for anyone else)
// ---------------------------------------------------------------------------

// Every account: onData({ uid: { name, colour, admin, email, boards } }).
export const watchAccounts = (onData, onError) =>
  onSnapshot(membersCol, (snap) => onData(toMap(snap)), onError);

// Every board: onData([{ id, name }]).
export const watchBoards = (onData, onError) =>
  onSnapshot(collection(db, 'board'), (snap) =>
    onData(snap.docs.map((d) => ({ id: d.id, name: d.data().name || d.id }))), onError);

// One-time read of a board's people (for the admin panel).
export async function getPeople(id) {
  return toMap(await getDocs(peopleCol(id)));
}

export const saveMember = (uid, data) => setDoc(doc(membersCol, uid), data, { merge: true });

// Put someone on a board: their people doc + the board in their list, together.
export async function addToBoard(id, uid, { name, colour }) {
  const batch = writeBatch(db);
  batch.set(doc(peopleCol(id), uid), { name, colour });
  batch.update(doc(membersCol, uid), { boards: arrayUnion(id) });
  await batch.commit();
  logActivity('add person', name, { board: id });
}

export const updatePerson = (id, uid, { name, colour }) =>
  setDoc(doc(peopleCol(id), uid), { name, colour });

// Take someone off a board. Access ends at once; their cards stay.
// hasAccount=false when the account was already deleted (nothing to update).
export async function removeFromBoard(id, uid, hasAccount = true) {
  const batch = writeBatch(db);
  batch.delete(doc(peopleCol(id), uid));
  if (hasAccount) batch.update(doc(membersCol, uid), { boards: arrayRemove(id) });
  await batch.commit();
  logActivity('remove person', uid, { board: id });
}

// New board with the admin on it.
export async function createBoard(name, me, { name: myName, colour }) {
  const ref = doc(collection(db, 'board'));
  const batch = writeBatch(db);
  batch.set(ref, { name });
  batch.set(doc(peopleCol(ref.id), me), { name: myName, colour });
  batch.update(doc(membersCol, me), { boards: arrayUnion(ref.id) });
  await batch.commit();
  logActivity('new board', name, { board: ref.id });
  return ref.id;
}

export async function renameBoard(id, name) {
  await setDoc(boardRef(id), { name }, { merge: true });
  logActivity('rename board', name, { board: id });
}

// The board's look. Anyone on the board may change it (only this field).
export async function setBoardTheme(id, theme) {
  await updateDoc(boardRef(id), { theme });
  logActivity('theme', theme, { board: id });
}

// Remove an account everywhere: every board it's on, then the account.
export async function deleteAccount(uid, boards = []) {
  const batch = writeBatch(db);
  for (const id of boards) batch.delete(doc(peopleCol(id), uid));
  batch.delete(doc(membersCol, uid));
  await batch.commit();
}

// One-time move to multiple boards: everyone with an account goes on the
// existing board, with their current name and colour.
export async function migrateDefaultBoard(accounts) {
  const id = DEFAULT_BOARD_ID;
  const batch = writeBatch(db);
  if (!(await getDoc(boardRef(id))).exists()) batch.set(boardRef(id), { name: 'Corkboard' });
  for (const [uid, a] of Object.entries(accounts)) {
    batch.set(doc(peopleCol(id), uid), { name: a.name, colour: a.colour });
    batch.update(doc(membersCol, uid), { boards: arrayUnion(id) });
  }
  await batch.commit();
}

// Give an existing Firebase login (by its UID) an account and a board, e.g.
// someone whose account was deleted earlier but whose login still exists.
export async function addAccountByUid(uid, { name, colour, email, board }) {
  const batch = writeBatch(db);
  batch.set(doc(membersCol, uid), { name, colour, admin: false, ...(email ? { email } : {}), boards: [board] });
  batch.set(doc(peopleCol(board), uid), { name, colour });
  await batch.commit();
}

// Admin creates a login for a friend.
//
// Problem: the normal createUserWithEmailAndPassword() also SIGNS IN as the
// new user, which would log the admin out. Fix: a second, throw-away Firebase
// app instance whose login lives only in memory. We create the account
// there, read its uid, sign that instance out, and the admin stays logged in.
let helperAuth = null;
function getHelperAuth() {
  if (!helperAuth) {
    const helperApp = initializeApp(config, 'account-maker');
    helperAuth = initializeAuth(helperApp, { persistence: inMemoryPersistence });
    if (USE_EMULATORS) connectAuthEmulator(helperAuth, 'http://127.0.0.1:9099', { disableWarnings: true });
  }
  return helperAuth;
}

export async function createMemberAccount({ email, password, name, colour, admin, board }) {
  const ha = getHelperAuth();
  const cred = await createUserWithEmailAndPassword(ha, email.trim(), password);
  const uid = cred.user.uid;
  await signOut(ha);
  // Now (as the admin) make the account, and put it on the board if given.
  const batch = writeBatch(db);
  batch.set(doc(membersCol, uid), { name, colour, admin: !!admin, email: email.trim(), boards: board ? [board] : [] });
  if (board) batch.set(doc(peopleCol(board), uid), { name, colour });
  await batch.commit();
  return uid;
}

// ---------------------------------------------------------------------------
//  Board items (cards)
// ---------------------------------------------------------------------------

// Calls onData([{ id, ...fields }]) whenever any card changes.
// `hasPendingWrites` tells us a change is our own and not yet confirmed.
export function watchItems(onData, onError) {
  return onSnapshot(itemsCol(), (snap) => {
    // serverTimestamps: 'estimate' → our own just-written timestamps show
    // the local time instead of null until the server confirms them.
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
    itemCache.clear();
    items.forEach((i) => itemCache.set(i.id, i));
    onData(items);
  }, onError);
}

// Create a card. `fields` = { type, x, y, w, h, rot, z, content?, preview? }.
// `extraWrites(batch, itemDocRef)` lets a card type create its sub-documents
// (e.g. the chess game, the full-size picture) in the SAME atomic batch.
export async function createItem(uid, fields, extraWrites, id = newItemId()) {
  const ref = itemRef(id);
  const batch = writeBatch(db);
  batch.set(ref, { ...fields, createdBy: uid, createdAt: serverTimestamp() });
  if (extraWrites) extraWrites(batch, ref);
  await batch.commit();
  logActivity('add', describe({ type: fields.type, content: fields.content }), { item: id });
  return id;
}

// Position / size / stacking / preview — any member may change these.
export const updateItem = (id, patch) => updateDoc(itemRef(id), patch);

// Creator-only: replace the card's content map.
export async function updateContent(id, content) {
  await updateDoc(itemRef(id), { content });
  const old = itemCache.get(id);
  const what = old?.type === 'poll' && old.content?.closed !== content.closed
    ? (content.closed ? 'close poll' : 'reopen poll') : 'edit';
  logActivity(what, describe({ ...old, content }), { item: id });
}

// Delete a card AND everything stored under it. Firestore does not delete
// sub-collections automatically, so we list them and delete in batches
// (max 500 writes per batch; we use 400 to be safe). The card itself goes
// last so a half-finished delete can simply be retried.
export async function deleteItem(id, subcollections = []) {
  const ref = itemRef(id);
  const was = describe(itemCache.get(id));
  const toDelete = [];
  for (const name of subcollections) {
    const snap = await getDocs(query(collection(ref, name), limit(5000)));
    snap.forEach((d) => toDelete.push(d.ref));
  }
  toDelete.push(ref);
  for (let i = 0; i < toDelete.length; i += 400) {
    const batch = writeBatch(db);
    toDelete.slice(i, i + 400).forEach((r) => batch.delete(r));
    await batch.commit();
  }
  logActivity('delete', was, { item: id });
}

// ---------------------------------------------------------------------------
//  Pictures: full-size image lives in items/{id}/full/data = { webp }
// ---------------------------------------------------------------------------

// Use inside createItem's extraWrites so card + picture are saved atomically.
export const fullImageRef = (itemDocRef) => doc(itemDocRef, 'full', 'data');

// Fetch the full picture once (no live listener: pictures never change).
// Returns a data: URL string, or null if missing.
export async function loadFullImage(id) {
  const snap = await getDoc(fullImageRef(itemRef(id)));
  return snap.exists() ? snap.data().webp : null;
}

// ---------------------------------------------------------------------------
//  Chess: game state lives in items/{id}/state/game =
//    { fen, pgn, white, black, turn: 'w'|'b', status, updatedAt }
//  The card's `preview` mirrors { fen, white, black, turn, status } so the
//  board can draw the position and "your move" without another listener.
// ---------------------------------------------------------------------------
export const chessStateRef = (itemDocRef) => doc(itemDocRef, 'state', 'game');

// Live updates of the game while the card is open. onData(null) if missing.
export function watchChess(id, onData, onError) {
  return onSnapshot(chessStateRef(itemRef(id)),
    (snap) => onData(snap.exists() ? snap.data() : null), onError);
}

// A move: game state + card preview in one atomic batch. The rules only
// accept it from the player whose turn it is.
export async function saveChessMove(id, state, preview) {
  const batch = writeBatch(db);
  batch.update(chessStateRef(itemRef(id)), { ...state, updatedAt: serverTimestamp() });
  batch.update(itemRef(id), { preview });
  await batch.commit();
  logActivity('chess move', String(state.pgn || '').trim().split(/\s+/).pop() || '', { item: id }); // last move, e.g. Nf3
}

// Resign / agree a draw: either player may change only the status.
export async function setChessStatus(id, status, preview) {
  const batch = writeBatch(db);
  batch.update(chessStateRef(itemRef(id)), { status, updatedAt: serverTimestamp() });
  batch.update(itemRef(id), { preview });
  await batch.commit();
  logActivity('chess', status, { item: id });
}

// ---------------------------------------------------------------------------
//  Chat: messages live in items/{id}/messages/{msgId} = { uid, text, ts }
//  The card's `preview` = { text, uid, ts, mid } shows the last message on
//  the board without listening to the messages themselves.
// ---------------------------------------------------------------------------
const messagesCol = (id) => collection(itemRef(id), 'messages');

// Live list of the newest `count` messages, oldest first, while the chat is
// open. `hasMore` tells whether older ones exist (we ask for one extra).
export function watchMessages(id, count, onData, onError) {
  const q = query(messagesCol(id), orderBy('ts', 'desc'), limit(count + 1));
  return onSnapshot(q, (snap) => {
    const docs = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }), pending: d.metadata.hasPendingWrites }));
    onData(docs.slice(0, count).reverse(), docs.length > count);
  }, onError);
}

// Post a message and update the card's preview, in one batch. `ts` must be
// the server time (the rules check it), hence serverTimestamp().
export async function sendMessage(id, uid, text) {
  const ref = doc(messagesCol(id));
  const batch = writeBatch(db);
  batch.set(ref, { uid, text, ts: serverTimestamp() });
  batch.update(itemRef(id), { preview: { text: text.slice(0, 120), uid, ts: serverTimestamp(), mid: ref.id } });
  await batch.commit();
  logActivity('chat', describe(itemCache.get(id)), { item: id }); // not the message itself
}

// Delete one of your own messages. If it was the one shown on the board,
// `newPreview` replaces it (the previous message, or an empty preview).
export async function deleteMessage(id, msgId, newPreview) {
  const batch = writeBatch(db);
  batch.delete(doc(messagesCol(id), msgId));
  if (newPreview) batch.update(itemRef(id), { preview: newPreview });
  await batch.commit();
}

// ---------------------------------------------------------------------------
//  Polls: one vote doc per person at items/{id}/votes/{uid} = { choices, ts }.
//  The card's `preview.tally.{uid}` mirrors it so the board shows the bars.
// ---------------------------------------------------------------------------
const votesCol = (id) => collection(itemRef(id), 'votes');

// Live votes while the poll is open: onData({ uid: [index…] }).
export const watchVotes = (id, onData, onError) =>
  onSnapshot(votesCol(id), (snap) => {
    const m = {};
    snap.forEach((d) => { m[d.id] = d.data().choices || []; });
    onData(m);
  }, onError);

// Your vote (an empty list = no vote) + the board mirror, in one batch.
export async function castVote(id, uid, choices) {
  const batch = writeBatch(db);
  batch.set(doc(votesCol(id), uid), { choices, ts: serverTimestamp() });
  batch.update(itemRef(id), { ['preview.tally.' + uid]: choices });
  await batch.commit();
  const poll = itemCache.get(id);
  const picked = choices.map((i) => poll?.content?.options?.[i] ?? '?').join(', ');
  logActivity(choices.length ? 'vote' : 'unvote', `${describe(poll)}${picked ? ' → ' + picked : ''}`, { item: id });
}

// Expose a few things for sub-collection users (chat, chess, pictures).
export { db as firestore, itemRef, collection, doc, onSnapshot, setDoc, updateDoc, serverTimestamp };

// ---------------------------------------------------------------------------
//  Friendly error messages
// ---------------------------------------------------------------------------
export function friendlyError(e) {
  const code = e?.code || '';
  const map = {
    'auth/invalid-credential': 'Wrong email or password.',
    'auth/invalid-email': 'That email address looks wrong.',
    'auth/user-disabled': 'This account has been disabled.',
    'auth/too-many-requests': 'Too many attempts. Wait a minute and try again.',
    'auth/network-request-failed': 'No connection to the server.',
    'auth/email-already-in-use': 'That email already has a login. Use "Login UID" (UID from Firebase console → Authentication) instead.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'permission-denied': 'Not allowed (the security rules said no).',
    'unavailable': 'Offline — it will sync when the connection returns.',
  };
  return map[code] || e?.message || String(e);
}
