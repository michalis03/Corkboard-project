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
  writeBatch, serverTimestamp, query, limit, orderBy,
} from 'firebase/firestore';
import { firebaseConfig, USE_EMULATORS, BOARD_ID } from './config.js';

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
const itemsCol = collection(db, 'board', BOARD_ID, 'items');
const itemRef = (id) => doc(itemsCol, id);
const membersCol = collection(db, 'members');

// Make a new random id for a card without writing anything yet.
export const newItemId = () => doc(itemsCol).id;

// ---------------------------------------------------------------------------
//  Auth
// ---------------------------------------------------------------------------
export const watchAuth = (cb) => onAuthStateChanged(auth, cb);
export const login = (email, password) => signInWithEmailAndPassword(auth, email.trim(), password);
export const logout = () => signOut(auth);
export const resetPassword = (email) => sendPasswordResetEmail(auth, email.trim());

// ---------------------------------------------------------------------------
//  Members (/members/{uid} = { name, colour, admin, email })
// ---------------------------------------------------------------------------

// Calls onData({ uid: {name, colour, admin, email}, ... }) on every change.
// onError fires with code 'permission-denied' if this login isn't a member.
export function watchMembers(onData, onError) {
  return onSnapshot(membersCol, (snap) => {
    const map = {};
    snap.forEach((d) => { map[d.id] = d.data(); });
    onData(map);
  }, onError);
}

export const saveMember = (uid, data) => setDoc(doc(membersCol, uid), data, { merge: true });
export const removeMember = (uid) => deleteDoc(doc(membersCol, uid));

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

export async function createMemberAccount({ email, password, name, colour, admin }) {
  const ha = getHelperAuth();
  const cred = await createUserWithEmailAndPassword(ha, email.trim(), password);
  const uid = cred.user.uid;
  await signOut(ha);
  // Now (as the admin) give that uid access.
  await saveMember(uid, { name, colour, admin: !!admin, email: email.trim() });
  return uid;
}

// ---------------------------------------------------------------------------
//  Board items (cards)
// ---------------------------------------------------------------------------

// Calls onData([{ id, ...fields }]) whenever any card changes.
// `hasPendingWrites` tells us a change is our own and not yet confirmed.
export function watchItems(onData, onError) {
  return onSnapshot(itemsCol, (snap) => {
    // serverTimestamps: 'estimate' → our own just-written timestamps show
    // the local time instead of null until the server confirms them.
    onData(snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })));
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
  return id;
}

// Position / size / stacking / preview — any member may change these.
export const updateItem = (id, patch) => updateDoc(itemRef(id), patch);

// Creator-only: replace the card's content map.
export const updateContent = (id, content) => updateDoc(itemRef(id), { content });

// Delete a card AND everything stored under it. Firestore does not delete
// sub-collections automatically, so we list them and delete in batches
// (max 500 writes per batch; we use 400 to be safe). The card itself goes
// last so a half-finished delete can simply be retried.
export async function deleteItem(id, subcollections = []) {
  const ref = itemRef(id);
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
}

// Resign / agree a draw: either player may change only the status.
export async function setChessStatus(id, status, preview) {
  const batch = writeBatch(db);
  batch.update(chessStateRef(itemRef(id)), { status, updatedAt: serverTimestamp() });
  batch.update(itemRef(id), { preview });
  await batch.commit();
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
}

// Delete one of your own messages. If it was the one shown on the board,
// `newPreview` replaces it (the previous message, or an empty preview).
export async function deleteMessage(id, msgId, newPreview) {
  const batch = writeBatch(db);
  batch.delete(doc(messagesCol(id), msgId));
  if (newPreview) batch.update(itemRef(id), { preview: newPreview });
  await batch.commit();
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
    'auth/email-already-in-use': 'That email already has an account. Add them by UID instead.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'permission-denied': 'Not allowed (the security rules said no).',
    'unavailable': 'Offline — it will sync when the connection returns.',
  };
  return map[code] || e?.message || String(e);
}
