# Real models in agentpet

The default pet is built from shaded boxes in `src/skater.mjs`; it has no
external assets and always works. This pipeline is for putting a real mesh
(with a skeleton, ideally) behind the same trick state machine.

**This repo ships no game models.** It only ships loaders and a synthetic test
fixture. You are responsible for the rights to anything in `assets/models/`.

## Why a rig matters

A static mesh can slide, spin and jump as one rigid object. It cannot ollie,
kick a board, bend its knees or throw its arms out. Those poses come from a
skeleton: a tree of bones with a rest pose, plus per-vertex joint indices and
weights. If a model has no skeleton, agentpet can still animate the whole mesh
and a separate board node, but it will look like a statue on a skateboard.

Preferred input is therefore **glTF 2.0 / GLB with a skinned mesh**. A glTF
animation clip is a bonus, not a requirement: the trick renderer can drive
humanoid bones procedurally when clips are missing.

## Formats

| Format | Status | Notes |
| --- | --- | --- |
| `.glb` | preferred | Binary glTF. Skins, joints, inverse bind matrices, animation clips, embedded PNG textures. |
| `.gltf` + `.bin` | supported | External buffers and images are resolved relative to the `.gltf` file. Keep the folder together. |
| `.obj` + `.mtl` | supported | Static geometry, groups, materials and base colours. No skeleton; `--autorig` generates one for a T-posed humanoid. |
| `.dae` (COLLADA) | supported | XML geometry (`triangles`/`polylist`/`polygons`/`tristrips`/`trifans`), visual-scene and `instance_node` nodes, materials/effects/images, skin controllers and animation channels. Common on model archives. |
| `.fbx` | convert first | Use Blender and export GLB. |
| `.blend` | not loaded | Export GLB. |
| N64/PS2/proprietary game files | not loaded | Convert them with a format-specific tool first, then import the result. |

COLLADA `Y_UP` and `Z_UP` are both accepted; `Z_UP` is rotated into the terminal
camera automatically.

Textures: PNG is decoded in-process, including indexed (palette) PNGs at
1/2/4/8-bit with tRNS transparency and 1/2/4/8-bit grayscale. 16-bit samples and
Adam7-interlaced PNGs are rejected. JPEG textures are converted through macOS
`sips` when available; otherwise the material's base colour is used. Textures are
sampled per pixel by the software rasterizer, so a 4K texture costs more than a
512 px one; downscale in Blender before exporting if the pet feels heavy.

Not supported yet: morph targets, sparse glTF accessors, Draco/meshopt
compression, KHR material extensions beyond base colour, and animation clips
that rely on constraints or IK. A COLLADA `<morph>` controller still renders
its base geometry (the target shapes are ignored, with a warning); bezier and
CUBICSPLINE tangents are not reproduced, so those keys are sampled linearly. A
recursive `<instance_node>` is skipped with a warning instead of recursing
forever. For anything above, a Blender GLB export is the reliable path; export
a plain, baked GLB if a model uses them.

## Where files go

```
assets/models/
  my-skater.glb
  my-skater.rig.json     # optional bone-name overrides
  my-board.obj
```

`assets/models/` is ignored by git except for its README and `.gitkeep`, so a
local model cannot accidentally be committed. Do not force-add ripped game
assets.

## Legal / asset policy

- The repository does not bundle, mirror or download game assets.
- Only use models you created, licensed, or otherwise have the right to use.
- Ripped assets from game-asset sites are copyrighted by their owners. A
  format loader is not permission to redistribute them.
- The Models Resource pages linked from chat are behind Cloudflare and return
  HTTP 403 to scripts. That URL is a website, not an MCP endpoint. Do not treat
  a successful page fetch as a licence.
- If you have your own MCP server that exposes assets you own, agentpet can
  list and read its resources; pulling is opt-in and writes only to the local
  asset directory.

## Converting FBX or a problematic DAE with Blender

1. Open Blender and import the file (`File > Import > Collada` or `FBX`). Use
   this when the DAE has instance nodes or a controller the loader reports as
   unsupported.
2. Check the armature: the mesh should be parented to it and have an Armature
   modifier. Apply scale (`Object > Apply > Scale`) before exporting.
3. Select the armature and mesh, then `File > Export > glTF 2.0 (.glb)`.
4. In the exporter enable **Skinned Mesh**, **Apply Modifiers** and, if the
   model has one, **Animation**. Disable Draco compression.
