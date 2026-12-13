# DecorAIt: Floor Plan from a Video Walkthrough

Date: 2026-12-06 · Scope: `decorai/` app + server. Companion to
[COMPETITIVE_PLAN.md](../competitive/COMPETITIVE_PLAN.md).

**The feature:** someone films a slow walk around a room on their phone. A minute
later the floor plan editor opens with the walls, doors and windows in place, at
real sizes, with a top-down picture of the scan underneath to check against.

**Not in v1:** several rooms in one scan, furniture placed from the scan, and the
iPhone depth-sensor scan (that needs the app-store version; see the end).

---

## 1. What we can reuse

| Piece | Where | Used for |
|---|---|---|
| Camera in the browser | `getUserMedia` (main.js ~5057), `capture="environment"` input | Recording |
| Layout JSON (walls as centerlines in feet, openings by wall index, labels) | `/api/import-floor-plan` (server.js ~2251) | The format every scan returns. The route itself isn't called by the app any more. |
| Loading a built plan into the editor as one undo step, with a picture underneath | `applyImportedPlan({ state, report, underlay })` (floorPlanEditor.js ~2059) | The scan result, with the top-down scan picture as the underlay |
| Review before building | `src/planImport/reviewModal.js` | Pattern for the scan review |
| Claude vision with structured output | feng shui report, shop pieces | Naming the room, telling doors from windows, and the quick path |
| Shared rate limits, sign-in checks, credits | `lib/rateLimit.js`, `getAuthUser` | Limits and charging |
| Supabase Storage | saved designs | Holding the frames while a scan runs |

## 2. How it works

```
Phone                       Server (Render)                 GPU (Replicate)
record 30–90 s
pick ~40 sharp frames  ──▶  POST /api/scan  ──────────────▶  MapAnything:
(video stays on phone)      job row, signed upload URLs        frames → metric point cloud
                            ◀────────────── webhook ───────
                            plan code (runs next to the model,
                            see 8):
                              floor, ceiling, walls, gaps
                              → layout JSON + top-down PNG
                            Claude: room name, door/window
poll GET /api/scan/:id ◀──  delete frames
review: size, one wall
editor (applyImportedPlan)
```

### 2.1 Recording (client, `src/videoScan/capture.js`)
- Full-screen camera with steady prompts: "Start at the door", "Walk along the
  walls", "Keep the phone upright", "Slow down" (shown when frames blur). A ring
  fills as the walk goes; stop at 90 s.
- Also accept an uploaded video file, for people who filmed already.
- **Frames are picked on the phone; the video is never uploaded.** Draw the video
  to a canvas every ~0.25 s, keep the sharpest frame in each window (edge
  variance) and skip near-duplicates, down to ~40 JPEGs at 1024 px (about
  4–6 MB in all, instead of 50–200 MB of video). Smaller, quicker, and better
  for privacy: no video of someone's home leaves their phone.
- `MediaRecorder` gives mp4 on Safari and webm on Chrome; we only need it if we
  record first and pick frames after. Picking frames live from the camera
  stream avoids the recorder entirely. Try live first.

### 2.2 The job (server)
- `POST /api/scan` (signed in, shared rate limit): makes a `scans` row
  (`id, user_id, status, created_at, layout, cost_cents, error`) and returns
  signed upload URLs to a private `scans/` bucket.
