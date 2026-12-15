# agentpet — handoff

## Mission
Get the 3D skater pet **visibly rendering pixels** inside kitty, parked in a corner, then drive its states (push / ollie / kickflip / bail / getup) from real agent activity. Boss Battle scene is deferred. The software box skater in `src/skater.mjs` remains the zero-asset fallback; the real-mesh pipeline now loads user-supplied GLB/glTF/OBJ models and animates their skeletons. **This repo still ships no game assets and downloads none.**

# agentpet — handoff

## STATUS — 2026-10-27 — MOTION PASS: ARM BASELINE, AIR WEIGHT, STATE BLEND, ROAM

Fixes for the "funny/funky" motion reported live (skater looked like a one-armed
mannequin, state changes teleported):

- `src/skater.mjs` — aerial arms no longer snap on a boolean (`charY > 0.1`).
  `airWeight()` ramps a continuous 0..1 air mix and `airArms()` sweeps each arm
  in from its own hang side, so the near arm reads up-forward and the far arm
  back; the old identical parallel arms collapsed into a single arm in side
  view. `cruise`/`push` hang near `ARMS_REST ≈ pi` (arms down) instead of
  straight overhead; `land` folds the arms out and back through their own
  quadrants. `airborne` is continuous everywhere it is set.
- New `blendedPose(prevState, state, lt)` mixes the outgoing trick's final pose
  into the incoming trick over the first 0.14 s, with shortest-arc wrapping
  (`wrapPi`) for rotation channels, so a completed kickflip stays flat instead
  of visually un-spinning 360 through the landing. Measured over the SHOW reel
  at 20 fps: worst per-frame boundary jump dropped 3.14 rad (180-degree board
  snap, shuvit->land) to 0.62 rad (a natural arm-swing speed). `/tmp/agentpet-blend-check.mjs` reproduces the numbers.
- Grind rail fades from the centre (`railScale` on `renderSkater`/`buildRail`)
  instead of popping in and out between grinds and ride states.
- Consumers: `renderSkater(w, h, state, lt, pose?, rail?)` accepts the blended
  pose; `renderModel` reads `opts.pose`; `pet.mjs skateFrame` tracks the
  previous state (ambient reel or director) and feeds `blendedPose` per frame.
- `src/model/pose.mjs` — arm raise is `|sin(angle)|`-based (0 when the arm
  hangs, matching the new convention; cruising arms stay relaxed), and the
  pose override threads through `proceduralTransforms`, `mergeBoard` and
  `rigidTransform`.
- `src/roam.mjs` — defaults 16/6 -> 12/5 cells/s: ~0.6 cells/frame at 20 fps
  rounds to a consistent step instead of the 0.8/frame stall-jump strobe.
- Verified: all 17 headless suites pass; headless stills of cruise / ollie /
  grind / land re-rendered via `pet shot` and eyeballed. Still open: knee IK
  for the rigid single-segment legs, plugin pacing (cool down frequent tool
  events, prefer ride tricks while working).

## STATUS — 2026-10-24 ~12:40 — REAL MESH PIPELINE ADDED

The mesh path is implemented, tested and verified live with a **synthetic** two-bone GLB
(no copyrighted game model was downloaded or committed):

- `src/model/` now has a normalized model contract, column-major math, GLB/glTF loader
  (buffers, accessors incl. byteStride + normalized ints, node hierarchy, mesh primitives,
  skins/inverse bind matrices, animation clips, materials, embedded PNG and JPEG-via-sips
  textures), OBJ+MTL loader, PNG decoder, LBS skinning, clip sampler and a software mesh
  rasterizer with z-buffer, two-light shading, texture sampling, alpha/MASK/BLEND,
  backface culling, ground shadow and a fit camera.
- `src/model/rig.mjs` maps common bone names (`Hips`, `mixamorig:LeftArm`, `L_UpperArm`, …)
  to semantic joints and accepts a `--rig FILE` override plus per-bone axes. `src/model/pose.mjs`
  reuses the existing 22-trick pose from `src/skater.mjs` and drives hips/spine/head/arms/
  legs/feet plus a separate board node. `glTF` clips are preferred when a matching clip exists;
  `--no-clips` forces procedural bones.
