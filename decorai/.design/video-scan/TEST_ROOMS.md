# Video scan test: filming and measuring the test rooms

Phase 0 of [VIDEO_SCAN_PLAN.md](VIDEO_SCAN_PLAN.md). The test kit is in
[spike/](spike/). Videos, frames and results go in `spike/out/`, which git ignores:
nothing filmed is committed.

## Which rooms (5 to 8)
1. A plain square-ish bedroom.
2. An L-shaped room, or a living room with an alcove.
3. A kitchen, or a room open on one side to another room.
4. A room with a big window or glass doors.
5. A sparse room with plain white walls (the hardest case).
6. to 8. Anything else: a bathroom, a hallway, a room with a sloped ceiling.

## Filming (about a minute per room)
- Phone held **sideways**, on the normal 1x camera (not 0.5x), no zoom. Lights on.
- Start in the doorway. Walk slowly round the room **about 2 ft in from the walls**,
  with the phone pointed **across the room** at the far wall, so each moment shows
  the floor line and the ceiling line. Keep turning a little ahead of where you walk.
- Go all the way round and end where you started. 45 to 90 seconds.
- No people in the shot. Don't stop to film a mirror straight on.
- Pointing the phone at the wall right next to you doesn't work: the test showed it
  gives no corners to fit walls to.

## Measuring (tape measure or laser)
- **Each wall:** inside face, corner to corner, about waist height. Go round in order
  (clockwise or anticlockwise, either is fine), starting anywhere. Short pieces count
  as walls (an alcove's sides).
- **Ceiling height.**
- **Each door or doorway and window:** the width where the wall stops (inside the trim);
  the top of the opening from the floor; for windows also the sill height from the floor.

## Files
1. Copy each video to `spike/out/videos/`, named for the room (`bedroom.mov`, `kitchen.mp4`).
   AirDrop gives the original `.mov`, which Chrome on a Mac plays.
2. Copy `spike/truth.example.json` to `spike/out/truth/<same name>.json` and fill in the
   measurements.

## Running
```bash
cd .design/video-scan/spike && node room.mjs --all
```
Uses Node 20 and Python 3 with numpy. For each room it picks frames, runs MapAnything on
Replicate (about 8 cents), asks Claude for door and window boxes (about 2 cents) and for
its own sketch (about 3 cents), fits the plan, and adds a row to `spike/out/results.md`.
Pictures to look at for each room:
- `out/frames/<room>/sheet.png`: the frames that were picked;
- `out/frames/<room>/boxes.png`: the doors and windows Claude found;
- `out/runs/<room>.map-anything/plan.png`: the plan over the top-down scan.

Steps already done are reused; `FORCE=1` redoes them (and pays again).

## Where the frames go
The video stays on this Mac. About 40 frames per room go to Replicate (MapAnything) and
about 10 to 12 to Anthropic (Claude). Replicate's terms say files from API predictions
are deleted after about an hour; check that again before launch.