- `POST /api/scan/:id/start`: starts the GPU prediction with a webhook back to
  `/api/scan/webhook` (checked with Replicate's signature).
- `GET /api/scan/:id`: the client polls every 2 s. Statuses: uploading,
  reconstructing, fitting, done, failed.
- On done or failed: delete the frames, plus a nightly sweep for anything older
  than a day. `sql/scans.sql` for the table and its row-level security.

### 2.3 From points to walls (`spike/plan.py` today; numpy only, runs next to the model)
1. Read the point cloud the model returns (GLB) and drop low-confidence points.
2. **Floor and up direction:** the largest horizontal plane at the bottom
   (RANSAC). Ceiling: the largest one at the top. Ceiling height should be
   2.2–3.5 m; outside that, the scale is suspect (flag it in the review).
3. **Wall band:** keep points between 0.3 m above the floor and 0.3 m below the
   ceiling (above most furniture, below crown moulding), flattened to 2D on a
   5 cm grid.
4. **Main directions:** histogram of local edge directions; most rooms have two
   at right angles. Snap walls to them unless a wall clearly isn't square.
5. **Walls:** fit lines to the dense cells (RANSAC or Hough), merge collinear
   pieces, join them at corners into the room outline (largest closed loop).
6. **Openings:** Claude boxes the doors and windows in about 10 frames; each
   box's edges are placed in 3D with that frame's own points, and sightings of
   the same opening are merged. (The 3D model flattens the view through a window
   onto the wall, so the points alone miss windows; see 8.) Points seen through
   a doorway are a second check for doors.
7. Output the layout JSON plus a top-down PNG of the points for the underlay.

Reference for steps 2–5: the Manhattan-world and RANSAC methods in the
scan-to-BIM literature (Cloud2BIM is a recent open-source pipeline). We write
our own small version for a single room rather than pull in a BIM toolchain.

### 2.4 Review and editor (client)
- One screen: the top-down scan with the fitted walls over it, the overall size,
  and **"Check one wall: this one is 12 ft 4 in"**, editable, always asked (the
  test found the model's own scale about 10% off). Changing it rescales
  everything, openings included. Also a ceiling height field.
- "Open in editor" converts the layout JSON to editor state
  (`src/videoScan/toEditorState.js`; the image route's JSON has no converter in
  the app today) and calls `applyImportedPlan` with the scan picture underneath.

### 2.5 The quick path (also the fallback)
Claude reads ~12 of the frames and returns the same layout JSON (the
`/api/import-floor-plan` prompt, rewritten for photos of a room). It has no
real scale, so the review always asks for one wall length. A few cents a scan.
Shipped as **"Sketch from video"** if the measured path isn't ready or fails on
a room.

## 3. Choices

| Choice | Pick | Why |
|---|---|---|
| Reconstruction model | **MapAnything**, Apache checkpoint (`facebook/map-anything-apache`) | Predicts real-world scale directly; Apache 2.0 allows commercial use. The research checkpoint is CC-BY-NC: not usable. |
| Alternative | VGGT-1B | Tested: no real scale, and its outline didn't close on the test room. Out. |
| Hosting | Our own Cog model on Replicate: MapAnything (Apache weights) plus the plan code, returning only the plan and its picture. | The hosted model (`vufinder/map-anything`, which does use the Apache weights) returns about 500 MB per scan: too much to move to our server |
| Scan services | None in v1 | Most need their own app and the depth sensor. Revisit with the native app. |
| Video upload | **No**: frames picked on the phone | Size, speed, privacy |
| Price | Free for signed-in users, 3 scans a day (decide after the spike's cost numbers) | GPU time looks like cents, and a floor plan brings people into the editor |

## 4. Phases

**Phase 0: spike (1 week).** Film 5–8 real rooms (a square bedroom, an L-shaped
living room, a kitchen with an open side, a room with big windows, a white,
sparse room), and tape-measure each wall. Run MapAnything, VGGT and the Claude
path on each from a scratch script, as with the feng shui test. Score: wall
length error, walls found, openings found, seconds and cents per scan.
**Go on to Phase 2 if MapAnything is within 5% on wall lengths in 4 of 5
rooms.** Otherwise ship Phase 1 only.

**Phase 1: recording and the quick path (1.5–2 weeks).** Capture screen, frame
picking, `scans` table and routes, Claude layout, review with one wall length,
layout-to-editor converter. Ship as "Sketch from video (beta)".

**Phase 2: measured path (4–6 weeks).** Our Cog model (MapAnything + plan code), job and webhook, the plan code hardened
(the bulk of the work), gap check with Claude, scan picture underneath,
scale warnings, frame deletion and sweep.

**Phase 3: polish (2–3 weeks).** Live tips while recording (too fast, too
dark), several rooms joined in the editor, optional furniture from the scan,
privacy policy section, help text.

**Total:** about 1 week to know, 3 weeks to a rough version, 7–10 weeks to the
measured one.

## 5. Tests
- **Unit (Python, next to the plan code):** made-up point clouds with known
  answers: a 12×14 ft box, an L shape, a door gap, a window gap, a wall with a
  sofa against it, noise, a tilted phone. Checks wall lengths within 2%.
- **Unit:** layout JSON to editor state; frame picking keeps sharp frames and
  drops duplicates.
- **E2E:** mocked `/api/scan` routes (never real GPU or Claude calls): record
  from a fake camera stream, review, change the wall length, open in editor,
  undo.
- **Real rooms:** the Phase 0 videos and tape measurements stay in a scratch
  folder as the yardstick; re-run them after each change to the fitting.
- **Tracking:** `scan_started`, `scan_done`, `scan_failed` (with the reason),
  `scan_scale_changed` (how far the person moved the wall length, which is our
  accuracy in the field).

## 6. Risks
- **Plain white walls, glass, mirrors:** fewer points or false walls. Mitigation:
  the gap check, the underlay to compare against, and easy wall editing.
- **Walking too fast or a dark room:** blurry frames. Mitigation: live tips; refuse
  with a clear reason when fewer than ~20 sharp frames remain.
- **Scale off:** the ceiling height check, and the one-wall check in the review.
- **People in the video:** ask for an empty room; the frames are deleted after.
- **Older phones:** frame picking uses memory; cap the resolution and frame count.
- **Licences:** use only the Apache checkpoint; check its dependencies.

## 7. Decisions to make
1. Free with a daily limit, or one premium credit per scan?
2. Is "Sketch from video" (rough, needs one wall length) worth shipping on its
   own if the spike says the measured path isn't good enough?
3. Who films the 5–8 test rooms (they need a tape measure)?

## 8. Test results so far

**2026-12-06, one synthetic room.** A three.js room of known size (12 × 14 ft,
8 ft ceiling, a 3 ft door, a 4 ft window), filmed as a 45 s walk in Chrome.
Kit and outputs: [spike/](spike/) (run it with [TEST_ROOMS.md](TEST_ROOMS.md)).

| | MapAnything + plan code | VGGT | Claude sketch |
|---|---|---|---|
| Walls found | 4 of 4, right shape | outline didn't close | 4 of 4 |
| Wall lengths as filmed | 9.5–10.3% short, all alike | no scale | 0% and −21% |
| After one wall typed | **within 0.8%** | – | 0% and 6.9% |
| Ceiling | 7.5 ft (−6%) | – | 8 ft |
| Door, window | both found: 3.3 ft and 3.6 ft after scaling (truth 3 and 4); sill 2.9 ft (3) | – | both, but door on the wrong wall |
| Time, cost | 84 s GPU, ~8¢ + 2¢ Claude | 55 s, ~5¢ | 7 s, ~3¢ |

What this changed:
1. **Always ask for one wall's length.** The shape is right to about 1%; the
   scale isn't (about 10% short). One typed wall fixes every wall.
2. **Windows come from Claude, placed by the points.** MapAnything put the view
   through the window *on* the wall, so the points show solid wall there.
3. **The plan code runs next to the model.** 40 frames come back as about
   500 MB of points; the plan is a few KB. So: our own Cog model, and the plan
   code stays Python (numpy only).
4. **Filming direction matters.** A first walk pointed at the nearby wall gave
   no corners; pointed across the room, everything fitted. The capture screen's
   prompts must say so.
5. **Blur is judged against the moments around it.** A plain wall is never as
   "sharp" as a bookshelf; judging the whole video at once threw away plain-wall
   frames.
6. **The Claude sketch's numbers are suspect.** Its reasoning shows guesses from
   typical sizes, and the synthetic room uses round, typical sizes (12 ft, 8 ft,
   3 ft), which flatter guessing. Real rooms will tell.
7. **Waiting:** about 2 minutes per scan (14 s picking frames on a laptop, 84 s
   on the GPU), plus a cold start of up to a few minutes when the model hasn't
   run lately.

**Next:** 5–8 real rooms, filmed and measured per [TEST_ROOMS.md](TEST_ROOMS.md).

## 9. Later: the app-store version
Apple's RoomPlan (iPhones with the depth sensor) returns walls, doors, windows
and their sizes directly, and several rooms in one scan. In the native app it
skips the GPU step. Its result is converted to the **same layout JSON** and
goes through the same review and editor, which is why everything above returns
that format.

## Sources
- MapAnything: [paper](https://arxiv.org/pdf/2509.13414), [code](https://github.com/facebookresearch/map-anything), [Apache checkpoint](https://huggingface.co/facebook/map-anything-apache), [on Replicate](https://replicate.com/vufinder/map-anything)
- VGGT: [paper](https://arxiv.org/html/2503.11651v1), [Replicate point-cloud model](https://replicate.com/vufinder/vggt-1b-point), [fal (video input)](https://fal.ai/models/fal-ai/vggt-1b/api)
- Point cloud to walls: [Cloud2BIM](https://arxiv.org/pdf/2503.11498), [SLAM + RANSAC walls (ISPRS 2019)](https://isprs-archives.copernicus.org/articles/XLII-4-W18/483/2019/)
- Similar products: [Plot2Plan (frames picked in the browser)](https://www.plot2plan.com/guides/floor-plan-from-photo), [Walkplan (open source)](https://github.com/HARISH-VARMA-GIT/Walkplan)
- RoomPlan: [Scanning the rooms of a single structure](https://developer.apple.com/documentation/roomplan/scanning-the-rooms-of-a-single-structure.md)
