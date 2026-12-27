# Floor plan editor audit

Date: 2026-12-26. Scope: `/plan` (editor, import, "Render a room").

**Update, 2026-12-26.** Fixed, with tests: 1-25, 29 and 30.
Still open: 26-28. The text below describes the editor before those fixes.

**How it was tested.** The code was read, then the real editor was driven in Chrome at 1440×900 with a mocked
subscriber account. Items marked **[seen]** were reproduced there; **[code]** were found by reading only. No paid render
was run, so photoreal output quality is not judged. Competitors were compared from their own public pages and help
articles, not by using their editors. A blank or "not found" means their pages didn't say, not that they lack it.

## Verdict

The import pipeline and the plan-to-photo idea are competitive. The drawing core is not yet: with two rooms on the plan,
a user can't click the wall or door between them, can't type a wall length, and may lose room detection entirely, which
also blocks rendering. Fix that before adding features.

## 1. Defects

### Blocks basic use

| # | Defect | Evidence | Where |
| --- | --- | --- | --- |
| 1 | **Interior walls, doors and windows can't be clicked.** Room fills are drawn above walls and take the click. A 24 px scan across an interior wall, door and window hit only the room fill. Exterior walls respond on about 1.5 px at the default zoom. A drag-box still selects them. | [seen] | `index.html` layer order (`walls-layer` before `rooms-layer`); `.room-fill-interactive` in `styles.css` |
| 2 | **Two rooms sharing part of a wall stop being rooms.** Draw Room adds a second wall on top of the first instead of splitting it. With a shorter neighbor, both rooms vanished: no area, no name, nothing to render. | [seen] | `createRoomFromRect` |
| 3 | **Two equal rooms: one disappears.** The "drop the outer outline" rule also matches two rooms of the same area. | [seen] | end of `findEnclosedRoomFaces` |
| 4 | **Meters are wrong.** Values stay in feet and only the label changes: 313 sq ft became "313.4 sq m" (should be 29.1), and a 20.62 ft wall became "20.62m". The properties panel always says ft. | [seen] | `formatDimension`, `formatRoomArea` |
| 5 | **Snap to Grid doesn't snap walls or rooms to the grid.** A dragged room came out 20.624 × 15.197 ft with it on. | [seen] | `applyDrawingSnaps`, room branch of `handleMouseDown` |
| 6 | **No way to enter a wall length.** Selecting a wall shows no properties. | [seen] | `selectElement` |

### Loses or corrupts work

| # | Defect | Evidence | Where |
| --- | --- | --- | --- |
| 7 | Clear can't be undone; it empties the undo history. | [seen] | `clearAll` |
| 8 | No autosave or draft. After a refresh the plan is gone (there is a leave-page warning). | [seen] | - |
| 9 | Room names vanish when the room changes shape: the name is stored against the room's center point. | [seen] | `getRoomFaceKey` |
| 10 | Clicking an item after Undo wipes Redo, because every click is recorded as an edit. | [seen] | `addToHistory` calls in `handleMouseDown` |
| 11 | Undo after opening another plan brings back the previous plan, now under the new plan's name. | [seen] | `loadState` |
| 12 | After Undo, the properties panel edits a stale copy: a new width had no effect. | [seen] | `restoreState` keeps the old selection |
| 13 | Blank or negative sizes are accepted (width saved as `null` and -4 ft). Property edits don't record undo. | [seen] / [code] | `updateSelectedProperties` |
| 14 | Units and wall thickness aren't saved with the plan. | [seen] | `saveState` |
| 15 | Export clears the unsaved-changes warning though nothing was saved. | [code] | `exportSVG`, `exportPNG` |

### Wrong output

| # | Defect | Evidence | Where |
| --- | --- | --- | --- |
| 16 | PNG export crops curved walls and door swings, and "Include dimensions" produced no visible dimensions. SVG shares the same bounds. | [seen] | `getAllContentBounds` |
| 17 | Curved walls render straight in 3D, and the room's area ignores the curve. | [seen] | `buildRenderPlan`, `findEnclosedRoomFaces` |
| 18 | Free-standing doors and windows are missing from the 3D guide. | [code] | `buildRenderPlan` |
| 19 | The door swing is drawn wrong: the arc runs from hinge to leaf tip, not leaf tip to the other jamb. | [seen] | `renderOpening` |
| 20 | Saved plans never get a thumbnail: a variable named `canvas` hides the function of the same name, it throws, and the error is swallowed. | [seen] | `getPlaceholderPreviewDataURL` |
| 21 | Default walls are 2 in thick; the slider's maximum is under 4 in. Typical interior walls are about 4.5 in. | [code] | `wallThickness` 8 px at 50 px/ft |

### Friction

| # | Defect | Evidence |
| --- | --- | --- |
| 22 | Snapping is a fixed 7 in on the plan, not a distance on screen. At 378% zoom, a click 95 px from a corner still jumped to it. | [seen] |
| 23 | Fit resets the view instead of fitting the plan. A plan away from the origin stayed off screen. `fitToContent()` exists but Fit doesn't use it. | [seen] |
| 24 | A new room shows no fill or area until something else redraws. Area text is unreadably small at the default zoom. | [seen] |
| 25 | Garage doors can't be selected by clicking. | [seen] |
| 26 | Arrow keys don't nudge. Copy and duplicate skip walls and openings. | [seen] / [code] |
| 27 | Doors need two clicks to set a width; there is no one-click standard door. | [seen] |
| 28 | Tracing an image has no "this line is 12 ft" calibration, only corner dragging by eye. | [code] |
| 29 | Every re-save asks to overwrite; renaming then saving makes a copy. | [code] |
| 30 | There are no unit tests for the editor's geometry, undo or units. | [code] |