- CLI: `pet model info FILE [--json] [--rig FILE] [--autorig] [--rig-from DONOR]`,
  `pet skate --model FILE [--rig FILE] [--rig-from DONOR]
  [--clip NAME] [--no-clips] [--model-yaw DEG]`, `pet shot --model FILE ...`, and
  `pet mcp list --url URL | --command "CMD" [--json]`. `scripts/pet-window.sh` and
  `scripts/pet-pair.sh` pass through `AGENTPET_MODEL` / `AGENTPET_RIG` / `AGENTPET_RIG_FROM` /
  `AGENTPET_CLIP` / `AGENTPET_YAW` / `AGENTPET_NO_CLIPS`, so the same one-window launch works
  with a real mesh.
- MCP: a dependency-free JSON-RPC client (`src/mcp/`) supports stdio and Streamable HTTP
  (JSON and SSE responses, session ids, pagination) and `scripts/mcp-pull.mjs` pulls only
  resources from a server you name, into the git-ignored `assets/models/` directory.

### Borrow a real skeleton (`--rig-from`) — 2026-10-24
A static OBJ can now be bound to a rigged file's skeleton instead of only getting the
generated auto-rig. `src/model/rigtransfer.mjs` copies the donor's joints into the target's
bounds, distance-weights the target's vertices (4 influences, normalized), builds the inverse
bind matrices from the new rest pose, and retargets the donor's rotation clips as rest-relative
deltas. Translation/scale channels are dropped with a warning because donor bone lengths would
tear the mesh. `pet model info FILE --rig-from DONOR` / `pet skate --model FILE --rig-from DONOR`
and `AGENTPET_RIG_FROM` in both launch scripts expose it; `--rig-from` wins over `--autorig`,
and a target that already has a skeleton or node hierarchy is left untouched with a warning.
Tests: `test/model-rigtransfer.test.mjs` (11 checks) binds the generated box-man to the synthetic
two-bone GLB and to an 18-joint auto-rig, verifies the rest-pose round-trip, weight spread,
clip retargeting, render animation, guard rails, out-of-order joint lists and the CLI.
`pet models` labels files as
`<n> joints, <n> clips` or `static (use --autorig or --rig-from donor.glb)`. Limits: the binder
still approximates weight painting (sleeves/shoulders can stretch), and only the donor's first
skin is used.

### The supplied Models Resource URL is not an MCP endpoint
`https://models.spriters-resource.com/nintendo_64/tonyhawksproskater3/` answers **HTTP 403**
(Cloudflare "Just a moment…") to scripts; it is a web page, not an MCP server. Even with a
working page, those rips are copyrighted and the repo will not bypass the protection or
redistribute them. The pipeline is ready for a model you have the rights to: convert it to
GLB (Blender), put it in `assets/models/`, inspect with `pet model info`, then run
`AGENTPET_MODEL=assets/models/your.glb sh scripts/pet-window.sh`. See `docs/MODELS.md`.

### COLLADA .dae is now a first-class input (2026-10-24)
The Models Resource commonly distributes models as COLLADA `.dae` inside a zip, so the
pipeline now reads DAE directly instead of requiring Blender first:

- `src/model/xml.mjs` is a dependency-free XML parser (entities, CDATA, comments,
  attributes, ids) with no external entity expansion.
- `src/model/dae/geometry.mjs` parses `<source>`/`<accessor>` and `<triangles>`,
  `<polylist>`/`<polygons>`/`<tristrips>`/`<trifans>`, including multiple input offsets
  and TEXCOORD set 0 (strips alternate winding so faces stay consistent). It
  records each corner's original POSITION index so skin weights (which are per original
  vertex in COLLADA, not per expanded corner) map correctly.
- `src/model/dae/material.mjs` follows material → effect → profile_COMMON → sampler →
  surface → image, with transparency, double-sided and constant/unlit handling.
