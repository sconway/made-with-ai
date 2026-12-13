# DecorAIt: Competitive Gap Analysis & Enhancement Plan

Date: 2026-10-18 · Scope: `decorai/` app + server. Marketing site is a constraint, not a deliverable.

Companion to [DESIGN_BRIEF.md](../decorait-overhaul/DESIGN_BRIEF.md), which covers the
*craft* problem. This document covers the *product* problem: the brief's overhaul
makes the existing app look like it was made by someone with taste; it does not make
the app competitive with what else is on the market.

---

## 1. What exists today (verified in code)

Three products sharing a header, plus a set of AI side-tools.

**Photo redesign wizard** — `index.html` + `src/main.js` (6,100 lines)
- Upload / camera / reuse-a-saved-design
- 10 style presets (`interiorDesignStyles`, main.js:299) — Minimalist, Scandinavian,
  Industrial, Bohemian, Mid-Century, Traditional, Coastal, Farmhouse, Art Deco, Japandi
- Room type **detected, not asked** (hidden radio state carriers in index.html:184)
- Approach for furnished rooms: rearrange / add / start over
- Optional item picker
- Two generation tiers:
  - **Free:** `proplabs/virtual-staging` (main.js:3885)
  - **Premium:** `google/nano-banana` (main.js:5883), counts against quota
- Drag-divider compare (`src/compare.js`), refinement textarea + 5 chips, regenerate,
  design history strip, save to Supabase Storage
- Designed wait state (`src/waitState.js`)

**Floor plan editor** — `src/floorPlanEditor.js` (9,409 lines)
- SVG walls/corners with magnetic, angle, and alignment snapping; wall splitting
- Doors, windows, freeform openings; room fills; dimension layer
- ~30 top-down 2D furniture SVGs (`public/furniture/`)
- Reference-image tracing with **AI snap-point detection**
- PNG/SVG export; multiple saved layouts
- three.js 3D room preview → AI render from a guide image (main.js `__decoraitGenerateRoomRender`)

**Woodworking 3D editor** — `src/woodworking/editor.js`, cut lists, cut optimization, projects

**AI side-tools** — feng shui analysis with 5-element scoring (`/api/feng-shui`),
image-to-SVG vectorizer, AI floor-plan import, real-esrgan upscale, depth-map helper

**Commerce** — Supabase auth (email confirm enforced), Stripe token packs
($4.99/10, $9.99/20, $19.99/50), subscription capped at 50 generations/month,
`FREE_TOKENS` default 2, atomic credit accounting, rate limits, model allowlist

This is a genuinely substantial build. The gaps below are not "it's unfinished" —
they are "it is competing in a category whose table stakes have moved."

---

## 2. Shortcomings vs. the market

Ordered by commercial impact, not by effort.

### 2.1 The output is a picture, and the job is a purchase — **critical**

Every serious competitor closes the loop from render to checkout. Wayfair Decorify
returns a shoppable room. IKEA Kreativ ties inspiration to live inventory. Havenly
returns a shoppable list from its marketplace. House AI's *Shop from Image* detects
furniture and returns in-stock products with prices and retailer links.
HomeDesigns AI's *Furniture Finder* does object recognition → catalog match.

DecorAIt generates an image and stops. There is **zero** shopping code in the app
(`grep` for shop/product/retail/affiliate in `src/main.js` returns only Stripe token
packs). This costs twice:

- **Revenue.** Affiliate commission is the line that lets competitors price a
  subscription at $12–19/mo. DecorAIt has only subscription revenue and must charge
  more for less.
- **The actual user job.** The design brief's own problem statement says the user is
  "about to spend real money — a sofa, a rug, a weekend of painting." The app shows
  them the result and abandons them at the most expensive, highest-anxiety step.

### 2.2 The free tier discarded style and item choices — **fixed 2026-10-18**

The default generation path runs `proplabs/virtual-staging`, which takes **no
free-form prompt** — its schema is a `room` enum and a `furniture_style` enum, so
anything else the user chose had nowhere to go.

Measured before the fix:

