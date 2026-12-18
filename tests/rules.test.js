// Tests for ../firestore.rules, run against the local Firestore emulator.
//
//   cd tests && npm install && npm test
//
// `npm test` starts the emulator (needs Java 21+), runs this file with Node's
// built-in test runner, then stops the emulator again.

import { test, before, after, beforeEach, describe } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, collection, getDocs,
  serverTimestamp, writeBatch, Timestamp,
} from 'firebase/firestore';

let env;

// Our cast: the admin, Alice and Bob on board "main"; Carol only on board
// "other"; and a stranger who has a valid login (e.g. made their own account
// via the REST API) but no account doc and no board.
const ADMIN = 'uid_mike';
const ALICE = 'uid_alice';
const BOB = 'uid_bob';
const CAROL = 'uid_carol';
const STRANGER = 'uid_stranger';

const db = (uid) => env.authenticatedContext(uid).firestore();
const anonDb = () => env.unauthenticatedContext().firestore();

const ITEMS = 'board/main/items';
const PEOPLE = 'board/main/people';
const OTHER = 'board/other';

// A valid new note card for `uid`.
function note(uid, extra = {}) {
  return {
    type: 'note', x: 10, y: 20, w: 200, h: 160, rot: 0, z: 1,
    createdBy: uid, createdAt: serverTimestamp(),
    content: { text: 'hello', colour: '#ffeb80' },
    ...extra,
  };
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-corkboard',
    firestore: {
      rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

after(async () => { await env.cleanup(); });

// Fresh, seeded database for every test. Seeding bypasses the rules, just
// like the Firebase console does.
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'members', ADMIN), { name: 'Mike', colour: '#e4572e', admin: true, boards: ['main'] });
    await setDoc(doc(d, 'members', ALICE), { name: 'Alice', colour: '#17bebb', admin: false, boards: ['main'] });
    await setDoc(doc(d, 'members', BOB), { name: 'Bob', colour: '#76b041', admin: false, boards: ['main'] });
    await setDoc(doc(d, 'members', CAROL), { name: 'Carol', colour: '#ffc914', admin: false, boards: ['other'] });
    await setDoc(doc(d, 'board/main'), { name: 'Our board' });
    await setDoc(doc(d, PEOPLE, ADMIN), { name: 'Mike', colour: '#e4572e' });
    await setDoc(doc(d, PEOPLE, ALICE), { name: 'Alice', colour: '#17bebb' });
    await setDoc(doc(d, PEOPLE, BOB), { name: 'Bob', colour: '#76b041' });
    // A second board the main-board people must not see. The admin is NOT on it.
    await setDoc(doc(d, OTHER), { name: 'Secret board' });
    await setDoc(doc(d, OTHER, 'people', CAROL), { name: 'Carol', colour: '#ffc914' });
    await setDoc(doc(d, OTHER, 'items', 'n9'), { ...note(CAROL), createdAt: Timestamp.now() });
    await setDoc(doc(d, OTHER, 'items', 'c9'), { ...note(CAROL), type: 'chat', content: { title: 'Chat' }, createdAt: Timestamp.now() });
    await setDoc(doc(d, OTHER, 'items', 'c9/messages/m9'), { uid: CAROL, text: 'psst', ts: Timestamp.now() });
    // A note, a chat and a chess game, all created by Alice.
    await setDoc(doc(d, ITEMS, 'n1'), { ...note(ALICE), createdAt: Timestamp.now() });
    await setDoc(doc(d, ITEMS, 'c1'), { ...note(ALICE), type: 'chat', content: { title: 'Chat' }, createdAt: Timestamp.now() });
    await setDoc(doc(d, ITEMS, 'c1/messages/m1'), { uid: BOB, text: 'hi', ts: Timestamp.now() });
    await setDoc(doc(d, ITEMS, 'k1'), { ...note(ALICE), type: 'chess', content: {}, createdAt: Timestamp.now() });
    await setDoc(doc(d, ITEMS, 'k1/state/game'), {
      fen: 'start', pgn: '', white: ALICE, black: BOB, turn: 'w', status: 'active',
    });
    await setDoc(doc(d, ITEMS, 'i1'), { ...note(ALICE), type: 'image', content: { caption: 'x' }, createdAt: Timestamp.now() });
    await setDoc(doc(d, ITEMS, 'i1/full/data'), { webp: 'data:image/webp;base64,AAAA' });
  });
});