- `src/model/dae.mjs` builds the visual-scene node tree (TRS decomposition so clip
  overrides do not lose authored transforms), clones `<instance_node>` subtrees (including
  nested references, with a recursion guard), geometry/controller instances, skins with
  bind-shape matrices and inverse bind matrices, and rotate/translate/scale animation
  channels (axis-angle converted to quaternions). `Z_UP` is normalized by the fit camera.
- `loadModel` now detects `.dae`; `pet model info`, `pet shot --model` and
  `pet skate --model` work unchanged. `AGENTPET_MODEL=.../model.dae sh scripts/pet-window.sh`
  launches it in kitty.
- Limits: morph targets (base geometry is drawn, warning) and bezier/CUBICSPLINE tangents
  (sampled linearly, warning per clip) are not reproduced; export those through Blender to GLB.

### Live mesh verification (2026-10-24)
`AGENTPET_MODEL=/tmp/agentpet-skinned.glb sh scripts/pet-window.sh` started one 224 px pane;
`pet status` reported `model agentpet-skinned.glb`; two `kitten @ screenshot` captures ~700 ms
apart differed (animation live), the label read `ollie` / `powerslide` as the reel advanced,
and the model was visible inside the expected corner. The synthetic model is a blue two-bone
box — the point is the pipeline, not the art. The pair was restored to the procedural skater
after the test; the current window is again `scripts/pet-pair.sh` (two panes).

## STATUS — 2026-10-23 ~23:06 — PIXELS ARE ON SCREEN

The first half of the milestone is done and verified against kitty's own framebuffer:

- ONE kitty OS window is running the two-pane pair (`scripts/pet-pair.sh`): the left pane
  owns `/tmp/pet-events-left.json` (`--corner bottom-left --id-base 1`), the right pane owns
  the OpenCode plugin stream `/tmp/pet-events.json` (`--corner bottom-right --id-base 5000`).
  Both are 200 px at 12 fps on a clean black canvas with one-line labels. (`/tmp/agentpet-pet.pid`
  holds the kitty PID; stop with `scripts/pet-stop.sh`.) `scripts/pet-window.sh` still launches
  the single 224 px pet.
- **The OpenCode plugin is installed** at `~/.config/opencode/plugin/agentpet.js` using the
  v2 `{ id, setup }` file-plugin API. OpenCode 2.0.28's watcher hot-reloaded it with no
  errors and its setup wrote `{"state":"cruise"}` to the live event file, so real sessions
  now drive the right pane.
- `kitten @ screenshot` + `test/corner-check.mjs` prove ~1200 non-background pixels sit
  inside the expected corner box, and two shots 600 ms apart differ (animation is live).
- `pet kick bail` / `pet kick kickflip` changes the pose within ~0.4 s (event bridge works).
- **22 tricks** now render, all distinct: cruise, push, manual, powerslide, ollie, kickflip,
  heelflip, shuvit, 360 shuv, 360 flip, hardflip, laser flip, impossible, boneless, no comply,
  50-50 grind, boardslide (with rail geometry), nosegrind, tailslide, land, bail, getup.
  A trick director queues agent events, chains combos, adds a landing after aerials and
  applies priorities.
- **Live sweep:** every trick was kicked in the running window, screenshotted and
  corner-checked — 18/18 distinct pet-region hashes, all corner checks pass, labels read
  back correctly (`pet kick treflip` shows `360 flip`, `grind` shows `50-50`).
  `test/trick-sheet.mjs` renders all 22 into one PNG for eyeballing.

### Root cause of "text but no pixels"
`a=t` means **transmit only** in the kitty graphics protocol: kitty stores the frame and
never displays it (`a=t` is only correct together with `U=1` Unicode placeholders).
Both emitters now use **`a=T`** (transmit AND display) — one token in `src/kitty.mjs`
(`transmit()` + `sendFrame()`) and in `src/kittyMotionVariant.mjs`.
Evidence: before the fix the same pane showed labels and zero images; after it, RGBA `f=32`,
RGB `f=24`, PNG `f=100` and the kitty-motion RGB24 variant all render in the same pane.
`test/smoke-emit.mjs` now asserts `a=T` and rejects `a=t`.