- **Items: 100% discarded.** The schema has no field for them. Every empty-room run
  requires item selections (`generatePromptsWithItems` refuses to generate without
  them), so this was the dominant case.
- **Styles: 4 of 10 mistranslated.** Minimalist → `Modern`, Japandi → `Scandinavian`,
  Bohemian and Art Deco → `Default (AI decides)`. The user got a style they
  didn't pick, with no indication.
- **Room kind: always `Living Room`.** The app never asks the room kind and the
  prompt contains no room word, so a bedroom photo was staged as a living room.

Refinement text was **already** handled — typing into the results-screen refinement
box routed to Nano Banana via `nanoEditPrompt`. The gap was first runs and
no-text regenerates.

**Fix shipped:** `freeRouteAwayFromProplabs()` (main.js) routes a free run to Nano
Banana — already unmetered on this path — whenever it carries item picks, a style the
enum can't express, or refinement text. A bare restyle with a cleanly-mapping style
stays on proplabs, which is purpose-built for staging. Applied in `generateDesigns`
and `retryImageGeneration`.

**Still open:** the surviving proplabs path still sends `room: 'Living Room'`
unconditionally. It only affects furnished-rearrange runs with no items, but it is
wrong for every non-living-room photo. Fixing it needs room-kind detection the app
does not have today.

### 2.3 No proof before signup

`ensureLoggedIn()` (main.js:682) gates the *first* generation behind account creation,
and the server enforces email confirmation on every paid endpoint. Competitors
routinely give 3 full-quality designs with no credit card and no account
(Remodel AI, and most free tiers in the 2026 roundups).

DecorAIt asks for an account, an email round-trip, and a confirmation click before
showing a single result. The design brief's first principle is "proof before
configuration" — this is the same failure one level up: proof before *registration*.

### 2.4 Room capture stops at a flat photo