// ---------------------------------------------------------------------------
describe('who can read', () => {
  test('not signed in: cannot read anything', async () => {
    await assertFails(getDoc(doc(anonDb(), 'board/main')));
    await assertFails(getDocs(collection(anonDb(), ITEMS)));
  });

  test('signed in but not a member: gets nothing', async () => {
    await assertFails(getDoc(doc(db(STRANGER), 'board/main')));
    await assertFails(getDocs(collection(db(STRANGER), ITEMS)));
    await assertFails(getDocs(collection(db(STRANGER), 'members')));
    await assertFails(getDocs(collection(db(STRANGER), `${ITEMS}/c1/messages`)));
  });

  test('member: can read board, people, items and sub-documents', async () => {
    await assertSucceeds(getDoc(doc(db(BOB), 'board/main')));
    await assertSucceeds(getDocs(collection(db(BOB), PEOPLE)));
    await assertSucceeds(getDocs(collection(db(BOB), ITEMS)));
    await assertSucceeds(getDocs(collection(db(BOB), `${ITEMS}/c1/messages`)));
    await assertSucceeds(getDoc(doc(db(BOB), `${ITEMS}/k1/state/game`)));
    await assertSucceeds(getDoc(doc(db(BOB), `${ITEMS}/i1/full/data`)));
  });

  test('unknown collections are denied, even for the admin', async () => {
    await assertFails(getDoc(doc(db(ADMIN), 'secrets/x')));
    await assertFails(setDoc(doc(db(ADMIN), 'secrets/x'), { a: 1 }));
    await assertFails(setDoc(doc(db(ADMIN), `${ITEMS}/n1/other/x`), { a: 1 }));
  });
});

// ---------------------------------------------------------------------------
describe('members (admin-managed)', () => {
  const newMember = { name: 'Carol', colour: '#aabbcc', admin: false, email: 'c@x.com' };

  test('stranger cannot add themselves as a member', async () => {
    await assertFails(setDoc(doc(db(STRANGER), 'members', STRANGER), newMember));
  });

  test('normal member cannot add members or make themselves admin', async () => {
    await assertFails(setDoc(doc(db(ALICE), 'members', 'uid_carol'), newMember));
    await assertFails(updateDoc(doc(db(ALICE), 'members', ALICE), { admin: true }));
  });

  test('admin can add, edit and remove members', async () => {
    await assertSucceeds(setDoc(doc(db(ADMIN), 'members', 'uid_carol'), newMember));
    await assertSucceeds(updateDoc(doc(db(ADMIN), 'members', 'uid_carol'), { name: 'Caz' }));
    await assertSucceeds(deleteDoc(doc(db(ADMIN), 'members', 'uid_carol')));
  });

  test('admin cannot write junk into a members doc', async () => {
    await assertFails(setDoc(doc(db(ADMIN), 'members', 'uid_x'), { ...newMember, colour: 'red' }));
    await assertFails(setDoc(doc(db(ADMIN), 'members', 'uid_x'), { ...newMember, extra: 1 }));
  });

  test('admin cannot lock themselves out', async () => {
    await assertFails(deleteDoc(doc(db(ADMIN), 'members', ADMIN)));
    await assertFails(updateDoc(doc(db(ADMIN), 'members', ADMIN), { admin: false }));
  });

  test('a member reads only their own account; nobody but the admin lists accounts', async () => {
    await assertSucceeds(getDoc(doc(db(BOB), 'members', BOB)));
    await assertFails(getDoc(doc(db(BOB), 'members', ALICE)));
    await assertFails(getDocs(collection(db(BOB), 'members')));
    await assertSucceeds(getDocs(collection(db(ADMIN), 'members')));
  });

  test('a member cannot change their own board list', async () => {
    await assertFails(updateDoc(doc(db(BOB), 'members', BOB), { boards: ['main', 'other'] }));
  });

  test('admin can set the board list; more than 50 boards is rejected', async () => {
    await assertSucceeds(updateDoc(doc(db(ADMIN), 'members', BOB), { boards: ['main', 'other'] }));
    await assertFails(updateDoc(doc(db(ADMIN), 'members', BOB), { boards: Array.from({ length: 51 }, (_, i) => 'b' + i) }));
  });

  test('removed from the board: immediately loses access to it', async () => {
    await assertSucceeds(deleteDoc(doc(db(ADMIN), PEOPLE, BOB)));
    await assertFails(getDocs(collection(db(BOB), ITEMS)));
    await assertFails(getDoc(doc(db(BOB), 'board/main')));
  });
});