### The other half of the anomaly: the window itself
Two traps, both handled in `scripts/pet-window.sh`:
1. `-o initial_window_width=100` is **pixels**, not cells. Add the cell suffix (`100c`).
   A bare 100×32 produced a 9×1 pane — content renders, but a human sees a sliver.
2. A new LaunchServices kitty instance can open behind the user's maximized main kitty.
   Always `resize-os-window --action=show`, then `focus-window --match id:1`, then
   `osascript -e 'tell application "kitty" to activate'`. `kitten @ ls` should report
   `is_focused:true`, one tab and one window.

### Screenshots ARE possible now (verification loop changed)
"Screenshots are impossible" was about OS-level capture (no Screen Recording permission).
kitty 0.49 has **`kitten @ screenshot FILE`**, which renders its own OS window — text *and*
images — to a PNG. That is now the ground-truth loop:

```
kitten @ --to unix:/tmp/agentpet-pet.sock screenshot /tmp/pet.png
node test/corner-check.mjs --png /tmp/pet.png --cols 97 --rows 30 --cell 16x31 \
  --size 224 --corner bottom-right --downscale 2 --pad-x 16 --pad-y 16 --min 100
```

(97×30 cells, 16×31 px cells is this window's DSR geometry; `window_padding_width 8` is
16 px at 2x. `test/screenshot-verify.mjs` decodes the PNG via `sips` → BMP and understands
the `BI_BITFIELDS` BMPs that sips emits.)

## Run it / stop it
```
cd /Users/test/agentpet
sh scripts/pet-window.sh      # single pet window; socket /tmp/agentpet-pet.sock
sh scripts/pet-pair.sh        # same socket: two panes, one event file each
AGENTPET_EVENTS_LEFT=/tmp/a.json AGENTPET_EVENTS_RIGHT=/tmp/b.json sh scripts/pet-pair.sh
sh scripts/pet-stop.sh        # kills only that PID; never the user's main kitty (2201)

node pet.mjs kick treflip --out /tmp/pet-events-left.json   # drive just the left pane
node pet.mjs kick grind   --out /tmp/pet-events.json        # drive just the right pane

node pet.mjs status          # live panes, corners, event files, last state/age
node pet.mjs status --json   # same as machine-readable JSON
node pet.mjs status --watch  # refresh in place (--interval MS, default 1000)
node pet.mjs status --health # two screenshots per pane: animating vs static
node pet.mjs status --watch --health  # live history: # animating, . static, ! error
node pet.mjs status --health --alert  # also sets the kitty OS-window title
node pet.mjs tricks          # every trick + duration + kind
node pet.mjs models          # what is in assets/models: format, tris, joints, clips
node pet.mjs kick bail       # event bridge: writes /tmp/pet-events.json
node pet.mjs kick ollie,kickflip,heelflip   # combo: chained by the director
node pet.mjs shot --state grind --out /tmp/grind.png   # headless still, no TTY
node test/trick-sheet.mjs --out /tmp/sheet.png          # all tricks in one PNG

# real meshes (user-supplied, rights-cleared; see docs/MODELS.md)
node pet.mjs model info assets/models/your.glb
node pet.mjs shot --model assets/models/your.glb --state ollie --out /tmp/model.png
node pet.mjs skate --model assets/models/your.glb --rig assets/models/your.rig.json
node pet.mjs skate --model assets/models/your.obj --autorig   # static humanoid, generated rig
node pet.mjs models                                         # picks out rigged files automatically
AGENTPET_MODEL=assets/models/your.glb sh scripts/pet-window.sh
node pet.mjs mcp list --url http://127.0.0.1:8787/mcp
node scripts/mcp-pull.mjs --url http://127.0.0.1:8787/mcp --match skater
export AGENTPET_MCP_URL=http://127.0.0.1:8787/mcp   # both commands read this
node scripts/mcp-pull.mjs --match skater           # no --url needed
```

