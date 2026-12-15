/**
 * Format detection and the one public loader.
 *
 * The rest of agentpet asks for `loadModel(path)` and gets the normalized
 * contract. A bad file should fail with a message that names the likely fix
 * ("convert FBX to GLB"), not a stack trace from deep inside a parser.
 */

import { readFile, stat } from "node:fs/promises"
import { basename, dirname, extname, join, resolve } from "node:path"
import { isGlb } from "./glb.mjs"
import { loadGltfFile } from "./gltf.mjs"
import { loadDaeFile } from "./dae.mjs"
import { parseMtl, parseObj } from "./obj.mjs"
import { decodeImage } from "./image.mjs"
import { autorigHumanoid } from "./autorig.mjs"
import { bindToDonorRig } from "./rigtransfer.mjs"

function friendly(format) {
  return `unsupported model format ${format ? `".${format}"` : "(no extension)"}; use .glb/.gltf/.dae/.obj, or convert FBX to GLB with Blender (see docs/MODELS.md)`
}

async function loadObjFile(path, { name } = {}) {
  const text = await readFile(path, "utf8")
  const { model, mtllibs } = parseObj(text, {
    name: name || basename(path, extname(path)),
    source: path,
  })
  model.warnings = model.warnings || []

  const materials = new Map()
  for (const lib of mtllibs) {
    try {
      const mtlText = await readFile(join(dirname(path), lib), "utf8")
      for (const [key, value] of parseMtl(mtlText)) materials.set(key, value)
    } catch (e) {
      model.warnings.push(`material library ${lib}: ${e.message}`)
    }
  }

  for (const mat of model.materials) {
    const src = materials.get(mat.name)
    if (!src) continue
    mat.baseColor = [...src.baseColor]
    mat.doubleSided = src.doubleSided
    mat.unlit = src.unlit
    if (src.textureName) {
      try {
        const bytes = await readFile(join(dirname(path), src.textureName.replace(/\\/g, "/")))
        mat.texture = decodeImage(bytes, { name: src.textureName })
      } catch (e) {
        model.warnings.push(`material ${mat.name} texture ${src.textureName}: ${e.message}`)
      }
    }
  }
  return model
}

/**
 * Load any supported model. Extension wins for .gltf/.obj; GLB is sniffed by
 * magic so a misnamed binary still works.
 *
 * `autorig` is opt-in: static meshes (OBJ, unskinned DAE) get a generated
 * humanoid skeleton so the procedural tricks can move their limbs.
 */
export async function loadModel(path, { name, autorig = false, rigFrom = null } = {}) {
  const ext = extname(path).toLowerCase()
  const head = await readFile(path).catch((e) => {
    throw new Error(`cannot read model ${path}: ${e.message}`)
  })
  let model
  if (isGlb(head)) model = await loadGltfFile(path, { name })
  else if (ext === ".glb") throw new Error(`${path}: .glb extension but not a GLB file (bad magic)`)
  else if (ext === ".gltf") model = await loadGltfFile(path, { name })
  else if (ext === ".dae") model = await loadDaeFile(path, { name })
  else if (ext === ".obj") model = await loadObjFile(path, { name })
  else throw new Error(friendly(ext.replace(/^\./, "")))

  if (rigFrom) await transferRig(model, rigFrom)
  else if (autorig) autoRig(model)
  return model
}

/** Bind this static model to another file's skeleton and clips. */
async function transferRig(model, donorPath) {
  if (!Array.isArray(model.warnings)) model.warnings = []
  if (model.skins.length > 0) {
    model.warnings.push("rig transfer skipped: file already has a skeleton")
    return
  }
  try {
    const donor = await loadModel(donorPath)
    bindToDonorRig(model, donor)
  } catch (e) {
    model.warnings.push(`rig transfer: ${e.message}`)
  }
}

function autoRig(model) {
  if (!Array.isArray(model.warnings)) model.warnings = []
  if (model.skins.length > 0) {
    model.warnings.push("auto-rig skipped: file already has a skeleton")
    return
  }
  if (model.nodes.length > 0) {
    model.warnings.push("auto-rig skipped: model has a node hierarchy; export a skinned file instead")
    return
  }
  try {
    autorigHumanoid(model)
  } catch (e) {
    model.warnings.push(`auto-rig: ${e.message}`)
  }
}

const cache = new Map()

/**
 * Process-local model cache. The pet loads once at startup, but `pet model
 * info`-style callers and tests benefit from not re-parsing the same file on
 * every call. The stat key means an edited asset is picked up automatically.
 */
export async function loadModelCached(path, opts = {}) {
  const abs = resolve(path)
  let stamp = "?"
  try {
    const s = await stat(abs)
    stamp = `${s.mtimeMs}:${s.size}`
  } catch {}
  const key = `${abs}:${stamp}:${opts.autorig ? "rig" : "-"}:${opts.rigFrom || "-"}`
  if (cache.has(key)) return cache.get(key)
  const pending = loadModel(abs, opts).then((model) => {
    cache.set(key, model)
    return model
  }).catch((e) => {
    cache.delete(key)
    throw e
  })
  cache.set(key, pending)
  return pending
}

export function clearModelCache() {
  cache.clear()
}
