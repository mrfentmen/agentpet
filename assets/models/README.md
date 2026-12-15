# Local models

Put user-supplied meshes here (`.glb`, `.gltf` + `.bin`, `.obj` + `.mtl`).

This directory is for **local files only**. It is ignored by git except for this
README and `.gitkeep`, so downloaded or ripped assets cannot be committed by
accident.

Do not add game assets unless you own them or have a licence that allows
redistribution. agentpet ships loaders, not models. See
[`docs/MODELS.md`](../../docs/MODELS.md) for supported formats, Blender
conversion, bone mapping and troubleshooting.

Quick checks:

```sh
pet model info assets/models/your-model.glb
pet shot --model assets/models/your-model.glb --state ollie --out /tmp/model.png
pet skate --model assets/models/your-model.glb

# Static rip? Borrow a skeleton + clips from a rigged humanoid.
pet model info assets/models/your-model.obj --rig-from assets/models/donor.glb
pet skate --model assets/models/your-model.obj --rig-from assets/models/donor.glb
```
