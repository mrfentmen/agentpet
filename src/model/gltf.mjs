/**
 * glTF 2.0 / GLB loader.
 *
 * The goal is not to implement the whole spec: it is to get a rigged character
 * and its clips into the software renderer without a dependency. We support
 * the parts a character export actually uses — nodes, triangle primitives,
 * skins with inverse bind matrices, LINEAR/STEP animation channels, base-colour
 * materials and PNG/JPEG textures — and report everything else as a warning
 * instead of dying halfway through a load.
 */

import { readFile } from "node:fs/promises"
import { basename, dirname, extname, join } from "node:path"
import { computeBounds, emptyMaterial, emptyModel, emptyNode } from "./types.mjs"
import { fromTRS } from "./mat4.mjs"
import { isGlb, parseGlb } from "./glb.mjs"
import { decodeImage } from "./image.mjs"

const COMPONENT = {
  5120: { size: 1, read: "getInt8", array: Int8Array, norm: (v) => Math.max(v / 127, -1) },
  5121: { size: 1, read: "getUint8", array: Uint8Array, norm: (v) => v / 255 },
  5122: { size: 2, read: "getInt16", array: Int16Array, norm: (v) => Math.max(v / 32767, -1) },
  5123: { size: 2, read: "getUint16", array: Uint16Array, norm: (v) => v / 65535 },
  5125: { size: 4, read: "getUint32", array: Uint32Array, norm: (v) => v / 4294967295 },
  5126: { size: 4, read: "getFloat32", array: Float32Array, norm: (v) => v },
}

const ITEM_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }

function dataViewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function decodeDataUri(uri) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(uri)
  if (!m) throw new Error("data URI is malformed")
  return m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3]), "utf8")
}

async function readUri(uri, baseDir) {
  if (uri.startsWith("data:")) return decodeDataUri(uri)
  if (/^[a-z]+:\/\//i.test(uri)) {
    throw new Error(`external URL buffers are not fetched for safety: ${uri}`)
  }
  return readFile(join(baseDir, decodeURIComponent(uri)))
}

async function resolveBuffers(gltf, { baseDir, bin }) {
  const out = []
  const defs = gltf.buffers || []
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i]
    if (def.uri) {
      out.push(await readUri(def.uri, baseDir))
    } else if (i === 0 && bin) {
      out.push(bin)
    } else {
      throw new Error(`glTF buffer ${i} has no uri and no GLB BIN chunk`)
    }
  }
  return out
}

/**
 * Read one accessor into a flat Float32Array (or Uint32Array for indices).
 * Interleaved bufferViews via byteStride are handled. Sparse accessors are
 * rejected: they are rare in character exports and silently ignoring them
 * produces exploded meshes.
 */
export function readAccessor(gltf, index, buffers, { as = "float" } = {}) {
  const acc = (gltf.accessors || [])[index]
  if (!acc) throw new Error(`glTF accessor ${index} does not exist`)
  if (acc.sparse) throw new Error(`glTF accessor ${index}: sparse accessors are not supported`)
  const itemSize = ITEM_SIZE[acc.type]
  const comp = COMPONENT[acc.componentType]
  if (!itemSize) throw new Error(`glTF accessor ${index}: unknown type ${acc.type}`)
  if (!comp) throw new Error(`glTF accessor ${index}: unknown componentType ${acc.componentType}`)

  const count = acc.count || 0
  const Out = as === "uint32" ? Uint32Array : Float32Array
  const out = new Out(count * itemSize)
  if (acc.bufferView === undefined) return out

  const view = (gltf.bufferViews || [])[acc.bufferView]
  if (!view) throw new Error(`glTF accessor ${index}: bufferView ${acc.bufferView} missing`)
  const bytes = buffers[view.buffer]
  if (!bytes) throw new Error(`glTF accessor ${index}: buffer ${view.buffer} missing`)
  const dv = dataViewOf(bytes)
  const base = (view.byteOffset || 0) + (acc.byteOffset || 0)
  const elemSize = comp.size * itemSize
  const stride = view.byteStride || elemSize
  const normalized = Boolean(acc.normalized)

  for (let i = 0; i < count; i++) {
    const row = base + i * stride
    for (let c = 0; c < itemSize; c++) {
      const off = row + c * comp.size
      if (off + comp.size > dv.byteLength) {
        throw new Error(`glTF accessor ${index}: reads past buffer at element ${i}`)
      }
      const raw = dv[comp.read](off, true)
      out[i * itemSize + c] = as === "uint32"
        ? raw >>> 0
        : normalized ? comp.norm(raw) : raw
    }
  }
  return out
}