`pet skate` flags: `--size N` (image px, clamped to the corner), `--corner
[top|bottom]-[left|right]`, `--fps N` (clamped 1..30, default 20 for skate), `--events FILE`,
`--label`, `--clear`, `--frames N`, `--model FILE`, `--rig FILE`, `--clip NAME`,
`--no-clips`, `--model-yaw DEG`, `--autorig`, `--aa N` (supersample factor, default 2,
1 disables), `--roam` (wander the whole terminal instead of a corner). `AGENTPET_SIZE`
sets the launch-script image size (360 px single pane, 320 px per pane in the pair). Events may be
`{"state":"bail","ts":...}`, `{"trick":"treflip","ts":...}` or
`{"combo":["ollie","kickflip"],"ts":...}`. With `--roam` the image placement is moved every
frame inside the terminal and bounces off the edges; the corner label is disabled because it
would be stranded.
It asks kitty for `ESC[16t` cell size, computes the corner with `src/place.mjs`, positions the
cursor once and relies on `C=1` so later frames stay pinned (unless `--roam` re-places it
every frame). Live frames travel as PNG at a fixed image id, so a 360 px pane costs ~20 KB
per frame instead of a megabyte of base64 RGBA. Cleanup homes the cursor without newline so
the bottom row never scrolls.

## Tests (all pass, 2026-10-24)
```
/Users/test/.local/node/bin/node test/smoke-emit.mjs            # wire format, a=T, chunking, double buffer
/Users/test/.local/node/bin/node test/kitty-motion-variant.mjs  # RGB24 variant: cursor, chunks, prev-id delete
/Users/test/.local/node/bin/node test/skater-pixels.mjs         # renderer bounds/alpha/silhouette/stateAt
/Users/test/.local/node/bin/node test/png-roundtrip.mjs         # PNG encoder vs sips, worst delta 0
/Users/test/.local/node/bin/node test/place.test.mjs            # DSR parse + corner math
/Users/test/.local/node/bin/node test/plugin-map.mjs            # v2 setup/subscribe, event -> trick, v1 fallback
/Users/test/.local/node/bin/node test/plugin-replay.mjs         # recorded OpenCode stream -> full trick sequence
/Users/test/.local/node/bin/node test/cli.test.mjs               # tricks/kick/combo/error/headless shot
/Users/test/.local/node/bin/node test/status.test.mjs            # pane parsing, event age, status text/JSON
/Users/test/.local/node/bin/node test/tricks.test.mjs           # registry, labels, label placement/clipping
/Users/test/.local/node/bin/node test/director.test.mjs         # queue, priority, combos, auto-land
/Users/test/.local/node/bin/node test/roam.test.mjs             # terminal roam bounce math
/Users/test/.local/node/bin/node test/model-gltf.test.mjs       # GLB/glTF, accessors, skin, clips, textures, .gltf+.bin
/Users/test/.local/node/bin/node test/model-obj.test.mjs        # OBJ/MTL, generated normals, PNG (palette/low-bit), sips JPEG, cache
/Users/test/.local/node/bin/node test/model-autorig.test.mjs    # static OBJ -> 18-joint humanoid, A-pose, board, cache, CLI
/Users/test/.local/node/bin/node test/model-dae.test.mjs        # XML, COLLADA geometry (strips/fans), instances, morph base, skin, clips, Z-up
/Users/test/.local/node/bin/node test/model-pose.test.mjs       # bone mapping, procedural pose, weights, fit, 18/18 frames
/Users/test/.local/node/bin/node test/mcp.test.mjs              # stdio/HTTP MCP, SSE, mcp-pull end to end (flags + env fallback)
# live acceptance (needs a running pet window):
/Users/test/.local/node/bin/node test/pixels-probe.mjs          # inside the window; draws all variants
/Users/test/.local/node/bin/node test/trick-sheet.mjs           # headless contact sheet of all 22 tricks
```

## Parallel capacity
- **2026-10-23 batch 1** — 6 agents (4 workers, 2 code-searchers), **116 s** wall: 4 new files,
  2 audits, 0 failed agents, 0 file collisions. Caveat: workers cannot run anything; review found
  one test assertion bug and one decoder gap (BI_BITFIELDS), both fixed by the coordinator.