5. Put the `.glb` in `assets/models/` and inspect it with `pet model info`.

A quick command-line equivalent, once Blender is on `PATH`:

```sh
blender --background --python-expr "
import bpy
bpy.ops.import_scene.fbx(filepath='/path/to/model.fbx')
bpy.ops.export_scene.gltf(filepath='/path/to/model.glb', export_format='GLB',
                          export_skins=True, export_animations=True,
                          export_apply=True, export_draco_mesh_compression_enable=False)
"
```

The launch scripts accept the same model without editing them:

```sh
AGENTPET_MODEL=assets/models/my-skater.glb sh scripts/pet-window.sh
AGENTPET_MODEL=... AGENTPET_RIG=... AGENTPET_CLIP=ollie AGENTPET_YAW=90 sh scripts/pet-pair.sh
```

## Inspecting a model

```sh
pet model info assets/models/my-skater.glb
```

The report lists format, mesh/vertex/triangle counts, materials and textures,
nodes, skins and joint counts, animation clips, and bounds. Use it before
blaming the renderer: zero joints means the file exported as a statue, and a
huge bounds box usually means unapplied scale.

## Bones, naming and `--rig`

Procedural tricks need to find the hips, spine, head, upper arms, forearms,
thighs, shins and feet. Loaders use a case-insensitive heuristic over common
names (`Hips`, `pelvis`, `mixamorig:LeftArm`, `upper_arm.L`, `thigh_R`, and so
on). The match is reported by `pet model info`.

If the model uses unusual names, supply an override:

```json
{
  "hips": "Root_M",
  "spine": "Spine_01",
  "chest": "Spine_02",
  "head": "Head",
  "upperArmL": "L_Clavicle_Arm",
  "upperArmR": "R_Clavicle_Arm",
  "thighL": "L_Thigh",
  "thighR": "R_Thigh",
  "shinL": "L_Calf",
  "shinR": "R_Calf",
  "footL": "L_Foot",
  "footR": "R_Foot",
  "board": "Deck"
}
```

Then run with `--rig assets/models/my-skater.rig.json`. Keys are semantic
names; values are exact node names from the GLB. A missing key simply leaves
that bone in its rest pose.

Bone local axes differ between rigs. If a limb bends sideways instead of
forward, the rig file can add `"axes": { "thighL": "z" }` style overrides
(`x`, `y` or `z` is the flexion axis). Start with the defaults and only override
what looks wrong.

## Animation clips

If the GLB has clips, the renderer prefers a clip whose name matches the state
(`ollie`, `kickflip`, `bail`, `idle`, `push`, ...). Otherwise it samples the
first clip as an idle loop and layers the procedural trick pose on top when it
can. Use `pet model info` to see clip names, then:

```sh
pet skate --model assets/models/my-skater.glb --clip ollie
pet skate --model assets/models/my-skater.glb --no-clips
```

`--no-clips` forces the procedural skeleton. Clips that contain root motion can
make the pet drift; bake root motion out in Blender or use `--no-clips`.

## Auto-rigging a static model

OBJ has no skeleton, so such a character loads as a T-posed statue and tricks
move the whole mesh. For a humanoid you can ask for a generated skeleton:

```sh
pet model info assets/models/character.obj --autorig
pet skate --model assets/models/character.obj --autorig
pet shot --model assets/models/character.obj --autorig --state kickflip --out /tmp/rig.png
```

`AGENTPET_AUTORIG=1 sh scripts/pet-window.sh` does the same for the launch
script. The generator assumes a Y-up character standing in a T-pose with the
feet at the bottom of the bounds. It creates 18 joints (hips, spine, chest,
neck, head, two arms with forearms and hands, two legs with shins and feet, and
a board joint), weights every vertex by distance to those bones, relaxes the
arms into an A-pose and adds a simple skateboard mesh bound to the board joint.
The bones use the names the semantic matcher already knows, so the normal trick
layer drives them.

This is a convenience for display, not a replacement for an authored rig: there
are no fingers or face bones, and weights are a smooth approximation, so a
shoulder can stretch on extreme poses. If the result looks wrong, import the
model in Blender, add an armature and export GLB — that is always the better
result. Auto-rig is refused (with a warning) when the file already has a
skeleton or a node hierarchy, because it only knows how to bind meshes that are
already in model space.

OBJ files without `vn` normals get generated smooth normals, and a mesh whose
winding faces inward is flipped based on where its faces point relative to the
model centre, so the character is not lit as a dark silhouette.

