# DecorAIt — AI-Powered Interior Design

DecorAIt is a mobile-first web app for making a room decision you can actually
act on. Photograph the room you have, see it redesigned, draw the plan, and
work out what you need to build. Everything happens to _your actual room_ —
not a mood board of somebody else's.

## What's in it

Three workspaces share one shell, plus a set of AI tools that cut across them.

**Redesign** (`/`, `/design`, `/result`) — the core flow.
Upload or photograph a room (or drop one anywhere on the home page), or start
from one of three sample rooms (`public/samples/`, from the marketing site). Room type is **detected, not asked**. Pick one of
34 styles (`src/styleCatalog.js`: eight popular ones up front, the rest under
four headings behind "All styles"; each tile is a photo of the sample
apartment furnished in that style with the app's own prompt, made once by
`npm run thumbnails:styles -- --run` into `public/styles/`) or match a photo
of a room you like ("Match a photo", `src/referenceStyle.js`: the photo is
sent second, and the model is told to take its look, not its walls or layout),
optionally a color palette for the
furniture, fabrics and decor (`src/palettes.js`: a preset or up to three
colors of your own; walls and floors keep theirs), optionally choose which
items to include, and for a furnished room say whether to rearrange, add to, or
start over. The free staging model draws only the styles it has a faithful
name for, with no palette; anything else goes to the model that reads prompts. Generate, then compare against the original with a drag divider
(or against any other version: the divider's Before label picks which, from
`src/compare.js`), refine in plain language, and keep every version in the
history strip.
**Sheet**, beside Share, downloads a one-page PDF of the version on screen
(US Letter, landscape): before and after, the style, its colors by name, and
the Shop this look list with each store search as a link
(`src/designSheet.js`, drawn by `src/designSheetCanvas.js`; made in the
browser, nothing uploaded).

**Quick Edit** is a focused mode of the configure view for targeted changes
("make the walls sage"): the style, furniture and approach options step aside
and an edit panel takes their place. Inside it, **Only change part of the
photo** lets you paint an area and choose *Change this* (only the paint
changes) or *Keep this* (everything except the paint changes). The same region
tools sit in the refine area of the results view. You don't need to cover the
whole item — paint part of it.

**Tap to select** (`src/segments.js`, `lib/segment.js`): in the same tools, a
tap selects the thing under it with its exact outline instead of painting a
dab. Tapping the same spot again steps out to the next bigger thing (a pillow,
then all the pillows, then the sofa with its pillows, then nothing); a tap on
something else adds it. When the editor opens, the server outlines the photo
with SAM 3 on Replicate (`POST /api/segment`, `mattsays/sam3-image` pinned to
a version, one text prompt per kind of thing; a fraction of a cent per photo,
limited per IP by `RATE_LIMIT_SEGMENT_MAX_PER_IP`). The model runs one prompt
at a time, so the wall, floor and ceiling are asked for first (back in a second
or two) and the furniture after. A tap made before the outlines arrive waits
for them. Until a tap's selection is ready, a small marker pulses where it
landed, the hint says what's happening, and Remove, Change and Paint wait. A tap
on nothing outlined selects nothing and says to brush over it. A wall's outline has the doors, windows, art and furniture found in
front of it cut out, and its edges are snapped to the photo's own edges
(`src/refineMask.js`). Without an account (locally) or `REPLICATE_API_KEY`, a
tap paints a dab, and the hint under the photo says so.
A selected outline joins the brush strokes, so Remove, Change and Keep work
the same way.

**Paint color…** (`src/paintColor.js`), beside Remove and Change in the same
menu, paints what's selected one exact color: one of 24 named swatches, any
color from the picker, or a typed code. Picking a color previews it on the
photo at once; Paint makes the version. No model runs: in the browser, each
pixel keeps its light relative to the area's typical brightness and takes the
new color, so where the wall is lit as usual it is exactly the code chosen and
its shadows stay. It's free, so it needs no account. The version keeps the
style, colors and pieces of the one it was painted on, and its paints (with
their codes) head the colors on the design sheet.