## 2. Against competitors

| Capability | DecorAIt | Market |
| --- | --- | --- |
| Type exact lengths | Yes, for a selected wall (added after the audit) | RoomSketcher, IKEA, SmartDraw, Sweet Home 3D |
| Free tier | Walls only; no select, furniture, save or export | Planner 5D: unlimited projects, half the catalog. Floorplanner: 5 projects, watermarked exports. Homestyler: unlimited 1K renders |
| Floors | One | Floorplanner (3 free), Cedreo (all tiers), Homestyler and Maket (paid) |
| Furniture | 30 generic pieces | RoomSketcher 7,000+, Cedreo 8,500+, Planner 5D 8,000-10,000+, Coohom 100K+ |
| Live 3D | Still images from fixed cameras, furniture as boxes | Cedreo real-time 3D on all tiers; RoomSketcher Live 3D and 360; Coohom walkthrough |
| Finishes | None on the plan | Cedreo 5,300+ materials; RoomSketcher Replace Materials; HomeByMe branded coverings |
| Doors and windows | One door, one window, one garage door; no heights | Cedreo 1,500+ or 2,400+ (its pages disagree) |
| Image plan to editable plan | Trace by hand (PDF and DXF convert) | Planner 5D, RoomSketcher, HomeByMe, Coohom, Maket |
| Phone room scan | No (spike in `.design/video-scan`) | Planner 5D, RoomSketcher FloorCapture, magicplan, IKEA |
| Print to scale / PDF | PNG and SVG only | RoomSketcher (paid), Cedreo, Planner 5D; Rayon and Maket export PDF and DXF (paid) |
| Share or co-edit a plan | No | Planner 5D, SmartDraw, Rayon (paid), Coohom (paid) |
| Edit by asking AI | No | Planner 5D Copilot, Homestyler Spark, Maket, Rayon |
| Quantities | Room area only | Planner 5D, Coohom, magicplan, Cedreo area tables |

**Where DecorAIt is ahead or level**
- PDF and DXF import rebuilds real walls, doors, windows and scale. All 9 synthetic fixtures came back with the same
  10 walls, 3 doors and 2 windows. The real-world plans were not downloaded or tested.
- Photoreal render of a room built from the whole floor, with doorways and neighboring rooms.
- One product spanning photo redesign, plan, shopping and build. None of the pages reviewed described that combination.
- A phone layout with touch drawing and pinch zoom.

## 3. Roadmap

**Phase 1: make it trustworthy.** Defects 1-25, with unit tests for geometry, units and undo. Start with 1-6 and 7-12.
Shared walls need one rule: any wall that touches or crosses another splits there, and duplicates merge.

**Phase 2: make it precise.** Type a length while drawing and on a selected wall; inside-face dimensions; real wall
thickness presets; one-click standard doors; door and window types with heights; two-point image scale; arrow nudge;
clearance dimensions while moving furniture; autosave.

**Phase 3: make it a home planner.** Live 3D beside the plan (three.js is already loaded); wall and floor finishes that
feed the render prompt; multiple floors; 150-300 well-chosen pieces with real sizes; "will this fit?" with custom sizes;
PDF to scale.

**Phase 4: make it the reason to choose DecorAIt.**
- Plan and photo as one room: a render opens in the redesign flow, using all 34 styles (the render dialog has 6).
- Several consistent views of one room, then the whole home in one style.
- Image to editable plan, then phone scan.
- Edit by asking ("make the kitchen 2 ft wider"), on the same operations the tools use.
- Before and after plans for a remodel (keep, demolish, new). None of the pages reviewed offered this to homeowners.

**Pricing decision.** Today a free visitor can draw walls but can't select, save or export them. Suggested: free drawing,
furniture and one saved plan; charge for renders, extra plans, clean PDF export and AI import.

**Not recommended now:** matching 100K-item catalogs, DWG export, or live co-editing. A share link covers most of that need.

## Sources

- Planner 5D: https://planner5d.com/pricing, https://planner5d.com/use/free-floor-plan-creator, https://planner5d.com/ai
- Floorplanner: https://floorplanner.com/pricing, https://floorplanner.com/professionals
- RoomSketcher: https://www.roomsketcher.com/pricing/, https://www.roomsketcher.com/features/, https://help.roomsketcher.com/hc/en-us/articles/360000202509
- Homestyler: https://www.homestyler.com/pricing, https://www.homestyler.com/solution/whyhomestyler_planner5d
- HomeByMe: https://home.by.me/en/ (pricing page failed to load)
- Coohom: https://www.coohom.com/pricing
- Cedreo: https://cedreo.com/pricing/, https://cedreo.com/floor-plan-software/
- SmartDraw: https://www.smartdraw.com/floor-plan/floor-plan-designer.htm
- magicplan: https://www.magicplan.app/pricing, https://www.magicplan.app/features
- Rayon: https://www.rayon.design/, https://www.rayon.design/pricing
- Maket: https://www.maket.ai/, https://www.maket.ai/pricing
- Sweet Home 3D: https://www.sweethome3d.com/features.jsp
- IKEA (search summaries only): https://www.ikea.com/be/en/planners/ikea-kitchen-planner-quick-guide-pub515d8bc0, https://ikea.com/us/en/planners/
- Could not be read: Arcada, Getfloorplan