// ---------------------------------------------------------------------------
describe('boards are private from each other', () => {
  const otherPaths = [
    [OTHER], [OTHER, 'people', CAROL], [OTHER, 'items', 'n9'], [OTHER, 'items', 'c9/messages/m9'],
  ];

  test('someone on board main cannot read anything on board other', async () => {
    for (const p of otherPaths) await assertFails(getDoc(doc(db(ALICE), ...p)));
    await assertFails(getDocs(collection(db(ALICE), OTHER, 'people')));
    await assertFails(getDocs(collection(db(ALICE), OTHER, 'items')));
    await assertFails(getDocs(collection(db(ALICE), OTHER, 'items', 'c9', 'messages')));
  });

  test('someone on board other cannot read anything on board main', async () => {
    await assertFails(getDoc(doc(db(CAROL), 'board/main')));
    await assertFails(getDocs(collection(db(CAROL), PEOPLE)));
    await assertFails(getDocs(collection(db(CAROL), ITEMS)));
    await assertFails(getDocs(collection(db(CAROL), `${ITEMS}/c1/messages`)));
    await assertFails(getDoc(doc(db(CAROL), `${ITEMS}/k1/state/game`)));
    await assertFails(getDoc(doc(db(CAROL), `${ITEMS}/i1/full/data`)));
  });

  test('cannot write to a board you are not on', async () => {
    await assertFails(setDoc(doc(db(ALICE), OTHER, 'items', 'x'), note(ALICE)));
    await assertFails(updateDoc(doc(db(ALICE), OTHER, 'items', 'n9'), { x: 1 }));
    await assertFails(addDoc(collection(db(ALICE), OTHER, 'items', 'c9', 'messages'), { uid: ALICE, text: 'hi', ts: serverTimestamp() }));
  });

  test('admin sees every board name and people list, but not the cards of a board they are not on', async () => {
    await assertSucceeds(getDoc(doc(db(ADMIN), OTHER)));
    await assertSucceeds(getDocs(collection(db(ADMIN), OTHER, 'people')));
    await assertFails(getDocs(collection(db(ADMIN), OTHER, 'items')));
  });
});

// ---------------------------------------------------------------------------
describe('people (admin-managed)', () => {
  test('only the admin adds people to a board', async () => {
    await assertFails(setDoc(doc(db(ALICE), OTHER, 'people', ALICE), { name: 'Alice', colour: '#17bebb' }));
    await assertFails(setDoc(doc(db(STRANGER), PEOPLE, STRANGER), { name: 'Me', colour: '#17bebb' }));
    await assertSucceeds(setDoc(doc(db(ADMIN), OTHER, 'people', ALICE), { name: 'Al', colour: '#17bebb' }));
    await assertSucceeds(getDocs(collection(db(ALICE), OTHER, 'items')));
  });

  test('admin can create a board', async () => {
    await assertSucceeds(setDoc(doc(db(ADMIN), 'board/new'), { name: 'Family' }));
    await assertFails(setDoc(doc(db(ALICE), 'board/new2'), { name: 'Mine' }));
  });

  test('people docs hold only a valid name and colour', async () => {
    await assertFails(setDoc(doc(db(ADMIN), PEOPLE, CAROL), { name: 'Carol', colour: 'red' }));
    await assertFails(setDoc(doc(db(ADMIN), PEOPLE, CAROL), { name: '', colour: '#ffc914' }));
    await assertFails(setDoc(doc(db(ADMIN), PEOPLE, CAROL), { name: 'Carol', colour: '#ffc914', email: 'c@x.com' }));
  });

  test('a member cannot rename themselves or remove others', async () => {
    await assertFails(updateDoc(doc(db(BOB), PEOPLE, BOB), { name: 'Boss' }));
    await assertFails(deleteDoc(doc(db(BOB), PEOPLE, ALICE)));
  });
});