- **2026-10-23 batch 2** — 6 agents (4 workers, 2 code-searchers), **72 s** wall: 6 new files,
  2 audits, 0 failed agents, 0 collisions. Caveat: two worker-written test bugs (APC counting,
  swallowed PASS line) fixed by the coordinator.
- **2026-10-24 batch 3** — 6 workers in one fan-out: GLB parser, PNG decoder, OBJ/MTL parser,
  MCP stdio, MCP HTTP, docs/asset policy. All six file-disjoint; the coordinator then implemented
  the glTF accessor/skin/clip layer, pose mapping, renderer and CLI around them. Review fixed
  two real worker bugs: OBJ vertex colors read from the wrong columns (`z,r,g` instead of `r,g,b`)
  and embedded GLB textures passed the whole buffer instead of the image's bufferView slice.
  `spawnSync` against an in-process HTTP mock also blocked the test server; the MCP test now
  awaits an async child. New coverage: 31 checks across four files, plus two CLI checks.
- **2026-10-24 batch 4** — 3 workers for the COLLADA path: XML parser, geometry primitives,
  material/effect/image chain. The coordinator implemented the scene/controller/animation
  integration and tests. Review fixed a real DAE skinning bug: COLLADA weights are per
  original POSITION index while our geometry expands every corner, so a `positionIndices`
  map was added before expanding joint/weight pairs. Another fix: DAE node matrices are
  decomposed to TRS so a clip override of one bone does not erase the authored translation.
  New coverage: 8 DAE checks + 1 CLI check.
- **2026-10-24 batch 10** — model-accuracy pass after user feedback on the Tony Hawk rip:
  arms crossed on every trick because `pose.mjs` applied the 2D pose angle (an angle from
  vertical, up to ~1.9 rad) as a raw Z rotation to a T-posed bone, folding both arms through
  the torso. The mapping now caps the raise at ~26 degrees, swings each arm toward the camera
  so the silhouette is not a flat T, and bends the elbows from a base of 0.25 rad. Auto-rig
  weights were tightened (falloff exponent 4 to 6, A-pose drop 0.95 to 0.8) so shoulders stop
  stretching the sleeves. Lighting ambient went 0.22 to 0.34 (key 0.62, fill 0.2, clamped) so
  the black shirt/denim textures read as cloth instead of a silhouette. Roam velocity went
  from 4.5/1.6 to 16/6 cells/s: at 20 fps the old value rounded to one cell every ~4 frames,
  which looked like the board was inching, and the new value advances ~1 cell per frame.
  Verified: cruise/kickflip/grind stills show relaxed arms with no crossing, all 12 suites
  pass, live 360 px pane moves visibly between two screenshots 0.5 s apart.
- **2026-10-24 batch 9** — bigger and smoother riding: live skate frames now travel as
  PNG (`sendFrame`, fixed id 2) instead of raw RGBA, which is ~24 KB per 384 px frame rather
  than ~590 KB; that bought a 20 fps default (was 12) at a bigger default image size —
  `pet-window.sh` 360 px and `pet-pair.sh` 320 px, both overridable with `AGENTPET_SIZE`.
  The generated skateboard is wider and longer (0.62H x 0.19H, bigger wheels) so the wide
  auto-rig stance actually stands on it. Measured 320 px render+AA2+PNG at ~10 ms/frame and
  384 px at ~12.5 ms, comfortable inside the 50 ms frame budget. Live check: 360 px roaming
  Tony Hawk pane, `status --health` reports animating, two screenshots show different poses
  and positions.