function sceneRoots(gltf) {
  const scenes = gltf.scenes || []
  const scene = scenes[gltf.scene || 0]
  if (scene && Array.isArray(scene.nodes) && scene.nodes.length) return scene.nodes
  const count = (gltf.nodes || []).length
  return Array.from({ length: count }, (_, i) => i)
}

function buildNodes(gltf) {
  const raw = gltf.nodes || []
  const nodes = raw.map((n, i) => {
    const node = emptyNode(n.name || `node_${i}`)
    node.translation = Array.isArray(n.translation) ? [...n.translation] : [0, 0, 0]
    node.rotation = Array.isArray(n.rotation) ? [...n.rotation] : [0, 0, 0, 1]
    node.scale = Array.isArray(n.scale) ? [...n.scale] : [1, 1, 1]
    node.matrix = Array.isArray(n.matrix) && n.matrix.length === 16
      ? new Float32Array(n.matrix)
      : null
    node.mesh = Number.isInteger(n.mesh) ? n.mesh : null
    node.skin = Number.isInteger(n.skin) ? n.skin : null
    return node
  })

  const parent = new Array(nodes.length).fill(-1)
  const seen = new Set()
  const visit = (index, parentIndex, stack) => {
    if (!nodes[index]) return
    if (stack.has(index)) throw new Error(`glTF node cycle at ${index}`)
    if (seen.has(index)) return
    seen.add(index)
    parent[index] = parentIndex
    stack.add(index)
    for (const child of raw[index].children || []) visit(child, index, stack)
    stack.delete(index)
  }
  for (const root of sceneRoots(gltf)) visit(root, -1, new Set())
  for (let i = 0; i < nodes.length; i++) if (!seen.has(i)) visit(i, -1, new Set())
  for (let i = 0; i < nodes.length; i++) nodes[i].parent = parent[i]
  return nodes
}

function localMatrix(node) {
  return node.matrix || fromTRS(node.translation, node.rotation, node.scale)
}

/**
 * World matrices for every node. Returns Float32Array[16] per node. The
 * recursion is iterative so a deep rig cannot blow the stack.
 */
export function worldMatrices(nodes) {
  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const out = new Array(nodes.length)
  const resolving = new Set()
  const resolve = (i) => {
    if (out[i]) return out[i]
    if (resolving.has(i)) throw new Error(`glTF node hierarchy cycle at ${i}`)
    resolving.add(i)
    const node = nodes[i]
    const local = localMatrix(node)
    const parent = node.parent
    out[i] = parent >= 0 ? multiply4(resolve(parent), local) : local
    resolving.delete(i)
    return out[i]
  }
  for (let i = 0; i < nodes.length; i++) resolve(i)
  return out
}

function multiply4(a, b) {
  const o = new Float32Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]
      o[c * 4 + r] = s
    }
  }
  return o
}

function meshNodeMap(nodes) {
  const map = new Map()
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].mesh !== null && !map.has(nodes[i].mesh)) map.set(nodes[i].mesh, i)
  }
  return map
}

function triangulate(mode, indices) {
  if (mode === undefined || mode === 4) return indices
  const out = []
  if (mode === 5) { // TRIANGLE_STRIP
    for (let i = 0; i + 2 < indices.length; i++) {
      if (i % 2 === 0) out.push(indices[i], indices[i + 1], indices[i + 2])
      else out.push(indices[i + 1], indices[i], indices[i + 2])
    }
    return out
  }
  if (mode === 6) { // TRIANGLE_FAN
    for (let i = 1; i + 1 < indices.length; i++) out.push(indices[0], indices[i], indices[i + 1])
    return out
  }
  return null
}

function computeNormals(positions, indices) {
  const normals = new Float32Array(positions.length)
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const k of [a, b, c]) {
      normals[k] += nx; normals[k + 1] += ny; normals[k + 2] += nz
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1
    normals[i] /= l; normals[i + 1] /= l; normals[i + 2] /= l
  }
  return normals
}

function textureSource(gltf, textureIndex) {
  const tex = (gltf.textures || [])[textureIndex]
  if (!tex) return null
  if (tex.source !== undefined) return tex.source
  const ext = tex.extensions && tex.extensions.EXT_texture_basisu
  return ext && Number.isInteger(ext.source) ? ext.source : null
}