// ---------------------------------------------------------------------------
describe('items (cards)', () => {
  test('member can create a card as themselves', async () => {
    await assertSucceeds(setDoc(doc(db(BOB), ITEMS, 'new'), note(BOB)));
  });

  test('cannot create a card pretending to be someone else', async () => {
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'new'), note(ALICE)));
  });

  test('cannot create a card with unknown type or extra fields', async () => {
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'new'), note(BOB, { type: 'virus' })));
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'new'), note(BOB, { evil: true })));
  });

  test('note text over 2000 characters is rejected', async () => {
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'new'),
      note(BOB, { content: { text: 'x'.repeat(2001), colour: '#ffffff' } })));
  });

  test('any member can move / restack / resize a card', async () => {
    await assertSucceeds(updateDoc(doc(db(BOB), ITEMS, 'n1'), { x: 500, y: 600, z: 99, w: 300 }));
  });

  test('any member can update the preview', async () => {
    await assertSucceeds(updateDoc(doc(db(BOB), ITEMS, 'k1'), { preview: { fen: 'abc' } }));
  });

  test('non-creator cannot edit content or change type', async () => {
    await assertFails(updateDoc(doc(db(BOB), ITEMS, 'n1'), { 'content.text': 'hacked' }));
    await assertFails(updateDoc(doc(db(BOB), ITEMS, 'n1'), { type: 'chat' }));
    await assertFails(updateDoc(doc(db(BOB), ITEMS, 'n1'), { createdBy: BOB }));
  });

  test('creator can edit content', async () => {
    await assertSucceeds(updateDoc(doc(db(ALICE), ITEMS, 'n1'), { 'content.text': 'edited' }));
  });

  test('nobody can change createdBy, not even the creator', async () => {
    await assertFails(updateDoc(doc(db(ALICE), ITEMS, 'n1'), { createdBy: BOB }));
  });

  test('non-creator cannot delete; creator can', async () => {
    await assertFails(deleteDoc(doc(db(BOB), ITEMS, 'n1')));
    await assertSucceeds(deleteDoc(doc(db(ALICE), ITEMS, 'n1')));
  });

  test('creator can delete a chat card with everyone\'s messages in one batch', async () => {
    const d = db(ALICE);
    const b = writeBatch(d);
    b.delete(doc(d, ITEMS, 'c1/messages/m1')); // Bob's message
    b.delete(doc(d, ITEMS, 'c1'));
    await assertSucceeds(b.commit());
  });
});