A tapped outline is close but never exact, so when Paint opens on one (signed
in), the walls are fitted exactly (`src/paintOutline.js`, `POST
/api/paint-outline`, `lib/paintOutline.js`). The photo with the selection
marked, stretched to the image model's shape so it keeps the framing, goes to
OpenAI's image model, which repaints the whole wall in a bright key color (green, or
blue if the photo is full of green) with its light kept: up to the ceiling
line, into the corners, around the lamp. The wall is found in that repaint by
the key color, and only the wall and a few pixels around it are taken from it
(everything else stays the photo), so its edges are the model's own, nothing
has to line up across two pictures, and a wall that fills most of the photo
works too. It's then keyed out like a
green screen: each edge pixel is unmixed into how much of it is wall and what
the rest is, so every color, painted in the browser in the key paint's light,
goes in at the model's edge with no dark or green fringe, and key color the
model let glow onto things beside the wall is taken back out. A thin
frame between the wall and a picture keeps its own color, and paint the model
lit with a lamp still counts as wall. It takes about half a
minute (the preview uses the tap's outline meanwhile, and Paint waits for it),
spends one of the day's free designs, and is asked for once per selection; the
prompt is the server's, so the endpoint isn't a general image edit.
`PAINT_OUTLINE_QUALITY` (`low` | `medium` | `high` | `xhigh` | `max`, default
`high`) trades speed and cost for detail; on the sample rooms `high` found the
walls better than `max` at under a third of the price. A brushed or erased selection is painted as marked,
and if the fitting fails, Paint says so and its button becomes "Paint as
selected", which paints the selection as it is.

**Light** (`src/lighting.js`): the version on screen, or the photo in Quick
edit, in another light, from five presets (Morning sun, Bright daylight,
Golden hour, Evening with the lamps on, Night). Each is one tap to a version:
a whole-image edit told that only the light changes and, for the lamp-lit
ones, to light the fixtures already there rather than add new ones. It's kept
to the room and checked like any typed change.

**Rearrange** (`src/rearrange.js`, `src/arrangeMask.js`, `lib/rearrange.js`):
drag the furniture on the version on screen, and rotate it.
Pieces shrink as they go further back and pass behind what's nearer. The rest
of the room stays the photo's own pixels:

1. The outlines from tap to select, plus a third set (`arrange`), say what the
   pieces are. Pillows go with their sofa and a vase with its table. Tall
   cabinets count as built in.
2. When a piece is moved, `POST /api/rearrange/clear` has the premium image
   model clear its old place in the background. That takes no token, so it's
   only for accounts that could pay for the Apply, at most
   `REARRANGE_CLEARS_PER_DAY` (default 30) each.
3. One photo shows one side of a piece, so the first Rotate makes a 3D copy of
   it (`POST /api/rearrange/model`, about a minute): the image model fills in
   what the photo hides, then TRELLIS on Replicate builds it
   (`lib/pieceModel.js`). `src/pieceModel.js` finds how the piece faces in the
   photo and draws the copy there, turned by a ring at its foot. No token
   either; at most `REARRANGE_MODELS_PER_DAY` (default 20) per account. Copies
   are kept until the page closes, for the versions made from them too.
4. Apply (`POST /api/rearrange/apply`, up to 3 pieces, one premium token) has
   the model draw them in the cleared room, twice. Only the drawn pieces are
   blended in, their colors matched to the photo's, and both takes become
   versions. If both fail the token comes back.

One arrangement costs about $0.22 in model calls: about $0.07 for each clear
and each take. A 3D copy adds about $0.11. `REARRANGE` is `preview` by default: the button shows only in a
browser that has opened `?rearrange=1` (`?rearrange=0` undoes it). That hides
it; it isn't access control. `on` shows it to everyone, `off` turns it and its
endpoints off.

How a "change this" region edit works (`src/maskEditor.js`):

- **The model is shown the target.** Every tier gets one image: the photo with
  the painted area marked in magenta (a translucent tint plus an outline), and a
  prompt that explains the marker and says to remove it. Without this, "remove
  this" names nothing the model can see. (A separate guide image or OpenAI's
  mask field didn't work: models didn't link the guide to the photo, and
  gpt-image never sees a mask as an image.) If the result still shows the
  marker, the user is told so.
- **The model gets the full photo**, so whole objects are in view.
- **The result keeps the object the model changed, not the brush strokes.** The
  edit is compared with the original. Kept: every change touching the stroke
  (the whole couch, even if you painted one end), the softer change around it
  (the glow a removed lamp cast on the wall), and changes elsewhere of the same
  kind (a headboard on the far side of the duvet). Everything else is restored
  exactly. If the marked area barely changed, the app says so instead of
  presenting an unchanged room as a result.

Works on every tier.

**Floor Plan** (`/plan`) — an SVG editor with real drafting mechanics: walls
with magnetic/angle/alignment snapping, wall splitting, doors, windows and
freeform openings, room fills, a dimension layer, ~30 top-down furniture
pieces, PNG/SVG export, and multiple saved layouts. A reference photo can be
traced, with AI-detected snap points. A three.js preview renders the room in 3D.

**Woodworking** (`/build`) — a 3D board editor with a cut list, cut
optimization, CSV/PNG export, and saved projects.

**AI tools** — feng shui analysis (a scored report on a photo or a version,
kept with the room, each suggestion applied on its own; also works on a plan), Quick Edit for targeted changes, image-to-SVG vectorization, and
AI floor-plan import.

**Library** (`/library`) — saved designs, plans and builds.

## How a redesign runs

1. Upload a photo (or reuse a saved design).
2. Adjust style/items if you want — every option has a default, so Generate is
   live the moment the photo lands.
3. Generate. Which model runs depends on what you asked for:

| Path | Model | Cost to the user |
| --- | --- | --- |
| Free, nothing for the enum to lose | `proplabs/virtual-staging` | Free, up to the daily cap |
| Free, carries items / a style the enum can't express / refinement text / feng shui suggestions | `google/nano-banana` | Free, up to the daily cap |
| Premium toggle | OpenAI `gpt-image-2.6-sunburst` (`OPENAI_IMAGE_MODEL`, `lib/openaiImage.js`), in the photo's own shape (`src/editSize.js`) | One generation against the monthly cap |

   The free models are rate-limited per IP and per account and capped per
   account per UTC day (`FREE_DAILY_GENERATION_LIMIT`, default 30; subscribers
   `FREE_DAILY_GENERATION_LIMIT_SUBSCRIBER`, default 100 — run
   `sql/free_generation_daily_cap.sql`), but don't touch the quota. `freeRouteAwayFromProplabs()` in `src/prompts.js` decides the route —
   proplabs takes only a `room` and `furniture_style` enum, so anything it
   would silently drop goes to the prompt-capable model instead.
4. Compare, refine, regenerate. Every signed-in account's results are saved to
   Supabase Storage and appear in the library (`/library/designs`).

## Accounts, credits and limits

- Supabase email auth; email confirmation is enforced server-side on every paid
  endpoint, not just in the dashboard.
- A first-time visitor can generate once before creating an account
  (off by default — see **Pre-signup generations**).
- One-time token packs ($4.99/10, $9.99/20, $19.99/50) via Stripe, plus a
  subscription capped at `SUBSCRIPTION_MONTHLY_LIMIT` (default 50) generations
  per calendar month. Token packs act as overflow once the cap is spent.
- Every signed-in account keeps its designs in the library: free accounts the
  latest `MAX_SAVED_DESIGNS_FREE` (default 10), subscribers up to
  `MAX_SAVED_DESIGNS_SUBSCRIBER` (default 200). When the library is full the
  oldest design makes way for the new one. An account holding more than its
  limit (a subscriber whose plan ended) loses nothing: new designs just aren't
  saved until it is back under the limit (`lib/designRetention.js`).
- The library (`/library/{rooms,designs,plans,builds}`, `src/library.js`) shows
  rooms, designs, floor plans and woodworking builds in one sheet, with search
  once a tab holds more than 12 items. The editors keep their own quick
  switchers.
- **Rooms** keep a redesign on the account. Signed in, a new photo becomes a
  room once its first version is saved; each version after that is added to
  it, and opening the room from the library brings back the photo and every
  version on any device. The room is named for what's in it ("Living room",
  from the Shop this look pieces) or the day it was started, and the heading
  on the result renames it. A visitor's first design becomes their first room
  when they sign up. A room stores only its original photo
  (`<user>/rooms/<id>/` in the designs bucket); its versions are the saved
  designs, so a design the library lets go of drops out of the room
  (`lib/rooms.js`, `src/rooms.js`). Each account can have
  `MAX_ROOMS_PER_USER` rooms (default 100). Run `sql/rooms.sql` once to turn
  rooms on; until then the Rooms tab is hidden and versions are saved one by
  one as before.
- Feng shui report (`src/fengShuiReport.js`): Feng Shui Analysis on a photo or
  a version asks Claude (`POST /api/feng-shui`, `claude-sonnet-5-5` at low
  effort, `FENG_SHUI_MODEL` for another Claude model) for a score out of 10,
  five measures (flow, command position, light, clear space, the elements),
  the five elements, and up to six suggestions. Each suggestion says how it can
  be shown: one thing replaced, recolored or removed (with its box, painted
  into "Edit one thing" by Apply), something added or moved or the whole room
  (a whole-image edit that keeps the room), or advice (no Apply). The report is kept on the version, with the session and the room;
  the results button shows its score, and a room's card in the library shows
  its newest one. Without `ANTHROPIC_API_KEY`, gpt-4o's older analysis
  answers instead, every suggestion shown on the whole picture. Counted
  against the generation rate limits (per IP and per account).
- Keep the room (`src/roomStructure.js`): Nano Banana and the OpenAI model are told
  on every whole-image run to keep the camera, walls, windows, doors, ceiling
  and built-ins, and each version they make is compared with the image it
  started from (`POST /api/structure-check`, `claude-haiku-5-5` at low effort,
  limited per IP by `RATE_LIMIT_STRUCTURE_CHECK_MAX_PER_IP`). When the room
  changed, "Room changed" on the photo says what, with Try again (a take of
  the version naming what to bring back) and Keep it. Needs
  `ANTHROPIC_API_KEY`; without it there is simply no flag.
- "Shop this look" (`src/shop.js`) lists store searches for the pieces in the
  version on screen. Once a version is made, the server asks a vision model
  what's in it and where (`POST /api/shop/pieces`, `src/shopPieces.js`). Claude
  (`claude-haiku-5-5` at low effort by default, `SHOP_PIECES_MODEL` for another
  Claude model, such as `claude-opus-5-5`) is told the photo's size (`lib/imageSize.js`) and answers with
  each piece's box in its pixels, as structured output; the marker sits at the
  box's center, nudged aside where two would overlap. Limited per IP by
  `RATE_LIMIT_SHOP_PIECES_MAX_PER_IP`. Each piece gets a numbered row and a
  matching marker on the picture's "after" side. A marker opens the piece's
  menu: Shop points to its row; Swap… (one-tap ideas, or your own words),
  Remove and Change the rest… paint the piece's box into "Edit one thing"
  and run the same region edit, with the piece already named. The answer is
  saved with the version, so each version is asked about once. Until it comes, or without an Anthropic key, the list is the items
  picked, or a few pieces that carry the style. Either way the links are
  store searches for similar pieces, and the list says so. Retailers default to Amazon,
  Wayfair and Target (`SHOP_RETAILERS`). Affiliate IDs are optional settings:
  `SHOP_AMAZON_TAG`, or `SHOP_<RETAILER>_LINK_TEMPLATE` for a network deep
  link with `{url}`; a disclosure appears once any is set. Clicks are tracked
  as `shop_click`. On desktop it sits in the results panel; on phones and
  tablets it opens as a sheet from the Shop button.
