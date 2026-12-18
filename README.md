# 📌 Corkboard

A private, shared virtual corkboard for a few friends. Members pin **cards** on a
big pannable/zoomable board and drag them around. Every card shows a small preview
on the board and opens into a modal (desktop) or full-screen view (phone).

| Card | Status |
|---|---|
| 📝 **Note**: short text on a coloured background | ✅ Phase 1 |
| 🖼️ **Picture**: photo + caption | ✅ Phase 2 |
| 💬 **Chat**: live group chat, last message + unread dot on the board | ✅ Done |
| ♟️ **Chess**: a game between two members | ✅ Done |
| 📊 **Poll**: a question with 2–6 answers on a sticky note; everyone sees who voted what | ✅ Done |
| 🏷️ **Sticker**: a cut-out picture (transparent PNG) stuck straight on the cork, die-cut look | ✅ Done |

New things are added with the round **＋** button in the bottom-right corner. Polls can be voted on straight from the board: tap an answer on the note (tap it again to take your vote back).

**Activity log:** the admin panel has an **Activity** tab: who logged in or opened a board, added / edited / deleted cards, voted, wrote in a chat (not the message itself), played chess, changed a theme, and your own board changes. Filter by board or person, or clear it. Each person writes their own entries (the rules check who and when); only the admin can read them. Card moves are not logged, and note edits / chat are logged at most once per card every 2 minutes.

**Themes:** the 🎨 button in the top bar picks the board's background (cork, chalkboard, graph paper, polka dots, night sky and more, listed in `themes.js`). It changes for everyone on that board; anyone on the board may change it, and the rules let them touch only the `theme` field.

> _Screenshot / GIF placeholder: add `docs/screenshot.png` and link it here._

Live site: **https://michalis03.github.io/corkboard-project/**

---

## Contents