// ---------------------------------------------------------------------------
describe('chat messages', () => {
  const msgs = `${ITEMS}/c1/messages`;

  test('member can post as themselves', async () => {
    await assertSucceeds(addDoc(collection(db(BOB), msgs), { uid: BOB, text: 'yo', ts: serverTimestamp() }));
  });

  test('cannot post a message as someone else', async () => {
    await assertFails(addDoc(collection(db(BOB), msgs), { uid: ALICE, text: 'fake', ts: serverTimestamp() }));
  });

  test('timestamp must be the server time', async () => {
    await assertFails(addDoc(collection(db(BOB), msgs), { uid: BOB, text: 'yo', ts: Timestamp.fromMillis(0) }));
  });

  test('text must be 1..2000 characters', async () => {
    await assertFails(addDoc(collection(db(BOB), msgs), { uid: BOB, text: '', ts: serverTimestamp() }));
    await assertFails(addDoc(collection(db(BOB), msgs), { uid: BOB, text: 'x'.repeat(2001), ts: serverTimestamp() }));
  });

  test('messages cannot be edited', async () => {
    await assertFails(updateDoc(doc(db(BOB), msgs, 'm1'), { text: 'changed' }));
  });

  test('delete only your own message', async () => {
    await assertFails(deleteDoc(doc(db(ADMIN), msgs, 'm1')));
    await assertSucceeds(deleteDoc(doc(db(BOB), msgs, 'm1')));
  });

  test('cannot post messages into a non-chat card', async () => {
    await assertFails(addDoc(collection(db(BOB), `${ITEMS}/n1/messages`), { uid: BOB, text: 'x', ts: serverTimestamp() }));
  });
});

// ---------------------------------------------------------------------------
describe('chess', () => {
  const game = `${ITEMS}/k1/state/game`;

  test('white (Alice) can move when it is white\'s turn', async () => {
    await assertSucceeds(updateDoc(doc(db(ALICE), game), { fen: 'after-e4', pgn: '1. e4', turn: 'b' }));
  });

  test('cannot move out of turn', async () => {
    await assertFails(updateDoc(doc(db(BOB), game), { fen: 'after-e5', pgn: '1. e5', turn: 'w' }));
  });

  test('a non-player cannot move', async () => {
    await assertFails(updateDoc(doc(db(ADMIN), game), { fen: 'x', turn: 'b' }));
  });

  test('players cannot be swapped', async () => {
    await assertFails(updateDoc(doc(db(ALICE), game), { black: ADMIN, turn: 'b' }));
  });

  test('either player may resign (status only), even out of turn', async () => {
    await assertSucceeds(updateDoc(doc(db(BOB), game), { status: 'resigned:b' }));
  });

  test('new game: both players must be members and creator must play', async () => {
    const d = db(BOB);
    const ok = writeBatch(d);
    ok.set(doc(d, ITEMS, 'k2'), note(BOB, { type: 'chess', content: {} }));
    ok.set(doc(d, ITEMS, 'k2/state/game'), { fen: 's', pgn: '', white: BOB, black: ALICE, turn: 'w', status: 'active' });
    await assertSucceeds(ok.commit());

    const notPlaying = writeBatch(d);
    notPlaying.set(doc(d, ITEMS, 'k3'), note(BOB, { type: 'chess', content: {} }));
    notPlaying.set(doc(d, ITEMS, 'k3/state/game'), { fen: 's', pgn: '', white: ALICE, black: ADMIN, turn: 'w', status: 'active' });
    await assertFails(notPlaying.commit());

    const otherBoardOpponent = writeBatch(d);
    otherBoardOpponent.set(doc(d, ITEMS, 'k5'), note(BOB, { type: 'chess', content: {} }));
    otherBoardOpponent.set(doc(d, ITEMS, 'k5/state/game'), { fen: 's', pgn: '', white: BOB, black: CAROL, turn: 'w', status: 'active' });
    await assertFails(otherBoardOpponent.commit());

    const strangerOpponent = writeBatch(d);
    strangerOpponent.set(doc(d, ITEMS, 'k4'), note(BOB, { type: 'chess', content: {} }));
    strangerOpponent.set(doc(d, ITEMS, 'k4/state/game'), { fen: 's', pgn: '', white: BOB, black: STRANGER, turn: 'w', status: 'active' });
    await assertFails(strangerOpponent.commit());
  });
});