## Borrowing a skeleton and clips (`--rig-from`)

If the character you want is a static rip but you have a rigged humanoid GLB
(a downloaded base character, a Mixamo export, anything with a skeleton), you
can bind the static mesh to that file's bones instead of generating an
armature:

```sh
pet model info assets/models/tony.obj --rig-from assets/models/donor.glb
pet skate --model assets/models/tony.obj --rig-from assets/models/donor.glb
AGENTPET_MODEL=assets/models/tony.obj AGENTPET_RIG_FROM=assets/models/donor.glb \
  sh scripts/pet-window.sh
```

The target keeps its own geometry, UVs, materials and textures. From the donor
it takes:

- the joint hierarchy and names, so the semantic bone matcher works as usual;
- joints rescaled and translated into the target's bounds (donor proportions
  are not the target's, so a height fit is applied);
- animation clips, with rotation keys converted to rest-relative deltas. Each
  channel is retargeted onto the bound node, so the motion still means the same
  thing on a skeleton whose rest pose differs.

Translation and scale channels are dropped, because copying the donor's bone
lengths would tear the target apart; a warning records how many were dropped.
Weights are distance-based (four influences per vertex, normalized), so this is
an approximation of proper weight painting — better than `--autorig` because
the joint positions and clips are authored, but sleeves and shoulders can still
stretch on extreme poses. For final quality, skin it in Blender.

Rules and limits:

- The target must be a bone-free static mesh (OBJ, or an unskinned GLB/DAE).
  A file that already has a skeleton is left untouched, with a warning.
- `--rig-from` wins over `--autorig`; use one or the other.
- A donor with no skins, unreadable files or zero-height bounds does not abort
  the load: the target is left static and the reason appears as a warning.
- Only the donor's first skin is used, and its skeleton is flattened to the
  joint list (helper/control bones are not bound).
- Donor axes are not reinterpreted: a Z-up donor should be exported Y-up in
  Blender first, as with any other input.

`pet models` marks every file as either `<n> joints[, <n> clips]` or `static`,
which is the quick way to find a usable donor in `assets/models/`.

## Troubleshooting

**No pixels at all**
Run `pet shot --model FILE --state ollie --out /tmp/model.png` and open the
PNG. If the still is empty, run `pet model info FILE`; a model with zero
vertices or a bounds box of zero size is the usual cause. Then check that the
`pet skate` window is in a kitty pane with graphics support.

**A T-pose that never moves**
The file has no skin or the bone heuristic matched nothing. `pet model info`
shows joint count and matched bones. Add a `--rig` file. A static OBJ humanoid
can get a generated skeleton with `--autorig`, or borrow a real one from another
file with `--rig-from donor.glb`; other static meshes can only be moved
rigidly. For COLLADA, check that the visible node uses
`<instance_controller>` (not only `<instance_geometry>`) and that the controller
is a `<skin>` (a `<morph>` draws its base shape but does not deform).

**Wrong scale**
`pet model info` prints bounds. The renderer fits the largest dimension into
the pet box, so a 100-metre model is not fatal, but a model exported in
centimetres often has a tiny board relative to the body. Apply scale in Blender
before exporting.

**Facing the wrong way**
The terminal camera is a side view. Add `--model-yaw 90` (or `-90`, `180`) to
`pet skate`/`pet shot`; the loader does not guess facing from bounds.

**Textures missing**
Check that the GLB embeds images or that the `.gltf`, `.bin` and texture folder
stay together. JPEG needs `sips` on macOS; otherwise agentpet falls back to the
material colour. Draco-compressed files are not supported.

**The asset site returns 403**
That is Cloudflare bot protection, not an agentpet error. The URL from chat is a
web page, not an MCP endpoint. agentpet will not bypass it. Download manually
only if you have the rights, or use your own MCP server with assets you own:

```sh
pet mcp list --url http://127.0.0.1:8787/mcp
scripts/mcp-pull.mjs --url http://127.0.0.1:8787/mcp --match my-skater
```

Both commands also read `AGENTPET_MCP_URL` and `AGENTPET_MCP_COMMAND`, so an
export lets you drop the flags:

```sh
export AGENTPET_MCP_URL=http://127.0.0.1:8787/mcp
scripts/mcp-pull.mjs --match my-skater
```

`scripts/mcp-pull.mjs` is opt-in and never ships assets.