Competitors capture geometry:
- LiDAR room scan on Pro iPhones/iPads → measured floor plan (ArchAI, Room Scanner,
  Planner 5D's AR scanner)
- Video-walkthrough scan on any phone (CamPlan's AI Video Scan, cloud videogrammetry)
- AR in-room placement (Houzz *View in My Room 3D*, IKEA Place)

DecorAIt has a floor plan editor where you **draw the walls by hand**. That is a
professional tool's onboarding attached to a consumer product. And the two halves
never meet: the photo wizard and the floor plan editor do not share a room, a scale,
or a project. The editor's reference-image tracing is the closest thing, and it still
requires manual work.

### 2.5 Thin style and control surface

| | DecorAIt | Typical competitor |
| --- | --- | --- |
| Styles | 34 (2026-11-21) | 30+ |
| Color palette control | 12 presets + your own colors (2026-11-21) | common |
| Budget constraint | none | common |
| Region masking ("change only the walls") | Brush an area, or tap to select its exact outline (tap to select 2026-12-06) | common |
| "Keep my sofa" / preserve-object | Keep this / Change the rest… on a painted area or a piece | common |
| Reference-image style transfer | "Match a photo" (2026-11-22) | emerging |
| Seed / variations / upscale exposed | Another take + 2× Upscale per version (2026-11-21) | common |

Region control now covers brushing, tap to select, piece markers and Keep this. The remaining editing gaps (exact paint colors, a specific product, floors and finishes, moving a piece, lighting, comparing any two versions, outdoor spaces) are planned in the "DecorAIt: Image Editing Features" doc.

### 2.6 One image out, no deliverable

No video walkthrough (several competitors advertise AI video — one roundup lists
"up to 20 AI videos" on a $24/mo tier), no 360/panorama, no multi-angle consistency,
no PDF or mood board export, no shopping list, no public share link. `navigator.share`
is absent from the codebase; "Save Design" is a file download.

### 2.7 No project structure, no collaboration

Designs live in a flat history strip and a "My Designs" modal. There is no
*home → room → version* hierarchy, no notes, no budget, no comparison across rooms.
There is no way to share a design with a partner, a contractor, or a designer, and no
comments. Houzz and Havenly's entire wedge is the handoff to a professional.

### 2.8 Furniture library can't answer "will it fit"

~30 generic top-down SVGs with no real dimensions, no brands, no SKUs. Planner 5D
ships thousands of 3D models; retailer tools use real products with real measurements.
The editor cannot tell a user whether the sofa they are about to buy fits — which is
the single most valuable question a floor plan can answer, and the one that would
justify the editor's existence inside a consumer app.

Likewise, nothing in the photo flow estimates scale, so the AI can and does place
physically impossible furniture.

### 2.9 Web-only, not even installable

No `manifest.json`, no service worker, no `apple-mobile-web-app-*` tags, no app store
presence. This is a phone-first job — the user is standing in the room — and the
competition is native with camera and LiDAR access.

### 2.10 Name collision

Market roundups list a commercial **"DecorAI"** at ~$24/mo, and `decoraihome.com`
exists. SEO and trademark exposure worth resolving before spending on acquisition.

### 2.11 Delivery risk in the codebase

`floorPlanEditor.js` 9,409 lines · `main.js` 6,100 · `styles.css` 8,653 ·
`server.js` 2,450. No tests, no types, no component model. Design-overhaul tasks F3/F4
are still open. Recent work is on `gh-pages` in a monorepo while `main` is stale, and
the README documents features as "Future Enhancements" that shipped months ago.

None of section 3 lands safely into this without a parallel engineering track.

---

## 3. Strategy

DecorAIt cannot out-catalog Planner 5D or out-retail Wayfair, and it should not try.

But it has one asset no pure photo-AI tool has: **a real floor plan editor with
snapping, openings, and dimensions**, plus feng shui analysis that is genuinely
differentiated. Today the brief correctly treats the editor as a distraction competing
for header space. Inverted, it is the moat:

> **The only AI redesign that knows your room's actual geometry — and only shows you
> furniture that actually fits.**

That single sentence turns every gap above into one coherent roadmap: capture the room
(2.4) → redesign it with real control (2.5) → match the result to real products with
real dimensions (2.1, 2.8) → check them against the plan (2.8) → deliver something the
user can act on and share (2.6, 2.7).

Pricing follows the revenue line. Once shopping is live:

| Tier | Price | Contents |
| --- | --- | --- |
| Free | $0, no card | 3 designs, standard model, watermark-free, no signup for #1 |
| Plus | $9.99/mo | Unlimited standard, 30 premium, shopping lists, projects |
| Pro | $24.99/mo | Unlimited premium, video, multi-room, exports, fit-check, share links |

Plus affiliate commission on every "shop this room" conversion.

---

## 4. Phased plan

Sizing is rough and assumes one developer. Phases 0–2 are the ones that change the
competitive position; 3–4 are the moat.

### Phase 0 — Unblock the funnel (~2–3 weeks)

Cheap, high-leverage, no new infrastructure.

1. **Anonymous first generation.** Allow one ungated run per IP/device before any
   account. Server-side: a short-lived anonymous quota keyed on a signed device
   cookie + IP, reusing the existing `genIpLimiter`. Client: replace the
   `ensureLoggedIn()` gate at main.js:682 with a gate that fires on the *second* run.
   Fixes 2.3.
2. ~~**Route the free tier through a prompt-capable model.**~~ **Done 2026-10-18.**
   `freeRouteAwayFromProplabs()` sends a free run to Nano Banana whenever proplabs
   would drop information; proplabs keeps the cases it handles faithfully. See 2.2.
   Worth watching: this shifts most free first-run volume from proplabs to
   nano-banana. Both are unmetered on `/replicate/predictions`, so the user-facing
   quota is unchanged, but the per-run cost to the owner is not — the cost dashboard
   in the engineering track should land before free volume grows.
3. ~~**PWA shell.**~~ **Done 2026-10-18.** Manifest with maskable + Apple icons and
   three route shortcuts, iOS meta tags, and an app-shell service worker that never
   touches API traffic and is network-first on navigations; production builds only.
   Covers the installability half of 2.9 — a native shell with real LiDAR access is
   still Phase 4. The icons are a token-built placeholder mark, not design work.
4. **Housekeeping.** Finish design tasks F3/F4; rewrite the README to match reality;
   resolve the `gh-pages` / `main` branch split; decide on the name (2.10).

### Phase 1 — Close the commercial loop (~4–6 weeks)

The highest-value feature in this document.

5. **Object detection on the generated image.** Grounded segmentation (e.g. a
   Grounding DINO + SAM pipeline on Replicate, added to `REPLICATE_ALLOWED_MODELS`)
   → bounding boxes + crops labelled "sofa", "rug", "floor lamp", "coffee table".
6. **Product matching service.** New `server.js` router (`/api/shop/*`):
   crop → embedding → nearest-neighbour search over an ingested affiliate catalog.
   Start with one or two feeds to prove the loop (Amazon PA-API, Impact-network
   retailers such as Wayfair/Target, or a furniture aggregator), cached in Supabase
   with `pgvector`. Store dimensions on every product row — Phase 3 depends on it.
7. **"Shop this room" panel.** Hotspots on the result image; tap a piece → matched
   products with photo, price, retailer, affiliate link, and a running room total.
   Swap a match, hide a piece, export the list.
8. **Fallback honesty.** When confidence is low, say "similar to this" rather than
   claiming an exact match. Match quality is the #1 risk in this phase; design the UI
   so a mediocre match is still useful.

*Shop what's in the picture done 2026-11-27 (items 5 and 7, without a
catalogue):* once a version is made, a vision model lists its pieces
(`POST /api/shop/pieces`, `src/shopPieces.js`: type, a 3–7 word search
description and the piece's centre). Shop this look lists them as numbered
store searches, the same numbers sit as markers on the picture's "after"
side, and the design sheet uses the same list. The answer is saved with the
version, so it's asked once. It's a centre point, not segmentation, and there's
no product matching yet (item 6): the links are store searches and the list
says "similar pieces, not the exact ones" (item 8). Events: `shop_pieces_found`,
`shop_piece_marker`, and `shop_shown` gains `from_image`. Next: item 6 against
one feed, using these descriptions as the query, if the clicks justify it.

*Change this piece done 2026-11-27 (items 10 and 11 from a tap):* the model
also returns each piece's box, and a marker opens Shop · Swap… · Remove ·
Change the rest…. The box (grown a little) is painted into the region editor
and the run goes the way "Edit one thing" does: Swap is a region change
("Replace the cream boucle sofa with …", composited so only the changed
object is kept), Remove is the eraser, and Change the rest is a keep run with
the piece named (no exact paste-back, since a box holds wall and floor too).
Event: `shop_piece_action`. A brush is still there for anything the model
didn't list or boxed badly.

Fixes 2.1. Opens the affiliate revenue line that makes the Phase-0 free tier
affordable.

### Phase 2 — Make the output better than the competition's (~6–8 weeks)

9. **Structural conditioning.** Use the existing depth-map helper
   (`getDepthMapWithReplicate`, main.js:3503) properly: depth + segmentation
   ControlNet so walls, windows, ceiling lines, and room proportions survive the
   redesign. This is what separates "my room, restyled" from "a different room."
   *Keep the room done 2026-12-05, without a depth model:* the models that
   redraw rooms (Nano Banana, gpt-image-2) edit from an instruction and take
   no depth or edge map, and a depth ControlNet fights adding furniture to an
   empty floor. Instead every whole-image run is told plainly to keep the
   camera, walls, windows, doors, ceiling and built-ins
   (`src/roomStructure.js`), and each of their versions is compared with the
   image it started from by Claude Haiku (`POST /api/structure-check`, well
   under a tenth of a cent). A version that moved the room gets "Room
   changed" on the photo, saying what changed, with Try again (a take that
   names the parts to bring back) and Keep it. The staging model keeps the
   room by design and area edits change only the area, so neither is
   checked. Events: `structure_checked`, `structure_flag_shown`,
   `structure_retry`, `structure_kept`. Tested on 13 real pairs (the ten
   style tiles from the sample room, plus the result mirrored, cropped in and
   a different room): asked for every change, Haiku flagged 7 of the 10 good
   results for small drift; rating each change major or minor and showing
   only major ones, it passed all 10 and still caught all 3. Next, if the
   flag shows often: retry once automatically before showing the version.
10. **Region masking.** Brush or tap-to-select a region → "change only this."
    Reuses the Phase-1 segmentation masks, so it is cheap once 5 exists.
11. **Preserve-object.** Invert the same masks: "keep my sofa, change everything else."
    Directly answers the most common real-world constraint.
12. **Control surface.** Expand to 30+ styles; add a color palette picker, a budget
    slider that filters Phase-1 product matches, reference-image style transfer, and
    expose variations + the existing real-esrgan upscale per result.
    *Variations and upscale done 2026-11-21:* an empty refine box offers
    **Another take**, which re-runs what made the version on screen (same
    starting image, prompt and route; `src/variations.js`), and an **Upscale**
    pill on the result makes that version 2× HD in place, so Save downloads
    the HD image (`lib/upscale.js`, pinned real-esrgan version, account only,
    spends no free design).
    *Styles and palette done 2026-11-21:* 34 styles in four groups
    (`src/styleCatalog.js`), each tile a photo of the sample room in that style
    (`npm run thumbnails:styles`), eight popular ones
    before "All styles"; a Colors section with 12 presets and up to three
    colors of your own (`src/palettes.js`), sent as named colors for the
    furniture, fabrics and decor with the walls kept. The staging model keeps
    only the 9 styles its enum names faithfully and no palette runs; the rest
    go to the prompt model.
    *Reference photo done 2026-11-22:* "Match a photo" is the last style tile.
    The photo (made 1024px, `src/referenceStyle.js`) becomes the style "Your
    photo" and goes to the model as a second image, told to take its look and
    not its room, layout or architecture: Nano Banana's `image_input` on the
    free tier, `image[]` on the premium edit (`lib/editImages.js`). Another
    take sends the same photo again; a typed change doesn't need it. Only the
    budget slider remains, and it needs Phase 1 matching.

Fixes 2.5 and the quality half of 2.8.

### Phase 3 — The geometry moat (~8–12 weeks)

13. **Room capture.** Video-walkthrough scan first (works on every phone, and the web
    stack can upload to a videogrammetry service) → auto-generated floor plan loaded
    straight into the existing editor. Native iOS RoomPlan later, in Phase 4's shell.
    Fixes 2.4.
14. **Unify photo and plan.** One `Project` model: a home has rooms; a room has a
    plan, photos, designs, a shopping list, and a budget. Replaces the flat history
    strip. Fixes 2.7 (structure half).
    *Rooms done 2026-11-27 (first slice):* a photo and every version made from
    it are kept on the account as a room (`user_rooms`, `sql/rooms.sql`),
    named for its pieces or its day and renamed from the result heading, with
    a Rooms tab in the library that reopens it on any device. Versions point
    at saved designs, so nothing is stored twice; a visitor's first design
    becomes their first room on sign-up. Still to come: homes holding several
    rooms, floor plans and budgets inside a room.
15. **Fit check.** Join Phase-1 product dimensions to the Phase-3 plan: place a
    candidate sofa in the plan, get clearance warnings and walkway checks. This is the
    feature the positioning sentence promises and nobody else ships. Fixes 2.8.
16. **Feng shui as a first-class differentiator.** It already works on both photos and
    plans — promote it from a side button to a scored, per-room report inside the
    project, with "apply this suggestion" wired to Phase-2 region editing.
    *Feng shui report done 2026-12-06:* Feng Shui Analysis on a photo or a
    version is now a report from Claude Sonnet (`src/fengShuiReport.js`):
    a score out of 10, five measures (flow, command position, light, clear
    space, the elements), what works, the elements, and up to six
    suggestions. Each says how it can be shown: one thing in the picture
    replaced, recolored or removed, with a box that Apply paints into "Edit
    one thing" (the same region edit as a shop piece's Swap); something
    added or moved, or the whole room, as a whole-image edit that keeps the
    room; or advice, with no Apply. A suggestion applied is marked on the
    report. The report is kept on the version (session and room), so it is
    asked once; the results button carries its score and a room's card in
    the library shows its newest score. "Apply all" stays. Events:
    `feng_shui_report`, `feng_shui_apply`. Without a Claude key the older
    gpt-4o analysis answers, every suggestion shown on the whole picture.
    Tested on 10 real photos (the three sample rooms, the empty sample
    room, six style tiles), about 11 seconds and 2 cents each: at first,
    boxes for empty space to add something in (a plant "beside the
    fireplace") landed on the furniture or art beside it, 3 of about 12;
    boxes around things that exist were right. So additions now go to the
    whole picture, where the image model places them; after that, 25 of 26
    boxes surrounded the right thing and one covered only one of the
    pillows it meant. Scores ran 6 for the empty room, 7 to 8 for the
    styled ones. Next: re-score the new version after an Apply, to show the
    score moving.

### Phase 4 — Reach and retention (~6–10 weeks)

17. **Native shell** via Capacitor around the Phase-0 PWA → App Store / Play presence,
    real camera, iOS RoomPlan, push notifications for finished generations.
    Completes 2.9.
18. **Share and collaborate.** Public read-only design links, partner/contractor
    invites, comment threads on a design. Completes 2.7.
19. **Deliverables.** AI video walkthrough, PDF mood board / spec sheet with the
    shopping list, 360 panorama. Fixes 2.6.
    *Design sheet done 2026-11-27:* **Sheet** on the result downloads a
    one-page PDF: before and after, style (its sample photo or "Your photo"),
    named colors, and the shopping list with each store search a clickable
    link, plus a link back to the site. Made in the browser from the
    version's saved metadata (`src/designSheet.js`, `src/designSheetCanvas.js`);
    no model runs. Prices and exact products come with Phase 1 matching.
    Video and 360 remain.
20. **Pro tier.** White-label exports and client projects for small design firms —
    the Houzz/Havenly adjacency, and far higher ARPU than consumers.

### Engineering track (continuous, interleaved)

Run alongside every phase; none of the above lands safely otherwise.

- **Split the monoliths.** `floorPlanEditor.js` → `geometry/`, `tools/`, `render/`,
  `io/`. `main.js` → `wizard/`, `generation/`, `auth/`, `designs/`.
  `server.js` → Express routers per domain.
- **Tests.** Playwright smoke tests for upload → generate → compare → save first;
  unit tests on snapping geometry and credit accounting (the two places a bug costs
  money).
- **TypeScript on new code only.** `allowJs`, no big-bang migration.
- **Observability.** Per-model cost and latency tracking, generation success rate,
  funnel events. Phase 1's unit economics cannot be managed without it.

---

## 5. Risks

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| Product-match accuracy (Phase 1) | A bad match is worse than no match — it reads as the app not understanding the image | Ship "similar to" framing, confidence thresholds, and manual swap from day one |
| Affiliate programme approval | Amazon PA-API and Impact both gate on traffic | Apply during Phase 0, before the code needs them |
| AI cost per user once the free tier opens | Anonymous generations are a direct unsubsidised cost | Hard anonymous caps, cheapest viable model for run #1, cost dashboard in the engineering track |
| Scope — this is 6–9 months of work | Phases 3–4 are where plans die | Phases 0–2 are independently shippable and each improves conversion on their own |
| Name collision | Wasted acquisition spend, possible rebrand later | Decide in Phase 0, before any marketing investment |

---

## 6. Recommendation

Do Phase 0 now — it is two to three weeks, needs no new infrastructure, and items 1
and 2 together probably matter more to conversion than everything in the design
overhaul combined. Item 2 in particular is a correctness bug dressed as a product gap.

Then commit to Phase 1. Shoppable results are the difference between a demo and a
business, and they are what makes a competitive price sustainable.

Treat Phases 3–4 as the plan of record but not the commitment — re-decide once
Phase 1's affiliate revenue per active user is a real number.