// ---------------------------------------------------------------------------
describe('full-size pictures', () => {
  const full = `${ITEMS}/i1/full/data`;

  test('only the card creator can write the full picture', async () => {
    await assertFails(setDoc(doc(db(BOB), full), { webp: 'x' }));
    await assertSucceeds(setDoc(doc(db(ALICE), full), { webp: 'x' }));
  });

  test('picture string over the size cap is rejected', async () => {
    await assertFails(setDoc(doc(db(ALICE), full), { webp: 'x'.repeat(900001) }));
  });

  test('card + picture can be created together in one batch', async () => {
    const d = db(BOB);
    const b = writeBatch(d);
    b.set(doc(d, ITEMS, 'i2'), note(BOB, { type: 'image', content: { caption: 'cat' }, preview: { thumb: 'abc' } }));
    b.set(doc(d, ITEMS, 'i2/full/data'), { webp: 'abc' });
    await assertSucceeds(b.commit());
  });
});

// ---------------------------------------------------------------------------
describe('polls', () => {
  const poll = (uid, extra = {}) => note(uid, {
    type: 'poll',
    content: { question: 'Pizza or sushi?', options: ['Pizza', 'Sushi'], multi: false, colour: '#fff3a3', closed: false },
    preview: { tally: {} },
    ...extra,
  });
  const vote = (uid, choices = [0]) => ({ choices, ts: serverTimestamp() });

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ITEMS, 'p1'), { ...poll(ALICE), createdAt: Timestamp.now() });
      await setDoc(doc(ctx.firestore(), ITEMS, 'p2'), {
        ...poll(ALICE), content: { ...poll(ALICE).content, closed: true }, createdAt: Timestamp.now(),
      });
    });
  });

  test('member can create a poll', async () => {
    await assertSucceeds(setDoc(doc(db(BOB), ITEMS, 'pnew'), poll(BOB)));
  });

  test('a poll needs a question and 2..6 answers', async () => {
    const c = poll(BOB).content;
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'px'), poll(BOB, { content: { ...c, options: ['only one'] } })));
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'px'), poll(BOB, { content: { ...c, options: ['1', '2', '3', '4', '5', '6', '7'] } })));
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'px'), poll(BOB, { content: { ...c, question: '' } })));
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'px'), poll(BOB, { content: { ...c, evil: 1 } })));
  });

  test('member votes as themselves, with the board mirror in one batch', async () => {
    const d = db(BOB);
    const b = writeBatch(d);
    b.set(doc(d, ITEMS, 'p1/votes', BOB), vote(BOB, [1]));
    b.update(doc(d, ITEMS, 'p1'), { ['preview.tally.' + BOB]: [1] });
    await assertSucceeds(b.commit());
    await assertSucceeds(setDoc(doc(d, ITEMS, 'p1/votes', BOB), vote(BOB, [])));  // change / take back
  });

  test('cannot vote as someone else', async () => {
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'p1/votes', ALICE), vote(ALICE)));
  });

  test('cannot vote on a closed poll', async () => {
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'p2/votes', BOB), vote(BOB)));
  });

  test('cannot put votes on a card that is not a poll', async () => {
    await assertFails(setDoc(doc(db(BOB), ITEMS, 'n1/votes', BOB), vote(BOB)));
  });

  test('someone on another board cannot vote or see votes', async () => {
    await assertFails(setDoc(doc(db(CAROL), ITEMS, 'p1/votes', CAROL), vote(CAROL)));
    await assertFails(getDocs(collection(db(CAROL), ITEMS, 'p1', 'votes')));
  });

  test('only the creator can close the poll', async () => {
    const closed = { ...poll(ALICE).content, closed: true };
    await assertFails(updateDoc(doc(db(BOB), ITEMS, 'p1'), { content: closed }));
    await assertSucceeds(updateDoc(doc(db(ALICE), ITEMS, 'p1'), { content: closed }));
  });

  test('creator can delete the poll with everyone\'s votes', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), ITEMS, 'p1/votes', BOB), { choices: [0], ts: Timestamp.now() });
    });
    const d = db(ALICE);
    const b = writeBatch(d);
    b.delete(doc(d, ITEMS, 'p1/votes', BOB));
    b.delete(doc(d, ITEMS, 'p1'));
    await assertSucceeds(b.commit());
  });
});

