// =============================================================================
//  config.js — settings you may want to change. NOTHING in here is secret.
// =============================================================================
//
//  The Firebase web config below is meant to be public: it only tells the
//  browser WHICH Firebase project to talk to. What anyone may do with it is
//  decided by firestore.rules. Paste the values from:
//    Firebase console → Project settings → General → Your apps → Web app → Config
//
//  Member names and colours are NOT here: they live in Firestore under
//  /members/{uid}, managed from the app's "Members" panel (admins only).

export const firebaseConfig = {
  apiKey: 'AIzaSyD1qeRhnwF9uBd-vHIQaaGTt0WP-NXLWiE',
  authDomain: 'project-corckboard.firebaseapp.com',
  projectId: 'project-corckboard',
  storageBucket: 'project-corckboard.firebasestorage.app',
  messagingSenderId: '134073793699',
  appId: '1:134073793699:web:c56cfbfa78057c1ea29316',
};

// True until the placeholders above are replaced. The app then shows a
// "not configured yet" screen instead of crashing.
export const NOT_CONFIGURED = firebaseConfig.projectId === 'YOUR_PROJECT_ID';

// Local development against the Firebase emulators (no real data touched):
//   open  http://localhost:8000/?emu   (see README → "Running locally").
export const USE_EMULATORS =
  ['localhost', '127.0.0.1'].includes(location.hostname) &&
  new URLSearchParams(location.search).has('emu');

// The board that existed before multiple boards; also the fallback board id.
export const DEFAULT_BOARD_ID = 'main';

// Colours offered for notes and for members.
export const NOTE_COLOURS = ['#fff3a3', '#ffd1dc', '#c8f7c5', '#cde7ff', '#ffe0b3', '#e6d4ff', '#ffffff'];
export const MEMBER_COLOURS = ['#e4572e', '#17bebb', '#76b041', '#ffc914', '#7e52a0', '#2e86ab', '#d81159', '#5c4033'];

// Zoom limits for the board.
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;