- **2026-10-24 batch 8** — smoothness, roaming and more tricks, coordinator only:
  `src/model/render.mjs` samples textures bilinearly (nearest texels on 64x128 rips crawled
  while moving) and `src/aa.mjs` box-filters a 2x supersampled frame (premultiplied alpha so
  edges do not darken); `--aa N` overrides the factor, 1 disables. `pet skate --roam` re-places
  the image every frame inside the terminal, bouncing off the edges (label disabled because it
  would be stranded), and `AGENTPET_ROAM=1` wires it through the launch scripts. Four tricks
  added with poses, priorities and labels: hardflip, laser flip, nosegrind, tailslide — 22
  total, all rendering distinct frames in both the procedural and skinned sweeps. The CLI
  test no longer uses PNG byte size as a proxy for content (antialiasing changes compression).
  The bounce math lives in `src/roam.mjs` and `test/roam.test.mjs` covers wall reflection,
  dt clamping and degenerate panes.
  Live: roaming Tony Hawk pane, `kick hardflip` mid-frame differs from the next shot and the
  pane moved across the window between screenshots.
- **2026-10-24 batch 7** — static-humanoid support for the two OBJ game rips the user
  supplied on the Desktop (kept in the gitignored `assets/models/`, never committed):
  `src/model/autorig.mjs` builds an 18-joint humanoid skeleton from the mesh bounds, binds
  every vertex with distance weights, relaxes the T-pose into an A-pose by bending the bind
  mesh (rotating rest bones would be undone by the bind matrices), and generates a skateboard
  mesh bound to a board joint. `--autorig` is opt-in through `loadModel`, `pet model info`,
  `pet shot`/`pet skate` and `AGENTPET_AUTORIG=1` in both launch scripts; the cache key includes
  the flag. OBJ files without `vn` now get generated smooth normals with inward winding
  corrected by an area-weighted outward vote — without it the rips rendered almost black.
  New suite `test/model-autorig.test.mjs` (6 checks) builds a box humanoid in a temp dir.
  Live check: the Tony Hawk OBJ renders on a board and poses limbs in cruise/kickflip.
- **2026-10-24 batch 6** — PNG texture coverage, coordinator only: `src/model/png-decode.mjs`
  now decodes indexed (palette) PNGs at 1/2/4/8-bit with a tRNS alpha table, plus 1/2/4-bit
  grayscale, so palette game textures no longer fall back to flat material colour. 16-bit and
  Adam7 interlace still reject explicitly. New OBJ/PNG check builds the palette and 1-bit gray
  files byte-by-byte in the test (CRC is not verified by the decoder), including a missing-PLTE
  error case.
- **2026-10-24 batch 5** — compatibility pass, coordinator only: `<tristrips>`/`<trifans>`
  parse into triangles with alternating winding (a strip fixture is now part of the DAE test);
  `<instance_node>` clones referenced subtrees, including nested references, with a recursion
  guard; a `<morph>` controller now draws its base geometry (target shapes ignored, warning)
  instead of rendering nothing; BEZIER/CUBICSPLINE samplers degrade to LINEAR with one warning
  per clip instead of leaking an unknown interpolation mode downstream; and `scripts/mcp-pull.mjs` falls back to
  `AGENTPET_MCP_URL`/`AGENTPET_MCP_COMMAND` like `pet mcp list` (env path exercised against the
  in-process HTTP mock, including the no-target usage exit). Review caught one real bug the
  tests had been too weak to show: the fit camera used local mesh bounds, so two instances at
  x=±1 were cropped to a sliver. DAE bounds are now computed from non-skinned meshes with their
  node world transforms applied, and the instance test asserts both offsets. All 10 headless
  suites pass; a live 224 px pane loading the instanced fixture showed both cubes and
  `pet status` reported the model. Note: the DAE loader keeps one indexed corner per primitive
  source entry, so a 6-corner strip is 6 vertices with 12 indices — `modelStats.vertices`
  counts corners, not triangles x3.
- **Saturation: not observed at the 6-agent ceiling.** Three back-to-back batches stayed fast and
  disjoint. The real cost is review: roughly a quarter of worker-written tests needed a fix.
  Keep slices file-disjoint and give exact exports/signatures.