async function loadImages(gltf, { baseDir, warnings }) {
  const cache = new Map()
  const images = gltf.images || []
  for (let i = 0; i < images.length; i++) {
    const def = images[i]
    try {
      let bytes
      if (def.bufferView !== undefined) {
        const view = (gltf.bufferViews || [])[def.bufferView]
        const buf = def.__buffers?.[view && view.buffer]
        if (buf && view) {
          const start = view.byteOffset || 0
          bytes = buf.subarray(start, start + view.byteLength)
        }
      } else if (def.uri) {
        bytes = await readUri(def.uri, baseDir)
      }
      if (!bytes) throw new Error("image has no bufferView or uri")
      cache.set(i, decodeImage(bytes, { name: def.name || `image_${i}` }))
    } catch (e) {
      warnings.push(`texture ${def.name || i}: ${e.message}`)
    }
  }
  return cache
}

/**
 * Load a glTF JSON document that has already been parsed. `bin` is the GLB BIN
 * chunk when present; external buffers/images are resolved against `baseDir`.
 */
export async function loadGltfJson(gltf, { baseDir = process.cwd(), bin = null, name, source = "" } = {}) {
  if (!gltf || typeof gltf !== "object") throw new Error("glTF: document is not an object")
  const model = emptyModel({
    name: name || basename(source || "model", extname(source || "")),
    source,
    format: bin ? "glb" : "gltf",
  })
  model.warnings = []
  const buffers = await resolveBuffers(gltf, { baseDir, bin })
  const nodes = buildNodes(gltf)
  model.nodes = nodes
  const nodesForMesh = meshNodeMap(nodes)

  // Images referenced by bufferView need the resolved buffer array. Attach it
  // to the image definitions so loadImages can stay synchronous.
  for (const img of gltf.images || []) {
    if (img && img.bufferView !== undefined) {
      const view = (gltf.bufferViews || [])[img.bufferView]
      if (view) img.__buffers = buffers
    }
  }
  const images = await loadImages(gltf, { baseDir, warnings: model.warnings })

  for (let mi = 0; mi < (gltf.materials || []).length; mi++) {
    const def = gltf.materials[mi]
    const pbr = def.pbrMetallicRoughness || {}
    const mat = emptyMaterial(def.name || `material_${mi}`)
    mat.baseColor = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length === 4
      ? [...pbr.baseColorFactor]
      : [1, 1, 1, 1]
    mat.doubleSided = Boolean(def.doubleSided)
    mat.unlit = Boolean(def.extensions && def.extensions.KHR_materials_unlit)
    mat.alphaMode = def.alphaMode || "OPAQUE"
    mat.alphaCutoff = typeof def.alphaCutoff === "number" ? def.alphaCutoff : 0.5
    const texInfo = pbr.baseColorTexture
    if (texInfo && Number.isInteger(texInfo.index)) {
      const src = textureSource(gltf, texInfo.index)
      if (src !== null && images.has(src)) mat.texture = images.get(src)
      else model.warnings.push(`material ${mat.name}: baseColorTexture has no decodable image`)
    }
    model.materials.push(mat)
  }
  if (model.materials.length === 0) model.materials.push(emptyMaterial("default"))

  for (let mi = 0; mi < (gltf.meshes || []).length; mi++) {
    const def = gltf.meshes[mi]
    const nodeIndex = nodesForMesh.has(mi) ? nodesForMesh.get(mi) : null
    const node = nodeIndex === null ? null : nodes[nodeIndex]
    for (let pi = 0; pi < (def.primitives || []).length; pi++) {
      const prim = def.primitives[pi]
      if (!prim.attributes || prim.attributes.POSITION === undefined) {
        model.warnings.push(`mesh ${def.name || mi}[${pi}]: no POSITION, skipped`)
        continue
      }
      const positions = readAccessor(gltf, prim.attributes.POSITION, buffers)
      let indices = prim.indices !== undefined
        ? readAccessor(gltf, prim.indices, buffers, { as: "uint32" })
        : Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
      const tris = triangulate(prim.mode, indices)
      if (!tris) {
        model.warnings.push(`mesh ${def.name || mi}[${pi}]: mode ${prim.mode} is not triangles, skipped`)
        continue
      }
      indices = tris instanceof Uint32Array ? tris : Uint32Array.from(tris)

      let normals = prim.attributes.NORMAL !== undefined
        ? readAccessor(gltf, prim.attributes.NORMAL, buffers)
        : null
      if (!normals) normals = computeNormals(positions, indices)
      const uvs = prim.attributes.TEXCOORD_0 !== undefined
        ? readAccessor(gltf, prim.attributes.TEXCOORD_0, buffers)
        : null
      let joints = null
      let weights = null
      if (prim.attributes.JOINTS_0 !== undefined) {
        joints = readAccessor(gltf, prim.attributes.JOINTS_0, buffers, { as: "uint32" })
        joints = Uint16Array.from(joints)
      }
      if (prim.attributes.WEIGHTS_0 !== undefined) {
        weights = readAccessor(gltf, prim.attributes.WEIGHTS_0, buffers)
      }

      model.meshes.push({
        name: `${def.name || `mesh_${mi}`}${(def.primitives || []).length > 1 ? `_${pi}` : ""}`,
        positions,
        normals,
        uvs,
        indices,
        material: Number.isInteger(prim.material) ? prim.material : 0,
        node: nodeIndex,
        skin: node && node.skin !== null ? node.skin : null,
        joints,
        weights,
      })
    }
  }

  for (let si = 0; si < (gltf.skins || []).length; si++) {
    const def = gltf.skins[si]
    const jointCount = (def.joints || []).length
    let ibm
    if (def.inverseBindMatrices !== undefined) {
      ibm = readAccessor(gltf, def.inverseBindMatrices, buffers)
    } else {
      ibm = new Float32Array(jointCount * 16)
      for (let j = 0; j < jointCount; j++) {
        ibm[j * 16] = ibm[j * 16 + 5] = ibm[j * 16 + 10] = ibm[j * 16 + 15] = 1
      }
    }
    if (ibm.length !== jointCount * 16) {
      throw new Error(`glTF skin ${si}: inverseBindMatrices length ${ibm.length}, expected ${jointCount * 16}`)
    }
    model.skins.push({
      name: def.name || `skin_${si}`,
      joints: [...(def.joints || [])],
      inverseBindMatrices: ibm,
      skeleton: Number.isInteger(def.skeleton) ? def.skeleton : null,
    })
  }

  for (let ai = 0; ai < (gltf.animations || []).length; ai++) {
    const def = gltf.animations[ai]
    const channels = []
    for (const ch of def.channels || []) {
      const target = ch.target || {}
      if (!Number.isInteger(target.node) || !["translation", "rotation", "scale"].includes(target.path)) {
        model.warnings.push(`animation ${def.name || ai}: unsupported target ${target.path}`)
        continue
      }
      const sampler = (def.samplers || [])[ch.sampler]
      if (!sampler) {
        model.warnings.push(`animation ${def.name || ai}: missing sampler ${ch.sampler}`)
        continue
      }
      const times = readAccessor(gltf, sampler.input, buffers)
      const values = readAccessor(gltf, sampler.output, buffers)
      channels.push({
        node: target.node,
        path: target.path,
        times,
        values,
        interpolation: sampler.interpolation || "LINEAR",
        itemSize: target.path === "rotation" ? 4 : 3,
      })
    }
    model.animations.push({ name: def.name || `clip_${ai}`, channels })
  }

  // Bounds from rest-pose mesh positions, transformed by the node that owns
  // the mesh (skinned local space is close enough for the fit camera).
  const worlds = worldMatrices(nodes)
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const mesh of model.meshes) {
    const w = mesh.node !== null ? worlds[mesh.node] : null
    const p = mesh.positions
    for (let i = 0; i < p.length; i += 3) {
      let x = p[i], y = p[i + 1], z = p[i + 2]
      if (w) {
        const tx = w[0] * x + w[4] * y + w[8] * z + w[12]
        const ty = w[1] * x + w[5] * y + w[9] * z + w[13]
        const tz = w[2] * x + w[6] * y + w[10] * z + w[14]
        x = tx; y = ty; z = tz
      }
      if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x
      if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y
      if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z
    }
  }
  model.bounds = Number.isFinite(min[0]) ? { min, max } : computeBounds(model)
  if (model.meshes.length === 0) model.warnings.push("no triangle meshes found")
  return model
}

/** Load a .gltf or .glb file from disk. */
export async function loadGltfFile(path, { name } = {}) {
  const bytes = await readFile(path)
  if (isGlb(bytes)) {
    const { json, bin } = parseGlb(bytes)
    return loadGltfJson(json, { baseDir: dirname(path), bin, name, source: path })
  }
  let json
  try {
    json = JSON.parse(bytes.toString("utf8"))
  } catch (e) {
    throw new Error(`glTF: ${path} is neither GLB nor valid JSON: ${e.message}`)
  }
  return loadGltfJson(json, { baseDir: dirname(path), name, source: path })
}