- Every paywall opens one upgrade sheet (`src/upgrade.js`) that names what was
  blocked, what it costs and what happens after paying; `/upgrade` opens it as
  a pricing page. Checkout returns to the page the person was on (the server
  only accepts known app paths as `return_to`), and after payment their
  half-typed change is put back with one tap to run it. Nothing runs on its own.
  The plan price on the sheet comes from `SUBSCRIPTION_PRICE_CENTS` (default
  1999), which is display only and must match the Stripe price.
- Credit and quota spending is atomic — see `sql/atomic_credits.sql`.

## Running it locally

```bash
npm install
npm run dev
```

That runs Vite on **5173** and the API server on **3001**, with `/api`,
`/replicate` and `/openai` proxied to the latter. Open http://localhost:5173.

Node **18+** is required (`vite` fails on 16 with a `crypto.getRandomValues`
error). Copy `.env.example` to `.env` first — without `SUPABASE_URL` and
`SUPABASE_ANON_KEY` the client disables sign-in, and `/api/config` is what
feeds those to the browser.

`./run.sh` serves static files only and has no `/api` — it cannot sign you in
or generate anything. Use `npm run dev`.

To check a production build the way it actually deploys:

```bash
npm run build && NODE_ENV=production npm start
```

That serves `dist/` and the API together on 3001, which is also the only way to
exercise the service worker (it is disabled in dev on purpose).

## Stripe token packs (production)

One-time token purchases require Stripe Price IDs for each pack. The server reads:

- `STRIPE_PRICE_ID_PACK_10` — 10 tokens ($4.99)
- `STRIPE_PRICE_ID_PACK_20` — 20 tokens ($9.99)
- `STRIPE_PRICE_ID_PACK_50` — 50 tokens ($19.99)

If a price ID is missing, that pack is hidden in the UI and checkout returns an error.

To create the prices in Stripe and print the env vars:

```bash
STRIPE_SECRET_KEY=sk_live_... npm run setup:stripe-prices
```

Add the printed values in your Render dashboard (**Environment → Environment Variables**), then redeploy. See `.env.example` for the full list of secrets.

## Supabase auth (required for sign-in)

The client loads Supabase credentials from `/api/config`. Set these in `.env` locally and in Render for production:

- `SUPABASE_URL` — your project URL (Supabase dashboard → Settings → API)
- `SUPABASE_ANON_KEY` — the **anon/public** key (safe for the browser)
- `SUPABASE_SERVICE_ROLE_KEY` — service role key (server only; never expose to the client)

If either `SUPABASE_URL` or `SUPABASE_ANON_KEY` is missing, sign-in is disabled and the login form shows a configuration error.

### Google and Apple sign-in (optional)

The sign-in sheet can offer "Continue with Google" and "Continue with Apple".
Both are off until `AUTH_OAUTH_PROVIDERS` names them, because a button for a
provider Supabase doesn't know about sends every visitor who taps it to an
error page. Start with Google; Apple needs a paid Apple Developer account.

You need two addresses below:

- **Callback URL:** `https://<project-ref>.supabase.co/auth/v1/callback`
  (Supabase shows it on each provider's settings page).
- **Site URL:** the app's public address, such as `https://<your-domain>`.

**1. Supabase redirect allow-list (once, for both providers).** In
Authentication → URL Configuration, set the Site URL and add
`https://<site>/**` under Redirect URLs, plus `http://localhost:5173/**` for
local work. The `/**` matters: the app asks to come back to the page the
visitor left (`/design`, `/result`, …), and an address that isn't on the
list sends them to the Site URL instead.

**2. Google.** In Google Cloud Console → Google Auth Platform (APIs &
Services → OAuth consent screen on older consoles):

1. Set up the consent screen: app name, support email, and
   `<project-ref>.supabase.co` plus your own domain under authorized domains.
   The default scopes (email, profile, openid) need no review by Google.
2. **Publish the app.** While it is in "Testing", only listed test users can
   sign in; everyone else gets an error.
3. Clients → Create client → Web application. Authorized JavaScript origins:
   the Site URL (and `http://localhost:5173`). Authorized redirect URIs: the
   Callback URL.
4. Paste the client ID and secret into Supabase → Authentication → Sign In /
   Providers → Google, and enable it.

**3. Apple.** In the Apple Developer portal → Certificates, Identifiers &
Profiles:

1. Identifiers: an App ID with "Sign in with Apple" ticked, then a Services
   ID (its identifier, such as `com.<your-domain>.signin`, is the client ID for the
   web). Configure its Sign in with Apple: domain `<project-ref>.supabase.co`,
   Return URL the Callback URL.
2. Keys: create a key with Sign in with Apple and download the `.p8` file
   (it can be downloaded only once). Note the Key ID and your Team ID.
3. In Supabase → Authentication → Sign In / Providers → Apple, enter the
   Services ID and the secret made from the `.p8`, Key ID and Team ID (the
   Supabase Apple guide has a generator).
4. **That secret expires after six months at most.** Put a reminder in the
   calendar to make a new one, or Apple sign-in stops working on that day.
5. Visitors who choose "Hide my email" get a private relay address. Supabase's
   own emails reach it only if your sending domain is registered under
   Sign in with Apple for Email Communication.

**4. Turn the buttons on.** Set `AUTH_OAUTH_PROVIDERS=google` (or
`google,apple`) in Render and redeploy, and in `.env` for local work.

Someone who already has an email account and signs in with Google on the
same, confirmed address lands in that same account: Supabase links the two.

What the app does on the way back: the visitor returns to the step they left
with their photo and results (kept in the browser across the trip). A
cancelled Google or Apple screen, or an expired emailed link, reopens the
sign-in sheet with a plain message. Analytics get `oauth_started`, then
`sign_up` for a new account or `login` for an existing one, or `oauth_failed`
with the error code.

## Sharing a design

The Share button on a result opens a dialog with two ways out:

- **Share image** builds one before/after picture in the browser and hands it
  to the device's share sheet (or downloads it). Nothing is uploaded.
- **Create a link** publishes that picture at `/s/<id>`: a small standalone
  page with link-preview tags, so it unfurls when pasted into a chat. Needs a
  signed-in, confirmed account, and can be taken down from the same dialog.

Only the composed picture is stored for a link — never the raw room photo.
Images live in the private designs bucket and are streamed by the server, so a
link that has been taken down stops resolving within five minutes everywhere.

Run `sql/shared_designs.sql` once to turn links on; until then only "Share
image" is offered. `APP_URL` must be the public site address, because links and
preview images are built from it. Each account can have `MAX_SHARED_LINKS_FREE`
(default 10) live links, or `MAX_SHARED_LINKS_SUBSCRIBER` (default 50).

Every share page has a **Report this image** link. A report is counted on the
share's row (`report_count`, `last_reported_at`), logged as `[share-report]`,
and emailed to `FEEDBACK_TO_EMAIL` when the feedback mail settings are
configured, with the SQL to take the image down. Nothing is hidden
automatically, so a handful of reports can't remove someone's design.

### Floor plan links

**Export → Share a link** in the floor plan editor makes a view-only link to a
saved plan, `/p/<id>`: the plan, its 3D view and the walk-through, with no
account needed. It shows the latest saved version. Traced photos and imported
drawings are never sent (`lib/planShares.js` lists exactly what is). A link ends
when it's turned off (in the same window, or in My layouts) or its plan is deleted.

Making one needs a subscription, as saving a plan does. Run
`sql/shared_plans.sql` once to turn this on. `MAX_SHARED_LINKS_SUBSCRIBER` caps
these links too, counted apart from shared designs.

## Tests

```bash
npm test                              # unit tests (Node 20+), no network
PW_CHANNEL=chrome npm run test:e2e    # browser smoke test, in installed Chrome
```

The smoke test mocks every API and provider call, so it costs nothing to run.
It also checks accessibility: contrast and control names on the main
screens (`test/e2e/a11yAudit.mjs`), a visible focus ring on every control
reached with Tab, that pinch-zoom is allowed, and that on a touch screen every
control is at least 44px, in portrait and landscape (`test/e2e/targets.mjs`).
Without `PW_CHANNEL` it uses Playwright's own Chromium
(`npx playwright install chromium` once).

Render runs the unit tests as part of every deploy
(`npm install && npm test && npm run build`), so a failing test stops the
deploy and the previous version keeps serving. The smoke test needs a browser
and is not part of the deploy: run it locally before pushing. `dist/` is not
committed: Render builds it on deploy.

## Seeing what generations cost

Run `sql/generation_events.sql` once. Every generation is then recorded with
its model, outcome and duration, and this shows runs, failures and failure rate
per model per day:

```sql
select * from generation_daily_stats where day >= current_date - 7;
```

Set `MODEL_COST_USD` (a JSON map of model → dollars per run, from your provider
invoices) to fill in the cost column. Without the SQL the app behaves the same
and the events only appear in the server log as `[gen] {...}` lines.

## Server API for the native apps

These routes are for the iOS and Android apps in `../decorai-mobile`. The web
app uses none of them. Every route needs a signed-in account.

| Route | What it does |
| --- | --- |
| `PUT /api/photos/<sha256>` | Send a photo once, as its bytes (`Content-Type: image/jpeg`, 8 MB at most). `HEAD` says whether it's already there. Kept about a week after it was last sent. |
| `POST /api/jobs` | Start a picture: `{ clientKey, kind, premium, photo, … }`. Answers 202 at once. `kind` is `redesign`, `edit`, `lighting`, `feng-shui`, `region`, `erase`, `upscale` or `room-render`; `lib/jobSpec.js` lists each one's fields. |
| `GET /api/jobs/<id>?wait=25` | The job, as soon as it's done or after 25 seconds. `GET /api/jobs` lists the latest. |
| `PUT /api/devices`, `DELETE /api/devices/<token>` | Which phones get "Your design is ready". |
| `POST /api/purchases` | Something bought in an app: `{ store, product, receipt }`. 204 once it's recorded. |
| `DELETE /api/account` | Delete the account: `{ "confirm": "DELETE" }`. |

- **Photos by reference.** Wherever a route takes a photo, `photo:<sha256>` or
  `job:<id>` (what a job made) works in place of a data URL: jobs, `/api/segment`,
  `/api/shop/pieces`, `/api/structure-check`, `/api/feng-shui`, `/api/rooms` and
  `/api/designs`. A 409 with `PHOTO_MISSING` means send the photo again. The
  routes that read a photo still have their own size limits (3 MB and up), so
  send those a copy about 1024 pixels wide.
- **Jobs outlive the app and the server.** The same `clientKey` is always the
  same job, so a repeated request never charges twice. If a deploy interrupts
  one, another server takes over within about two minutes: Replicate runs are
  followed to their end, premium ones fail and the token is returned. Results
  are kept 7 days; save a design or a room to keep it.
- **Prompts** live in `src/prompts.js`, used by both the web app and the server.
- **Push** goes straight to Apple and Google: `APNS_*` and `FCM_SERVICE_ACCOUNT`
  in `.env.example`. Without them jobs work and nothing is sent.
- **Subscriptions** are one row per store in `subscription_entitlements`;
  `user_subscriptions` holds the best of them.

### Selling in the apps

`lib/storePurchases.js` records what's bought through the App Store and Google
Play. Until a store is set up here, its app shows nothing for sale. The product
ids are in `../decorai-mobile/README.md`.

1. Run `sql/subscription_entitlements.sql`, then `sql/store_purchases.sql`.
2. **Apple.** Set `APPLE_IAP_BUNDLE_ID=app.decorait`. In App Store Connect → the
   app → App Information → App Store Server Notifications, set both the
   production and the sandbox URL to `https://www.decorait.app/webhook/apple`,
   version 2.
3. **Google.** In Google Cloud, turn on the Google Play Android Developer API
   and make a service account; in the Play Console → Users and permissions,
   invite it and let it view financial data and manage orders and
   subscriptions. Its JSON key goes in `GOOGLE_PLAY_SERVICE_ACCOUNT`, with
   `GOOGLE_PLAY_PACKAGE_NAME=app.decorait`.
4. **Google's notifications.** Make a Pub/Sub topic that
   `google-play-developer-notifications@system.gserviceaccount.com` may publish
   to, and give it to the Play Console → Monetization setup. Add a push
   subscription to `https://www.decorait.app/webhook/google` with
   authentication on. Its service account goes in `GOOGLE_PLAY_PUSH_EMAIL` and
   its audience in `GOOGLE_PLAY_PUSH_AUDIENCE`.

Google stays off until all four of its settings are there: without the
notifications, a renewal would never arrive and people would lose a plan they
pay for.

**Test purchases** cost nothing, so they're refused unless
`STORE_TEST_PURCHASES=on`. Turn it on for TestFlight, for Google's license
testers, and **while Apple reviews the app**: the reviewers buy with test
purchases on the live server, and reject an app where that fails. Testers get
real tokens meanwhile; `is_test` in `store_purchases` marks them.

A refund takes back the tokens that haven't been spent, and never leaves a
balance below zero. A deleted account's purchases stay in `store_purchases`
without the person, so a receipt can't be used again.

### Deleting an account

`lib/account.js` cancels the Stripe subscription first, then removes the files,
the rows and the sign-in. If a step fails it stops, and trying again finishes
the job. It doesn't touch `payments`, which this repo has no table definition for: check its
foreign key to `auth.users` in Supabase. `on delete set null` keeps the record
of the money without the person; `restrict` makes the last step fail.

## Security & abuse prevention

Before opening the app to the public, complete this checklist:

1. **Run the SQL migrations** in the Supabase SQL editor:
   - `sql/credit_tokens_for_session.sql` (idempotent token crediting)
   - `sql/atomic_credits.sql` — **required**: makes credit/quota spending atomic so
     concurrent requests can't over-spend a user's credits or monthly cap.
   - `sql/anonymous_generations.sql` — only if you enable pre-signup generations
     (see below). Without it the feature refuses every request and logs why.
   - `sql/rooms.sql` — keeps each redesign as a room on the account. Without it
     the Rooms tab is hidden and the server logs `[rooms] … rooms are off`.
   - `sql/rate_limits.sql` — counts the rate limits on paid AI calls and email
     in Supabase, so they hold across servers and deploys. Without it each
     server counts in its own memory and logs `[rate-limit] … counting on this
     server only`; once it is run, servers switch over within a minute.
   - `sql/generation_jobs.sql` — jobs and push devices for the native apps.
     Until it is run `/api/jobs` answers 503; the web app doesn't use it.
   - `sql/subscription_entitlements.sql` — one row per subscription, whichever
     store sold it. Copies today's Stripe subscribers in. Until it is run Stripe
     writes `user_subscriptions` directly.
   - `sql/store_purchases.sql` — what's bought in the native apps; run it after
     the one above. Until it is run they have nothing for sale.
2. **Enable "Confirm email"** in Supabase (Authentication → Providers → Email). The
   server also enforces this on every paid endpoint (`requireConfirmed`), so disposable
   accounts can't farm the AI providers — but the dashboard toggle should be on too.
3. **Set `ALLOWED_ORIGIN`** to your real domain(s) in production, comma-separated.
   It is only needed for other sites calling the API, since the app is same-origin;
   unset, the server allows `APP_URL`'s origin, or no cross-origin callers at all.
   It never falls back to `*`.
4. **Security headers** are set on every response (`lib/security.js`): nosniff,
   no framing, a strict referrer policy, HSTS, and a permissions policy that
   allows only the camera. The content security policy starts in
   `CSP_MODE=report`: a small baseline is enforced and the full policy is
   report-only, with each distinct violation logged once an hour as
   `[csp-report]`. Once the logs are quiet under real traffic, set
   `CSP_MODE=enforce`. If something breaks, `CSP_MODE=off` removes it.
   One report is expected and harmless: `{"directive":"script-src","blocked":"eval"}`
   comes from feather-icons probing for the global object; it catches the
   refusal and falls back, and the app works the same with the policy enforced.
5. **Keep the Replicate model allowlist current.** The proxy only runs the models in
   `REPLICATE_ALLOWED_MODELS` (default list in `server.js`). If you add a model, add its
   version string there or via the env var — otherwise a user could invoke
   arbitrary, expensive Replicate models on your account. If you set the env var,
   it replaces the default list, so it must include the pinned upscaler,
   `UPSCALE_MODEL` in `lib/upscale.js` (`nightmareai/real-esrgan:<version>`),
   or the result's Upscale button fails. Upscales are capped at 2× and don't
   use a free design.
6. **Tune the rate limits** (`RATE_LIMIT_*` in `render.yaml`) to your expected traffic.
   The limits on paid AI calls, share links, reports, feedback and design saves
   are shared by every server once `sql/rate_limits.sql` is run (keys are
   HMACed, so no IP addresses are stored). The general limit
   (`RATE_LIMIT_GENERAL_MAX`, every request including page files and polling)
   and the error-report limits stay per server, so with N servers a visitor
   gets N times those; they guard nothing that costs money. If the database
   is slow (over 500ms) or down, limits fall back to per-server counting for
   a minute rather than holding requests. `RATE_LIMIT_STORE=local` keeps every
   limit per server.
   The general limit and the ones named `…_MAX_PER_IP` count per account when
   the request is signed in; its IP address then gets `RATE_LIMIT_SHARED_IP_FACTOR` (5) times
   as much, because phones on one mobile carrier can share an address.

### Pre-signup generations

Signed out, a visitor can't generate: pressing Generate asks them to create an
account. Optionally, a first-time visitor can generate a design before creating an
account, so the product proves itself before it asks for anything. This
deliberately opens a paid AI endpoint to unauthenticated traffic, so it is **off
unless you configure it** (`ANON_FREE_GENERATIONS` above 0 *and* the secret):

| Variable | Default | Meaning |
| --- | --- | --- |
| `ANON_DEVICE_SECRET` | *(empty)* | HMAC key for the device cookie. **Required** — without it the feature stays off regardless of the settings below, because an unsigned device id is trivially forged. Generate with `openssl rand -hex 32`. |
| `ANON_FREE_GENERATIONS` | `0` | Generations granted per device before signup. `0` (the default) means signed-out visitors can't generate. |
| `ANON_MAX_PER_IP_PER_DAY` | `5` | Backstop against "clear the cookie, get another run". Don't set this so low that an office behind one NAT locks everyone out. |

What bounds the exposure:

- **Signed `HttpOnly` cookie** identifies the device; the grant row's PRIMARY KEY
  makes the claim atomic, so concurrent requests can't both win.
- **Per-IP daily cap** backstops the cookie, which a visitor can always clear.
- **Model allowlist within the allowlist** — anonymous callers may only run the two
  cheap staging models, never the premium edit path, the vectorizer, the feng-shui
  LLM, or anything else billed per call.
- **Prediction ownership** — an anonymous caller may poll only the prediction ids
  their own device started, so one visitor can't read another's generation.
- **Fails closed** — if the quota table is missing or the counter errors, requests
  are refused rather than handed out ungoverned.
- Anonymous results are **not persisted** (no account to own them), which is also
  the conversion hook: sign up to save this design.

Watch the cost: this shifts first-run volume onto the AI providers with no account
behind it. Start with a low `ANON_MAX_PER_IP_PER_DAY` and raise it once you can see
spend per visitor.

What's enforced in code: auth + email-verification + per-IP/per-account rate limits on
all paid AI endpoints; a Replicate model allowlist; SSRF guards on the poll proxy
(locked to `api.replicate.com`) and on server-side image fetches (host allowlist);
atomic credit/quota accounting; Stripe webhook signature verification; and idempotent,
ownership-checked purchase fulfillment.

## Installable app (PWA)

The app installs to a phone home screen and runs without browser chrome. Source
lives in `public/` and is copied verbatim to `dist/` by Vite:

| File | Purpose |
| --- | --- |
| `manifest.webmanifest` | Name, colors, icons, and three shortcuts (`/`, `/plan`, `/library/designs`) |
| `icon.svg` | Scalable brand mark — the source the PNGs are rendered from |
| `icon-192.png`, `icon-512.png` | Standard icons |
| `icon-maskable-512.png` | Android adaptive icon; mark sits inside the centre-80% safe zone |
| `apple-touch-icon.png` | 180×180 — iOS ignores the manifest for this |
| `sw.js` | App-shell service worker |

**The service worker is deliberately conservative**, because it is the one thing
that can keep serving stale code after a deploy:

- `/api`, `/replicate`, `/openai`, `/webhook` and `/health` are **never**
  intercepted. Caching a generation, a credit balance or an auth response would
  be wrong at best and cross-account leakage at worst.
- Navigations are **network-first**, so a deploy lands on the next load. The
  cached shell is only an offline fallback.
- Static assets are stale-while-revalidate, which is safe because Vite
  fingerprints bundle filenames.
- Only same-origin `GET`s with a `200`/`basic` response are stored.

It registers **in production builds only** — in dev it actively unregisters
itself, so a worker left behind by a local production build can't shadow the
Vite dev server.

To invalidate everything on a deploy, bump `CACHE_VERSION` in `public/sw.js`.
Kill switch, from the page or devtools console:

```js
navigator.serviceWorker.controller?.postMessage({ type: 'UNREGISTER' })
```

Regenerating the icons: edit `public/icon.svg`, then re-render the PNGs from it
(any SVG rasterizer, or a canvas `drawImage` + `toDataURL('image/png')` at 192,
512 and 180). The maskable variant drops the corner radius and scales the mark
to ~0.77 so the adaptive mask can't clip it.

## Architecture

Vanilla JavaScript and Vite — no framework, no CSS tooling, no component
library. "Components" are CSS class conventions.

| Path | What it is |
| --- | --- |
| `index.html` | Every screen's markup, `.hidden`-toggled |
| `src/main.js` | Redesign flow, auth, generation, designs, modals |
| `src/floorPlanEditor.js` | The SVG floor plan editor |
| `src/woodworking/` | The 3D woodworking editor (isolated module) |
| `src/router.js` | History API routing — see the route table there |
| `src/compare.js`, `src/waitState.js`, `src/sheets.js` | Compare divider, generation wait state, mobile sheets |
| `src/prompts.js` | Every prompt, shared by the web app and `lib/jobSpec.js` |
| `src/tokens.css` | The design token layer — load it before `styles.css` |
| `src/shell.css` | The frame every screen shares: page color, top bar, segmented buttons. Loads after `styles.css` |
| `src/home.css`, `src/homeExample.js` | The home screen: the before/after example, sample rooms, and the last room for returning visitors |
| `src/options.css` | The photo options screen: the photo, the style grid, and the rows that open a panel |
| `src/styles.css` | Everything else |
| `server.js` | Express: auth, Stripe, quotas, and the AI proxies |
| `sql/` | Supabase migrations — run these, they are not optional |

**Design system.** The look is *Evergreen*: a cool, pale green-gray page, white
grouped lists, one deep green for actions, and the system font throughout, so it
feels like an app rather than a web page. Tokens live in `src/tokens.css`. (The
notes in [.design/decorait-overhaul/](.design/decorait-overhaul/) describe the
earlier indigo-and-serif look; its reasoning on states and spacing still holds.)
Three things to know before editing CSS:

- There is a **backwards-compatibility alias layer** near the bottom of
  `tokens.css` (`--primary-color`, `--text-color`, `--card-bg`, …). The editors
  and hundreds of rules in `styles.css` consume it. Don't drop it.
- **Dark mode is defined but deliberately not shipped** — the
  `prefers-color-scheme` block is commented out, with the reason stated inline.
- The **editor canvases are neutral, not tinted**, on purpose: a drawing is read
  for accuracy. Canvas colors are `--canvas-*` tokens, resolved from JS via
  `buildCanvasPalette()` because SVG presentation attributes can't take
  `var()`. The furniture catalogue's material colors are content, not theme,
  and stay literal.

**Known rough edges.** `floorPlanEditor.js` (~9.5k lines), `main.js` (~6k) and
`styles.css` (~8.7k) are monoliths; there are no automated tests; the client
bundle ships as a single ~1.2 MB chunk.

## Where this is going

Near-term work and the competitive reasoning behind it are in
[.design/competitive/COMPETITIVE_PLAN.md](.design/competitive/COMPETITIVE_PLAN.md).
The short version: the biggest gap against the rest of the market is that the
output is a picture and the user's actual job is a purchase — shoppable results
are the next significant piece of work. Remaining design-overhaul tasks are
tracked in [.design/decorait-overhaul/TASKS.md](.design/decorait-overhaul/TASKS.md).

## Credits

Created with AI as part of the Made With AI showcase.

## License

MIT.
