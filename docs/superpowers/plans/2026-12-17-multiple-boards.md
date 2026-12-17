# Multiple Private Boards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Several boards on one site, each with its own people, invisible to people on other boards; only the admin manages them.

**Architecture:** Access to a board = a doc at `board/{boardId}/people/{uid}`. Accounts (`members/{uid}`) become private to self + admin and carry a `boards` list for the switcher. `firebase.js` paths take a board id; the app picks the current board and passes that board's people map where `members` used to go.

**Tech Stack:** Firestore rules v2, @firebase/rules-unit-testing + node:test, React via htm (no build).

**Spec:** `docs/superpowers/specs/2026-12-17-multiple-boards-design.md`

## Global Constraints

- People doc fields: `name` (string 1–40), `colour` (`^#[0-9a-fA-F]{6}$`), nothing else.
- `members` doc fields: `name`, `colour`, `admin` required; `email`, `createdAt`, `boards` optional; `boards` is a list, size ≤ 50.
- Board doc: `{ name }`, string ≤ 80.
- Emails never stored on `people` docs.
- Only the global admin (`members/{me}.admin == true`) writes `board/*`, `people`, `members`.
- Admin reads board name + people of every board; reads items only if on the board.
- Keep the collection name `members`; keep board id `main` for the existing board.

## Review Focus

1. Person on A tries any read on B (board doc, people, items, messages, state, full) → all denied. (Task 1 tests.)
2. Non-admin lists `members` or reads another account → denied; reads own → allowed. (Task 1.)
3. Chess game with an opponent who is a member of another board only → denied. (Task 1.)
4. Account with `boards: []` or a stale board id it's no longer on → app shows "not on any board" / skips the stale id instead of a blank board or crash. (Task 3, manual check in emulator.)
5. Admin before migration (no `board/main/people`) → panel offers "Set up the current board"; after it, everyone sees `main`. (Task 4, manual check.)

---

### Task 1: Rules + rules tests

**Files:** Modify `firestore.rules`, `tests/rules.test.js`

- [ ] Seed: `board/main/people/{ADMIN,ALICE,BOB}`, a second board `board/other` with `people/{CAROL}` and one note + chat message; members docs get `boards`.
- [ ] Update existing tests: "member can read members" → BOB reads `members/BOB` ok, listing `members` fails; "removed member loses access" → admin deletes `board/main/people/BOB`.
- [ ] New tests: `isolation` (ALICE denied every path on `board/other`, CAROL denied every path on `main`); `people admin-only` (ALICE can't write people; admin can; junk fields rejected); `boards field` (admin can set `boards`; >50 rejected); chess `opponent on another board` denied; admin reads `board/other` doc + people but not its items.
- [ ] Rules: add `onBoard(boardId)`, `onBoardUid(boardId, uid)`; `members` read = self or admin; `validMember` allows `boards`; `board/{id}` read = onBoard or admin; new `match /people/{uid}`; replace `isMember()` with `onBoard(boardId)` under items; chess create uses `onBoardUid`.
- [ ] Run `cd tests && npm test` → all pass (needs Java 25).
- [ ] Commit.

### Task 2: firebase.js board-aware paths

**Files:** Modify `firebase.js`, `config.js`

**Produces:**
- `setBoard(boardId: string)` — sets the module's current board; all item/message/chess/image functions use it (signatures unchanged, so cards need no edits).
- `watchMyAccount(uid, onData(acc|null), onError)`
- `watchPeople(boardId, onData({uid:{name,colour}}), onError)`
- `watchBoardInfo(boardId, onData({name}|null), onError)`
- Admin: `watchAccounts(onData)`, `watchBoards(onData([{id,name}]))`, `createBoard(name, me, meName, meColour) -> id`, `renameBoard(id, name)`, `addToBoard(boardId, uid, {name, colour})` (batch: people doc + `arrayUnion` boards), `updatePerson(boardId, uid, {name, colour})`, `removeFromBoard(boardId, uid)` (batch: delete people + `arrayRemove`), `deleteAccount(uid, boards)` (batch: every people doc + member doc), `createMemberAccount({email,password,name,colour,admin,boardId})`, `saveMember(uid, data)`, `migrateMainBoard(accounts)`.
- [ ] `config.js`: replace `BOARD_ID` with `DEFAULT_BOARD_ID = 'main'`.
- [ ] Commit with Task 3.

### Task 3: App start-up, switcher, people map

**Files:** Modify `app.js`, `styles.css`

- [ ] Flow: auth → `watchMyAccount` (permission-denied or null → NotMember) → board id = localStorage `corkboard.board` if in `boards`, else `boards[0]`; admin with empty boards still gets the top bar + panel; non-admin with none → "not on any board yet".
- [ ] `setBoard(id)` then `watchPeople` + `watchBoardInfo` + `watchItems`; `<Board members={people}>`.
- [ ] Top bar: board name; `<select>` switcher when `boards.length > 1`. Avatar/name from people[me] falling back to account.
- [ ] Commit.

### Task 4: Admin panel

**Files:** Modify `admin.js`, `styles.css`

- [ ] Tabs "Boards" and "Accounts". Boards: list + "New board"; selected board → rename, people rows (edit name/colour, remove from board), add existing account (select) or new login.
- [ ] Accounts: name/email/uid, admin tag, reset password, edit default name/colour/admin, delete account (confirm).
- [ ] Migration banner when `board/main` people list is empty: "Set up the current board" → `migrateMainBoard(accounts)`.
- [ ] Commit.

### Task 5: Verify + docs

- [ ] `npm test` all green.
- [ ] Emulator: two users on different boards; check switcher, isolation, chess opponent list, migration button.
- [ ] README: data model, security table, adding a friend, boards, accepted leaks. Commit.
