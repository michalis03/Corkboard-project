# Multiple private boards — design

Date: 2026-12-17 · Status: draft for approval

## Intent

Mike runs one Corkboard site for several separate friend groups. Each group gets
its own board. People on board A must not be able to tell that board B exists:
not its cards, its name, or who is on it. Only Mike (the admin) creates boards
and decides who is on each one.

## Goals

- Any number of boards, each with its own list of people.
- A person can be on more than one board; they see only the boards they are on.
- Everything about a board (name, people, cards, chats, chess, pictures) is
  readable only by that board's people and the admin. Enforced by
  `firestore.rules`, not just hidden in the UI.
- Names and colours are per board, so a person can show up differently on two
  boards and nothing links them.
- The existing board (`board/main`) and everyone on it keep working.

## Non-goals

- Board owners or per-board admins (only the global admin manages boards).
- Invite links or self-service joining.
- Moving or copying cards between boards.
- Syncing chat "unread" across devices (unchanged).

## Anti-goals (a failure even if it works)

- Any non-admin can list accounts, emails, or boards they are not on.
- A board member can pick a chess opponent from another board.
- A removed person keeps any read access.

## Constraints

- Firebase Spark (free) plan: no Cloud Functions, so all security is in rules.
- Static site, no build step (htm + import map), as today.
- Each rules check should stay at about one extra document read per request.

## Approaches considered

1. **Per-board people sub-collection (chosen).** `board/{id}/people/{uid}`
   holds that board's member list; rules check `exists()` on it. Clean
   isolation per board, one `exists()` per request, names per board.
2. **Board list on the account doc** (`members/{uid}.boards` checked in rules
   with `boardId in get(...).boards`). Also one read, but names/colours stay
   global, and listing a board's people would need the global `members` list
   to be readable, which leaks people across boards.
3. **Separate Firebase project per group.** Perfect isolation but every group
   needs its own setup, config and deploy. Too much admin for a few friends.

Decision (Mike): only the admin creates boards and adds people.

## Data model

```
members/{uid}                    { name, colour, admin, email?, boards: [boardId…] }
                                 ← the account. Read: that user + admin. Write: admin.
board/{boardId}                  { name }
                                 ← read: board people + admin. Write: admin.
board/{boardId}/people/{uid}     { name, colour }
                                 ← read: board people + admin. Write: admin.
board/{boardId}/items/…          unchanged layout (items, messages, state, full)
```

- `members/{uid}.boards` is just the list the app uses to build the board
  switcher. The admin keeps it in step with `people` docs by writing both in
  one batch. It is not used for access: `people` is.
- `members/{uid}.name/colour` are the defaults offered when adding that person
  to another board.
- Emails stay only on `members` (admin + self), never on `people`.

## Rules (summary of changes)

- `isAdmin()` unchanged (global admin flag on `members/{me}`).
- New `onBoard(boardId)` = signed in and `exists(board/$(boardId)/people/$(me))`.
- New `onBoardUid(boardId, uid)` for the chess opponent check (replaces
  `isMemberUid`).
- `members/{uid}`: read if `uid == me || isAdmin()`; write admin only (as now),
  plus `boards` validated as a list of ≤ 50 strings.
- `board/{boardId}`: read if `onBoard(boardId) || isAdmin()`; write admin.
- `board/{boardId}/people/{uid}`: read if `onBoard(boardId) || isAdmin()`;
  create/update/delete admin only; fields `name` (1–40), `colour` (#rrggbb).
- Everything under `items`: every `isMember()` becomes `onBoard(boardId)`.
  The admin gets no special read of a board's cards: to use a board, the admin
  is on it like anyone else (the app adds the admin when creating a board).

## App changes

- **Start-up:** after login, read `members/{me}` (own doc only). Missing →
  "Not on the list" screen as today. `boards` empty → "You're not on any board
  yet" screen.
- **Current board:** the last one used on this device (`localStorage`), else the
  first in `boards`. All paths in `firebase.js` take a board id instead of the
  fixed `BOARD_ID`. Listeners: the board's `people` + its `items`.
- **Board switcher:** a dropdown with the board name in the top bar, shown only
  when the person is on 2+ boards. One board → just the name (or nothing).
- **Cards:** the `members` prop they get becomes the current board's `people`
  map. Chess opponent picker, chat names, avatars therefore only show people
  on this board. No card code changes beyond that.
- **Admin panel ("👥 Boards & people"), admin only:**
  - list of boards → pick one → its people (edit name/colour, remove from
    board), "Add to this board": an existing account (picked from the
    account list) or a new login (as today), rename board;
  - "New board": name → creates it with the admin on it;
  - "Accounts" tab: all accounts with email, reset password, delete account
    (removes the `members` doc and every `people` doc for it).
- **Migration of the current board:** if the admin opens the panel and
  `board/main` has no `people`, a one-click "Set up the current board" adds
  every existing account to `board/main/people` (name/colour copied) and sets
  each account's `boards` to `['main']`. Until that runs, non-admins see
  "not on any board" — so: deploy rules + site, then press the button straight
  away.

## Known leaks accepted

- Firebase Auth's login/reset can reveal whether an email has an account at all
  (not which board). Among friends: accepted; note in README.
- Card `createdBy` uids are visible within a board (as today).

## Testing

Extend `tests/rules.test.js`:
- A person on board A can read A's board/people/items/messages/state/full and
  is refused every read and write on board B.
- A non-admin can read only their own `members` doc; listing `members` fails.
- Only the admin can create boards, people docs, and edit `boards`.
- Chess game creation refuses an opponent not on the same board.
- Removing someone's `people` doc ends their access to that board immediately.
- All existing tests pass with `ITEMS = 'board/main/items'` plus a seeded
  `board/main/people`.

## Deploy order

1. Run rules tests. 2. Deploy rules. 3. Push the site. 4. Admin opens the
panel and runs "Set up the current board". (Between 2 and 4 non-admins can't
open the board: a few minutes.)

## Calls made while writing this up (Claude's, easy to change)

- Admin can see every board's name and people list in the panel, but can only
  read a board's cards if the admin is on that board.
- Removing someone from a board: one batch deletes their `people` doc and
  removes the id from their `boards`. Their cards stay and show "Someone".
- Deleting a whole board is left out of the first version (it needs every
  card's sub-collections deleted first); it can come later.
- Collection name `members` is kept for accounts to avoid a data migration.

## Left to the builder

Exact UI layout of the admin panel and switcher, file split (e.g. a new
`boards.js`), and error wording.