// ---------------------------------------------------------------------------
describe('stickers', () => {
  test('member can stick a sticker (picture in preview.thumb, no content)', async () => {
    const s = note(BOB, { type: 'sticker', preview: { thumb: 'data:image/webp;base64,AAAA' } });
    delete s.content;
    await assertSucceeds(setDoc(doc(db(BOB), ITEMS, 's1'), s));
  });

  test('sticker cannot carry content or an oversized picture', async () => {
    await assertFails(setDoc(doc(db(BOB), ITEMS, 's2'), note(BOB, { type: 'sticker', content: { text: 'x' } })));
    const big = note(BOB, { type: 'sticker', preview: { thumb: 'x'.repeat(40001) } });
    delete big.content;
    await assertFails(setDoc(doc(db(BOB), ITEMS, 's3'), big));
  });
});

// ---------------------------------------------------------------------------
describe('board themes', () => {
  test('anyone on the board can change its theme', async () => {
    await assertSucceeds(updateDoc(doc(db(BOB), 'board/main'), { theme: 'night' }));
  });

  test('a member can change only the theme, not the name', async () => {
    await assertFails(updateDoc(doc(db(BOB), 'board/main'), { name: 'Mine now' }));
    await assertFails(updateDoc(doc(db(BOB), 'board/main'), { theme: 'night', name: 'x' }));
  });

  test('theme must be a short id', async () => {
    await assertFails(updateDoc(doc(db(BOB), 'board/main'), { theme: '<script>' }));
    await assertFails(updateDoc(doc(db(BOB), 'board/main'), { theme: 5 }));
  });

  test('someone on another board cannot change this board\'s theme', async () => {
    await assertFails(updateDoc(doc(db(CAROL), 'board/main'), { theme: 'night' }));
  });

  test('admin rename keeps the theme field allowed', async () => {
    await assertSucceeds(setDoc(doc(db(ADMIN), 'board/main'), { name: 'Renamed', theme: 'wood' }));
  });
});

// ---------------------------------------------------------------------------
describe('activity log', () => {
  const entry = (uid, extra = {}) => ({ uid, board: 'main', action: 'add', detail: 'note "hi"', ts: serverTimestamp(), ...extra });

  test('a member can log their own action on their board', async () => {
    await assertSucceeds(setDoc(doc(db(ALICE), 'activity', 'a1'), entry(ALICE, { item: 'n1' })));
    await assertSucceeds(setDoc(doc(db(ALICE), 'activity', 'a2'), entry(ALICE, { board: '', action: 'login', detail: '' })));
  });

  test('cannot log as someone else, with a fake time, or on a board you are not on', async () => {
    await assertFails(setDoc(doc(db(ALICE), 'activity', 'a1'), entry(BOB)));
    await assertFails(setDoc(doc(db(ALICE), 'activity', 'a1'), entry(ALICE, { ts: Timestamp.now() })));
    await assertFails(setDoc(doc(db(ALICE), 'activity', 'a1'), entry(ALICE, { board: 'other' })));
    await assertFails(setDoc(doc(db(STRANGER), 'activity', 'a1'), entry(STRANGER, { board: '' })));
    await assertFails(setDoc(doc(db(ALICE), 'activity', 'a1'), entry(ALICE, { extra: 1 })));
  });

  test('only the admin can read or clear the log; nobody can edit it', async () => {
    await assertSucceeds(setDoc(doc(db(ALICE), 'activity', 'a1'), entry(ALICE)));
    await assertFails(getDoc(doc(db(ALICE), 'activity', 'a1')));
    await assertFails(getDoc(doc(db(BOB), 'activity', 'a1')));
    await assertSucceeds(getDoc(doc(db(ADMIN), 'activity', 'a1')));
    await assertFails(updateDoc(doc(db(ADMIN), 'activity', 'a1'), { detail: 'x' }));
    await assertFails(deleteDoc(doc(db(ALICE), 'activity', 'a1')));
    await assertSucceeds(deleteDoc(doc(db(ADMIN), 'activity', 'a1')));
  });
});