## Open / next
- **OpenCode plugin**: installed at `~/.config/opencode/plugin/agentpet.js` and loading on
  OpenCode 2.0.28. v2 file plugins must default-export `{ id, setup }`; the old function export
  is rejected by the loader (that was the earlier failure). `setup(ctx)` subscribes to
  `ctx.event.subscribe` and handles both v2 envelopes: `message.part.updated` tool parts
  (`running → trick`, `error → bail`, `completed → cruise`) and the durable
  `session.next.tool.called/success/failed` records (`called → tool`, `success → cruise`,
  `failed → bail`). Tool mapping is `read → ollie`, `grep → shuvit`, `edit/write → kickflip`,
  `bash → grind`, `task → treflip`, `webfetch → heelflip`, `todowrite → manual`. It also maps
  `session.error/failed`, `session.next.step.failed` and permission asks to `bail`, and
  `session.idle → getup`.
  Events are written atomically as `{state, ts}`. The legacy v1 hook table is still exported as
  `AgentPetPlugin` for older builds.
  A live model tool call could not be exercised in this session: the free tier answered
  "Free usage limit reached". Load, subscribe, mapping and cleanup are covered by
  `test/plugin-map.mjs`; `AGENTPET_DISABLE=1` disables it and `AGENTPET_EVENTS` retargets it.
  Re-copy the file after editing `plugin/agentpet.js` (OpenCode also hot-reloads it).
- **Two pets**: supported and running — `scripts/pet-pair.sh` puts one process per pane with
  distinct `--id-base` values (1 and 5000) so image ids never collide; each pane measures and
  pins its own cursor, so APC writes never interleave. Each pane reads its own event file
  (`AGENTPET_EVENTS_LEFT` / `AGENTPET_EVENTS_RIGHT`, defaults `/tmp/pet-events-left.json` and
  `/tmp/pet-events.json`), so two agents cannot cross-drive each other. Verified live: a
  left-only `treflip` left the right pane in its ambient `push`; a right-only `grind` left the
  left pane mid-`360 flip`.
- **Real game assets**: the pipeline is done; acquisition is deliberately not automated. The
  linked Models Resource page is Cloudflare-blocked and its rips are copyrighted, so it was not
  scraped. A user-supplied, rights-cleared GLB or DAE (or a model from their own MCP server)
  works today. If a THPS model has no skeleton, `pet model info` shows 0 joints and the renderer
  falls back to rigid root motion; a Blender armature + GLB export is the fix. Mixamo retargeting
  is still a future convenience, not a requirement.
- **MCP**: `pet mcp list` and `scripts/mcp-pull.mjs` are tested against mock stdio/HTTP servers.
  No live third-party MCP endpoint was reachable from this session, so no real asset was pulled.
- **Boss Battle scene**: still deferred.
- Working tree is uncommitted (as before): `pet.mjs`, `src/kitty.mjs`, `src/probe*.mjs` are
  modified; `HANDOFF.md`, `src/kittyMotionVariant.mjs`, `src/place.mjs`, `plugin/`, `scripts/`,
  `src/model/`, `src/mcp/`, `docs/`, `assets/`, `test/`, `shots/` are untracked. Commit only
  when asked. The new `assets/models/.gitignore` keeps local meshes out of any commit.

## Housekeeping (still non-negotiable)
- **At most ONE spawned kitty window at a time**; record its PID. `scripts/pet-stop.sh` does this
  safely by PID + argv check. Never `pkill`.
- **Never kill the user's main kitty** (PID 2201, no CLI args; `kitten __atexit__` /
  `kitten __watch_conf__` belong to it).
- Launch with **`open -na kitty --args …`** so LaunchServices owns the window and it survives
  agent tool cleanup. A `&` inside a SYNC command and BACKGROUND tool processes both die.
- Always `--session none` — `kitty.conf` sets `startup_session …/quad.kitty-session` (2×2 grid).
- Node in fresh kitty shells: **`/Users/test/.local/node/bin/node`**. Do not edit
  `/Users/test/.config/kitty/kitty.conf` or its sessions dir.
- `kitten @ --to unix:SOCK ls|get-text|screenshot` is the oracle; `get-text` sees text only,
  `screenshot` sees pixels.