1. [Architecture](#architecture)
2. [Data model](#data-model)
3. [Security model](#security-model)
4. [Setup from scratch (Firebase console checklist)](#setup-from-scratch)
5. [Running locally](#running-locally)
6. [Deploying](#deploying)
7. [Adding a friend](#adding-a-friend)
8. [Adding a new card type](#adding-a-new-card-type)
9. [Free-tier limits](#free-tier-limits)
10. [Files](#files)

---

## Architecture

```
 Browser (GitHub Pages, static files)            Firebase (Spark / free plan)
 ┌───────────────────────────────────┐          ┌────────────────────────────┐
 │ index.html  import map → CDNs     │  HTTPS   │ Authentication (email/pw)  │
 │ app.js      login / member check  │ ───────▶ │ Firestore                  │
 │ board.js    pan, zoom, drag       │          │   + firestore.rules  ◀── the│
 │ cards/*.js  one file per card type│ ◀─────── │     only real security      │
 │ firebase.js all Firebase calls    │ realtime └────────────────────────────┘
 └───────────────────────────────────┘
```

- **No build step.** The browser loads React from **esm.sh** and Firebase from
  Google's CDN (**gstatic**) via the *import map* in `index.html`. Our own files
  are plain ES modules that `import` each other.
- **No JSX compiler: `htm` instead.** The brief asked for Babel-standalone JSX,
  but Babel compiles each `<script type="text/babel">` on its own, so
  `import ... from './board.js'` would make the browser load raw JSX and fail.
  [`htm`](https://github.com/developit/htm) gives almost the same syntax with no
  compile step:
  ```js
  html`<${Card} item=${item} onOpen=${open} />`      // ≈ <Card item={item} onOpen={open} />
  ```
  Values go in `${...}` instead of `{...}`. Components are written `<${Name}>`
  and closed with `<//>`.
- **Firestore cache.** `persistentLocalCache` + `persistentMultipleTabManager`:
  data is cached in the browser (IndexedDB) and shared between tabs. Reloads are
  fast and cheap, and edits made offline sync when you're back online.

## Data model

The key idea is **"the card on the board" is separate from "what's inside the
card"**. Moving a card never collides with a chess move, and loading the board
never downloads whole chats or full-size pictures.

```
members/{uid}                                  { name, colour, email, admin, boards: [boardId…] }
board/{boardId}                                { name }
board/{boardId}/people/{uid}                   { name, colour }   ← who is on this board
board/main/items/{itemId}                      { type, x, y, w, h, rot, z,
                                                 createdBy, createdAt,
                                                 content?,  ← creator-owned (note text/colour, caption…)
                                                 preview? } ← small data shown on the board
board/main/items/{chatId}/messages/{msgId}     { uid, text, ts }          (Phase 3)
board/main/items/{chessId}/state/game          { fen, pgn, white, black, turn, status }  (Phase 4)
board/main/items/{imgId}/full/data             { webp }  base64, loaded only when opened  (Phase 2)
```

- **One listener for the board**: `items`. Chat messages / chess state are only
  listened to while that card is open. Whoever changes them also updates the
  card's `preview` (last message, current position), so the board stays
  informative without extra listeners.
- **Positions** are written **once, on drop**, never during the drag. Clicking a
  card brings it to the front (`z = max + 1`). If two people move the same card
  at once, the last write wins.
- **Deleting a card** also deletes its sub-collection documents in client-side
  batches (Firestore doesn't cascade deletes). The card itself is deleted last,
  so an interrupted delete can just be retried.

### Change from the original brief: members in Firestore, not hard-coded

The brief had a hard-coded UID allowlist in `firestore.rules` plus a name/colour
map in `config.js`. You then asked for **an admin account that can create
accounts from inside the app**. A hard-coded list can't do that without editing
and re-deploying the rules for every new friend. So:

- `members/{uid}` documents are the allowlist **and** the name/colour map, in one
  place, so nothing needs keeping in sync.
- **Only admins can write `members`**, and the rules enforce that. The first admin
  (you) is created by hand in the Firebase console, which bypasses the rules.
- Cost: every request does one extra document lookup in the rules (`exists()`),
  which is billed as a read. With 3–5 people that's nothing.

### Several boards, private from each other

One site can hold several boards, each for a different group. **People on one
board can't tell any other board exists**: not its name, its people or its
cards. Only the admin creates boards and decides who is on them.

- **`board/{id}/people/{uid}` is the key to a board.** The rules let you read
  or write anything on a board only if your uid has a doc there. Names and
  colours live there too, so someone can have a different name on each board.
- **`members/{uid}` is the account**, readable only by that person and the
  admin. Its `boards` list is what the app uses to build the board switcher;
  the admin writes it in the same batch as the `people` doc.
- The top bar shows a board **switcher** only for people on 2+ boards. The last
  board used is remembered per device.
- Card modules get the current board's `people` as their `members` prop, so
  the chess opponent list and chat names only ever show people on this board.
- The admin's panel can see every board's name and people list, but the
  admin only sees a board's **cards** when the admin is on that board too
  (creating a board puts you on it).

Moving an existing single-board setup over: deploy the rules, push the site,
then open **👥 Boards** and press **Set up the current board**. That puts every
account on `board/main` with its current name and colour. Until you press it,
non-admins see "No board yet".

### Pictures without Firebase Storage

Storage isn't on the free plan, so photos are stored **as text inside Firestore
documents** (base64 `data:` URLs). Before uploading, the browser shrinks the
photo on a `<canvas>` (`cards/image.js` → `processPhoto`):

| Copy | Where | Size |
|---|---|---|
| thumbnail | `items/{id}.preview.thumb` | longest side 320 px, ≤ 30,000 chars (~22 KB) |
| full | `items/{id}/full/data.webp` | longest side 1600 px, ≤ 680,000 chars (~500 KB) |

- If a copy is too big, it tries lower quality (0.82 → 0.4), then 25 % smaller
  dimensions, and repeats. A 13.7 MB, 12-megapixel worst-case photo ends up at
  1200 px / ~450 KB in under 2 s.
- **WebP** is used where the browser can encode it. Older Safari can't, so it
  falls back to **JPEG** automatically. Phone photos stored sideways are
  rotated correctly (EXIF orientation).
- Files over 40 MB, non-images, and formats the browser can't decode (e.g.
  iPhone HEIC opened on Windows) are refused with a clear message.
- Card + thumbnail + full picture are written in **one batch**, so a card never
  exists without its picture. The full picture is fetched once when the card is
  opened (no live listener), with the blurred thumbnail shown meanwhile.

### Chat

- **Sending is one batch of 2 writes:** the message (`uid`, `text`, `ts` = server
  time) and the card's `preview` (`text` cut to 120 chars, `uid`, `ts`, `mid`).
  The board shows "Alice: …" and the time from `preview`.
- **Listening:** messages are only listened to while the chat is open, newest 50
  first. **Load older messages** adds 50 more at a time.
- **Unread dot:** a blue dot appears when the last message is newer than the last
  time *this device* opened the chat, and wasn't sent by you. "Last read" is kept
  in the browser's `localStorage`, so it costs **no database writes**. The catch:
  it's per device, so reading on the phone doesn't clear the dot on the PC.
  (Syncing it would mean one write per person per chat opening.)
- **Keys:** Enter sends, Shift+Enter adds a new line. On phones, use the ➤ button.
- **Deleting messages:** you can delete your own (✕). If it was the one shown on the
  board, the preview falls back to the previous message. Deleting the chat card
  deletes every message in it.
- **Renaming:** the creator can rename the chat (click the name at the top).

### Chess

- **Starting a game:** the creator picks the opponent and a colour (white, black or
  random). The card and `state/game` are created in one batch.
- **Moves:** drag a piece, or tap it and then tap the target square, which is
  easier on phones. Legal targets are shown as dots and the last move is
  highlighted. A pawn reaching the last rank asks which piece to promote to.
- **Each move is one batch of 2 writes:** `state/game` (`fen`, `pgn`, `turn`,
  `status`) plus the card's `preview` (`fen`, players, `turn`, `status`). The
  board draws its mini-board and the green **"Your move!"** dot from `preview`
  alone, with no listener on the game.
- **What's stored:** the whole move list (PGN), so chess.js can detect
  threefold repetition and the 50-move rule. Checkmate, stalemate and draws are
  detected automatically. Either player can resign at any time.
- **Loading:** chess.js and react-chessboard (~100 KB) are only downloaded the
  first time someone opens a chess card.
- **For a rematch,** start a new chess card.

## Security model

**The page is public, and that's fine.** Anyone can read the HTML/JS and the
Firebase config in `config.js`. The config isn't a secret: it only says *which*
project to talk to. Anyone can also call Firebase directly with the API key,
including **creating their own Auth account** through the REST API.

That's why a login alone gets you **nothing**. `firestore.rules` grants access
to a board only to a signed-in user who has a `board/{id}/people/{uid}`
document, and only the admin can create those. Everything not explicitly
allowed is denied.

What the rules **enforce**:

| Data | Rule |
|---|---|
| `members` (accounts) | read only your own (the admin reads all); only admins create/edit/remove; admins can't remove themselves or their own admin flag; `boards` ≤ 50 |
| boards | name readable by that board's people and the admin; only the admin creates/renames |
| `people` | readable by that board's people and the admin; only the admin adds/edits/removes; only `name` (1–40) and `colour` |
| items | that board's people read; create only as yourself (`createdBy == your uid`, `createdAt == server time`); **anyone** may change `x y w h rot z preview`; **only the creator** may change `content`/`type` or delete; known types only; size limits on text |
| messages | create only as yourself, with server timestamp, text 1–2000 chars; no edits; delete your own (or the chat card's creator deletes them all) |
| chess state | both players must be on the same board and the creator must be one of them; only the player whose `turn` it is may update; `white`/`black` can't change; either player may change only `status` (resign/draw) |
| full images | only the card's creator writes it; string ≤ 900,000 chars (under the 1 MiB doc limit) |
| anything else | denied |

What the rules **don't** enforce (accepted trade-offs among friends):

- **Chess move legality.** The rules check *who* moves, not *whether the move is
  legal*. chess.js checks that in the browser. A member with dev tools could
  write an illegal position. Among friends, fine.
- **`preview` contents.** Any member can update a card's preview (both chess
  players need to). Size is capped but the content isn't verified.
- **Removed members keep their Auth login**, but it can't read or write anything.
  Delete it in the console (Authentication → Users) if you want it gone.
- **Sign-up stays enabled** in Firebase Auth, because the app's "New login"
  button needs it. That's safe: a self-made account has no `members` doc and
  is on no board.
- **Whether an email has a login at all** can be guessed from Firebase Auth's
  login and password-reset responses. It doesn't reveal which board. Among
  friends: accepted.

Rules tests live in `tests/` (see [Running locally](#running-locally)).

## Setup from scratch

Do these once, in order. ☐ = tick when done.

1. ☐ **Create the project**: <https://console.firebase.google.com> → *Add
   project* → any name. Google Analytics: off (not needed).
2. ☐ **Register a Web app**: Project overview → *</>* (Web) → nickname
   "corkboard" → **don't** tick Firebase Hosting → *Register*. Copy the
   `firebaseConfig` values into **`config.js`**.
3. ☐ **Turn on email/password login**: Build → **Authentication** → *Get
   started* → Sign-in method → **Email/Password** → Enable → Save.
   _Leave "user sign-up" enabled: the in-app "Add member" needs it._
4. ☐ **Authorized domains**: Authentication → **Settings** → Authorized domains
   → *Add domain* → `michalis03.github.io`. (`localhost` is already there.)
5. ☐ **Create Firestore**: Build → **Firestore Database** → *Create database* →
   Standard edition → location **eur3 (Europe)** or e.g. `europe-west1` → start in
   **production mode**.
6. ☐ **Deploy the rules**. Either:
   - **Console (easiest):** Firestore → **Rules** tab → paste the whole of
     `firestore.rules` → *Publish*; or
   - **CLI:** see [Deploying](#deploying).
7. ☐ **Create your own login**: Authentication → Users → *Add user* → your
   email + a password. Copy the **User UID** shown in the list.
8. ☐ **Make yourself the first admin**: Firestore → Data → *Start collection* →
   Collection ID `members` → Document ID = **your UID** → fields:
   - `name` (string) `Mike`
   - `colour` (string) `#e4572e`  (must be `#` + 6 hex digits)
   - `admin` (boolean) `true`
   - `email` (string) your email (optional; enables "Reset password" in the app)
9. ☐ Open the site, log in, click **👥 Boards**, press **Set up the current
   board** (puts you on `board/main`), then add your friends. Make more boards
   with **＋ New board**.
10. ☐ _Optional hardening_: Google Cloud console → APIs & Services →
    **Credentials** → the "Browser key (auto created by Firebase)" →
    *Application restrictions: Websites* → add
    `https://michalis03.github.io/*`, `http://localhost:8000/*`,
    `http://127.0.0.1:8000/*` and the auth domain
    `https://project-corckboard.firebaseapp.com/*`. This stops other websites
    from using your key, which mainly protects your quota. It's not access
    control: the rules are.

## Running locally

Any static file server works. From the repo root:

```bash
python3 -m http.server 8000
```

- <http://localhost:8000/> uses the **real** Firebase project from `config.js`.
- <http://localhost:8000/?emu> uses the **local emulators** (fake data, nothing
  touches the cloud). An orange **EMULATOR** badge shows at the top. Start them
  first, in another terminal:

  ```bash
  cd tests && npm install
  npx firebase emulators:start --only auth,firestore --project demo-corkboard --config ../firebase.json
  ```
  Then create a user and make them admin. In a third terminal:
  ```bash
  UID=$(curl -s -X POST "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key" -H 'Content-Type: application/json' -d '{"email":"mike@test.com","password":"secret123","returnSecureToken":true}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["localId"])')
  curl -s -X PATCH "http://127.0.0.1:8080/v1/projects/demo-corkboard/databases/(default)/documents/members/$UID" -H 'Authorization: Bearer owner' -H 'Content-Type: application/json' -d '{"fields":{"name":{"stringValue":"Mike"},"colour":{"stringValue":"#e4572e"},"admin":{"booleanValue":true},"email":{"stringValue":"mike@test.com"}}}'
  ```

### Rules tests

```bash
cd tests
npm install
npm test        # starts the Firestore emulator, runs tests/rules.test.js, stops it
```

**Java is required** for the emulator, and current firebase-tools (v16) needs
**Java 25 or newer**:

- Windows / macOS: install *Temurin 25* from <https://adoptium.net> (tick "set
  JAVA_HOME" in the Windows installer).
- Ubuntu/Debian: `sudo apt install openjdk-25-jdk-headless`
- Check: `java -version`

## Deploying

**Site:** push to `main`. GitHub Pages serves the repo root (that's why
`.nojekyll` exists: it tells Pages to serve files as they are). Changes are live
about a minute later. Pages settings: *repo → Settings → Pages → Deploy from
a branch → `main` / root*.

**Rules** (whenever `firestore.rules` changes), either paste them in the console
(Firestore → Rules → Publish), or with the CLI on your PC:

```bash
npm install -g firebase-tools
firebase login            # opens a browser; never paste tokens anywhere
```

`.firebaserc` already points at the project (`project-corckboard`), so just run:

```bash
firebase deploy --only firestore:rules
```

## Adding a friend

1. Log in as the admin → **👥 Boards** → pick the board → *Add someone* →
   **New login**: their email, a starting password, their name on this board,
   colour → *Add to board*.
2. Tell them the email + password (in person or by message), and suggest they use
   *Forgot password?* on the login screen to set their own.

That's it: no rules edit, no deploy. Behind the scenes the app creates the Auth
account through a second, in-memory Firebase instance (so you stay logged in),
then writes `members/{theirUid}` and `board/{id}/people/{theirUid}` together.

- **Put someone on another board too**: pick that board → *Existing account*.
  They get a switcher in the top bar. Nobody on either board sees the other.
- **They already have a login but no account** (e.g. you deleted the account
  earlier): use **Login UID** with their UID from Authentication → Users.
- **Take someone off a board**: their row → *Remove*. Access to that board ends
  immediately; their cards stay. **Delete the account** (Accounts tab) to take
  them off every board. Optionally delete the login in the console.
- **Make someone admin**: Accounts tab → *Edit* → tick *admin*. An admin can see
  every board's people, so only do this for people who may.

## Adding a new card type

Example: a "poll" card.

1. **Copy** `cards/note.js` to `cards/poll.js`. Change `type: 'poll'`, `label`,
   `icon` and `size`, and write:
   - `newItem()`: returns the new card's `{ content, preview }`. **Or**
     `CreateDialog({ me, members, onCreate, onCancel })`: a small form that calls
     `onCreate(fields, extraWrites)`, where `extraWrites(batch, itemRef)` can add
     sub-documents in the same atomic batch.
   - `Preview({ item, members, me })`: the small view on the board.
   - `Expanded({ item, members, me, close })`: the opened view.
   - `subcollections: ['votes']`: anything stored under the card, so deleting
     the card cleans it up.
2. **Register** it in `cards/index.js`: `import poll from './poll.js'` and add
   `[poll.type]: poll` to `CARD_TYPES`. The add button and modal appear by
   themselves.
3. **Rules**: in `firestore.rules`, add `'poll'` to `knownType()`. If it has
   `content`, add a `d.type != 'poll' || (...)` block to `validContent()`. If
   it has a sub-collection, add a `match /votes/{voteId} { ... }` block inside
   `match /items/{itemId}`.
4. **Test the rules**: add cases to `tests/rules.test.js` and run `npm test`.
5. **Deploy rules first, then push the site.** (If the site goes out first,
   creating the new card fails with "Not allowed" until the rules catch up.)

## Free-tier limits

Spark plan: **50k reads, 20k writes, 20k deletes per day**, 1 GiB stored, and
**1 MiB per document**. How the design stays well inside them for 3–5 people:

- **Drag = 1 write** (on drop), not one per mouse move. Opening a card = at most
  1 write (bring to front, skipped if it's already on top).
- **Notes save 1 s after you stop typing** (and on close), not per keystroke.
- **The board is one listener.** Opening the app costs about one read per card,
  and the multi-tab cache means extra tabs don't re-read. After that, only
  changes are sent.
- **Chats/chess are listened to only while open**, and chats load the latest ~50
  messages. The board uses `preview` instead.
- **Pictures**: a few-KB thumbnail in `preview`, the full image (≤ ~500 KB WebP,
  base64 stays under the 1 MiB doc limit) only fetched when opened.
- Rough budget: 5 people × 50 board loads × 100 cards ≈ 25k reads/day, only half
  the free allowance, and in practice far fewer thanks to the cache.

## Files

| File | What it does |
|---|---|
| `index.html` | page shell + import map (CDN URLs and versions) |
| `config.js` | Firebase web config (public), colours, zoom limits, emulator switch |
| `firebase.js` | **every** Firebase call: auth, members, items, deletes, friendly errors |
| `app.js` | login → member check → board; top bar |
| `board.js` | pan / pinch / wheel zoom, card drag, add buttons, card modal |
| `cards/index.js` | registry of card types (the extension point) |
| `cards/note.js` | the Note card |
| `cards/image.js` | the Picture card + in-browser photo shrinking |
| `cards/chat.js` | the Chat card (messages, unread dot, paging) |
| `cards/chess.js` | the Chess card (chess.js + react-chessboard, loaded on first open) |
| `admin.js` | Boards & people panel (admin only): boards, who is on each, accounts |
| `ui.js` | `Modal`, `Avatar` |
| `html.js` | `htm` + React hooks in one import |
| `styles.css` | all styles; phones get full-screen modals below 640 px |
| `firestore.rules` | **the security** |
| `firebase.json`, `.firebaserc` | Firebase CLI config (rules deploy, emulator ports) |
| `tests/` | rules tests (`npm test`) |

## Controls

- **Desktop:** drag the cork to pan; two-finger scroll pans; **Ctrl + scroll** (or
  trackpad pinch) zooms; −/+/⤢ buttons bottom-left. Click a card to open it, drag
  it to move it. Cards also open with Tab + Enter.
- **Phone:** one finger pans (even when it starts on a card), two fingers
  pinch-zoom, tap a card to open it. To move a card, **press and hold** it for
  a moment until it lifts (Android phones buzz), then drag. A one-time tip
  explains this. Opened cards fill the screen and shrink to fit above the
  on-screen keyboard; text boxes use 16 px text so iPhones don't zoom in.
