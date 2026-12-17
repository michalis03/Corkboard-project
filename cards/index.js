// =============================================================================
//  cards/index.js — the list of card types the app knows.
// =============================================================================
//  To add a new card type (poll, to-do, dice…):
//    1. Copy cards/note.js to cards/<yourtype>.js and change it.
//    2. Import it below and add it to CARD_TYPES.
//    3. Add the type name to knownType() in firestore.rules (and a
//       validContent() section if it has `content`), then deploy the rules.
//  The board, the "add" buttons and the open/close modal pick it up
//  automatically. See README → "Adding a new card type".
//
//  A card module's default export looks like this:
//  {
//    type: 'note',                 // stored in the item doc's `type` field
//    label: 'Note', icon: '📝',     // for the "add" button
//    size: { w: 200, h: 180 },      // default size on the board
//
//    // EITHER: build the new card's fields directly (no questions asked)…
//    newItem: () => ({ content: {...}, preview: {...} }),
//    // …OR: show a small form first. Call onCreate(fields, extraWrites)
//    // when done, or onCancel(). extraWrites(batch, itemRef) may add
//    // sub-documents in the same atomic batch.
//    CreateDialog: ({ me, members, onCreate, onCancel }) => html`…`,
//
//    Preview:  ({ item, members, me }) => html`…`,  // small view on the board
//    Expanded: ({ item, members, me, close }) => html`…`, // opened view
//    frameStyle: (item) => ({ background: … }),     // optional card style
//    subcollections: ['messages'],  // deleted together with the card
//    openAfterCreate: false,        // don't open the card right after adding it
//    expandedSize: 'small' | 'large',  // modal width on desktop
//  }

import note from './note.js';
import image from './image.js';
import chess from './chess.js';
import chat from './chat.js';
import poll from './poll.js';
import sticker from './sticker.js';

export const CARD_TYPES = {
  [note.type]: note,
  [poll.type]: poll,
  [image.type]: image,
  [sticker.type]: sticker,
  [chat.type]: chat,
  [chess.type]: chess,
};

// Order of the options in the ＋ add menu.
export const CARD_TYPE_LIST = Object.values(CARD_TYPES);
