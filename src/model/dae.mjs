/**
 * COLLADA (.dae) loader.
 *
 * COLLADA is the most common interchange format on game-model archives, and it
 * is XML: geometry sources, a visual-scene node tree, controllers (skins) and
 * materials spread across several libraries. This loader follows the parts a
 * character export uses and reports the rest as warnings. It is intentionally
 * forgiving: one broken texture or unsupported primitive must not discard a
 * model that is otherwise renderable.
 */

import { readFile } from "node:fs/promises"
import { basename, dirname, extname } from "node:path"
import { computeBounds, emptyMaterial, emptyModel, emptyNode } from "./types.mjs"
import {
  identity, fromTRS, multiply, quatFromAxisAngle, scaling, translation, decompose,
  transformDirection, transformPoint,
} from "./mat4.mjs"
import { child, children, attr, textOf, findAll, indexById, localName, parseXml } from "./xml.mjs"
import { parseGeometry, parseSource } from "./dae/geometry.mjs"
import { materialIdFromUrl, parseDaeMaterials } from "./dae/material.mjs"

const FLOAT_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g

function numbers(text) {
  const m = String(text || "").match(FLOAT_RE)
  return m ? m.map(Number) : []
}

function stripUrl(url) {
  return materialIdFromUrl(url)
}

function matrixFromText(text) {
  const a = numbers(text)
  return a.length >= 16 ? Float32Array.from(a.slice(0, 16)) : null
}

function localMatrixFor(node) {
  const explicit = child(node, "matrix")
  if (explicit) {
    const m = matrixFromText(textOf(explicit))
    if (m) return m
  }
  let out = identity()
  for (const t of node.children) {
    const name = localName(t.name)
    if (name === "translate") {
      const v = numbers(textOf(t))
      if (v.length >= 3) out = multiply(out, translation(v[0], v[1], v[2]))
    } else if (name === "rotate") {
      const v = numbers(textOf(t))
      if (v.length >= 4) {
        const axis = [v[0], v[1], v[2]]
        if (Math.hypot(...axis) > 1e-9) {
          out = multiply(out, fromTRS([0, 0, 0], quatFromAxisAngle(axis, v[3] * Math.PI / 180), [1, 1, 1]))
        }
      }
    } else if (name === "scale") {
      const v = numbers(textOf(t))
      if (v.length >= 3) out = multiply(out, scaling(v[0], v[1], v[2]))
    }
  }
  return out
}

function sourceIdOf(input) {
  return input ? stripUrl(attr(input, "source")) : null
}

function bindingMap(instance) {
  const out = new Map()
  const bind = child(instance, "bind_material")
  const common = bind ? child(bind, "technique_common") : null
  if (!common) return out
  for (const im of children(common, "instance_material")) {
    const symbol = attr(im, "symbol")
    const target = stripUrl(attr(im, "target"))
    if (symbol && target) out.set(symbol, target)
  }
  return out
}

function inputBySemantic(parent, semantic) {
  for (const input of parent ? children(parent, "input") : []) {
    if (attr(input, "semantic") === semantic) return input
  }
  return null
}

function topFour(pairs) {
  pairs.sort((a, b) => b.weight - a.weight)
  const out = pairs.slice(0, 4)
  while (out.length < 4) out.push({ joint: 0, weight: 0 })
  return out
}

/**
 * Load a DAE document. `baseDir` is used for relative texture paths.
 */
export async function loadDaeText(text, { baseDir = process.cwd(), name, source = "" } = {}) {
  const root = parseXml(text)
  if (localName(root.name) !== "COLLADA") throw new Error(`DAE: root is <${root.name}>, expected <COLLADA>`)
  const model = emptyModel({
    name: name || basename(source || "model", extname(source || "")),
    source,
    format: "dae",
  })
  model.warnings = []
  const byId = indexById(root)
  const asset = child(root, "asset")
  const up = child(asset, "up_axis")
  model.upAxis = up && textOf(up).toUpperCase() === "Z_UP" ? "Z_UP" : "Y_UP"

  // Materials first: instances bind symbols to these ids.
  const materialMap = await parseDaeMaterials(root, { baseDir })
  const materialIndexById = new Map()
  for (const [id, mat] of materialMap) {
    materialIndexById.set(id, model.materials.length)
    model.materials.push(mat)
  }
  if (model.materials.length === 0) model.materials.push(emptyMaterial("default"))

  const geometryCache = new Map()
  const geometryFor = (id) => {
    if (geometryCache.has(id)) return geometryCache.get(id)
    const node = byId.get(id)
    let geom = null
    if (node && localName(node.name) === "geometry") {
      try {
        geom = parseGeometry(node)
      } catch (e) {
        model.warnings.push(`geometry ${id}: ${e.message}`)
      }
    } else if (node) {
      model.warnings.push(`geometry ${id}: #${id} is a ${localName(node.name)}, not a geometry`)
    }
    geometryCache.set(id, geom)
    return geom
  }

  // ---- nodes -------------------------------------------------------------
  const scene = child(root, "scene")
  const sceneRef = scene ? child(scene, "instance_visual_scene") : null
  const sceneId = sceneRef ? stripUrl(attr(sceneRef, "url")) : null
  const visual = sceneId ? byId.get(sceneId) : findAll(root, "visual_scene")[0]
  const roots = visual ? children(visual, "node") : []

  const nodes = []
  const visits = []
  const bySid = new Map()
  const byNodeId = new Map()
  const walk = (xmlNode, parent, stack = []) => {
    const rec = emptyNode(attr(xmlNode, "name") || attr(xmlNode, "id") || attr(xmlNode, "sid") || "node")
    rec.parent = parent
    const trs = decompose(localMatrixFor(xmlNode))
    rec.translation = trs.translation
    rec.rotation = trs.rotation
    rec.scale = trs.scale
    rec.matrix = null
    const index = nodes.length
    nodes.push(rec)
    // Every record, including instance clones, needs its instances visited and
    // its own id/sid registered. Authored ids win over clones so animation and
    // skin lookups stay on the node the file actually defines.
    visits.push([xmlNode, index])
    const id = attr(xmlNode, "id")
    const sid = attr(xmlNode, "sid")
    if (id && !byNodeId.has(id)) byNodeId.set(id, index)
    if (sid && !bySid.has(sid)) bySid.set(sid, index)
    for (const c of children(xmlNode, "node")) walk(c, index, stack)
    for (const inst of children(xmlNode, "instance_node")) {
      const ref = stripUrl(attr(inst, "url"))
      const target = ref ? byId.get(ref) : null
      if (!target || localName(target.name) !== "node") {
        model.warnings.push(`instance_node ${ref || "(missing url)"}: node not found`)
        continue
      }
      if (stack.includes(ref)) {
        model.warnings.push(`instance_node ${ref}: recursive instance skipped`)
        continue
      }
      walk(target, index, [...stack, ref])
    }
  }
  for (const node of roots) walk(node, -1)

  const ensureNode = (id) => {
    if (bySid.has(id)) return bySid.get(id)
    if (byNodeId.has(id)) return byNodeId.get(id)
    const rec = emptyNode(id)
    rec.matrix = identity()
    const index = nodes.length
    nodes.push(rec)
    bySid.set(id, index)
    return index
  }

  const materialFor = (symbol, bindings) => {
    const id = bindings.get(symbol) || symbol
    if (materialIndexById.has(id)) return materialIndexById.get(id)
    if (materialIndexById.has(symbol)) return materialIndexById.get(symbol)
    return 0
  }

  const pushPrimitiveMesh = ({ geom, prim, nodeIndex, bindings, skinIndex = null, joints = null, weights = null, bindShape = null }) => {
    let positions = prim.positions
    let normals = prim.normals
    if (bindShape) {
      positions = new Float32Array(prim.positions.length)
      for (let i = 0; i < prim.positions.length; i += 3) {
        const p = transformPoint(bindShape, [prim.positions[i], prim.positions[i + 1], prim.positions[i + 2]])
        positions[i] = p[0]; positions[i + 1] = p[1]; positions[i + 2] = p[2]
      }
      if (normals) {
        normals = new Float32Array(prim.normals.length)
        for (let i = 0; i < prim.normals.length; i += 3) {
          const n = transformDirection(bindShape, [prim.normals[i], prim.normals[i + 1], prim.normals[i + 2]])
          const l = Math.hypot(...n) || 1
          normals[i] = n[0] / l; normals[i + 1] = n[1] / l; normals[i + 2] = n[2] / l
        }
      }
    }
    model.meshes.push({
      name: `${geom.name || geom.id || "mesh"}_${model.meshes.length}`,
      positions,
      normals,
      uvs: prim.uvs,
      indices: prim.indices,
      material: materialFor(prim.materialSymbol, bindings),
      node: nodeIndex,
      skin: skinIndex,
      joints,
      weights,
    })
  }

  const addGeometryInstance = (instance, nodeIndex) => {
    const id = stripUrl(attr(instance, "url"))
    const geom = id ? geometryFor(id) : null
    if (!geom) {
      model.warnings.push(`instance_geometry ${id || "(missing url)"}: geometry not found`)
      return
    }
    const bindings = bindingMap(instance)
    for (const prim of geom.primitives) {
      pushPrimitiveMesh({ geom, prim, nodeIndex, bindings })
    }
  }

  const addControllerInstance = (instance, nodeIndex) => {
    const id = stripUrl(attr(instance, "url"))
    const controller = id ? byId.get(id) : null
    if (!controller) {
      model.warnings.push(`instance_controller ${id || "(missing url)"}: controller not found`)
      return
    }
    const skin = child(controller, "skin")
    if (!skin) {
      // A <morph> controller still has a base geometry. Drawing that is better
      // than dropping the character; the target shapes are simply ignored.
      const morph = child(controller, "morph")
      if (morph) {
        const morphGeomId = stripUrl(attr(morph, "source"))
        const morphGeom = morphGeomId ? geometryFor(morphGeomId) : null
        if (!morphGeom) {
          model.warnings.push(`controller ${id}: morph source geometry ${morphGeomId || "(missing url)"} not found`)
          return
        }
        model.warnings.push(`controller ${id}: morph targets ignored, drawing the base geometry`)
        const morphBindings = bindingMap(instance)
        for (const prim of morphGeom.primitives) {
          pushPrimitiveMesh({ geom: morphGeom, prim, nodeIndex, bindings: morphBindings })
        }
        return
      }
      model.warnings.push(`controller ${id}: only <skin> and <morph> controllers are supported`)
      return
    }
    const geomId = stripUrl(attr(skin, "source"))
    const geom = geomId ? geometryFor(geomId) : null
    if (!geom) {
      model.warnings.push(`controller ${id}: source geometry ${geomId} not found`)
      return
    }

    const jointsNode = child(skin, "joints")
    const jointInput = inputBySemantic(jointsNode, "JOINT")
    const ibmInput = inputBySemantic(jointsNode, "INV_BIND_MATRIX")
    if (!jointInput || !ibmInput) {
      model.warnings.push(`controller ${id}: missing JOINT or INV_BIND_MATRIX`)
      return
    }
    const jointSource = byId.get(sourceIdOf(jointInput))
    const ibmSource = byId.get(sourceIdOf(ibmInput))
    if (!jointSource || !ibmSource) {
      model.warnings.push(`controller ${id}: joint sources not found`)
      return
    }

    let jointSourceData, ibmData
    try {
      jointSourceData = parseSource(jointSource)
      ibmData = parseSource(ibmSource)
    } catch (e) {
      model.warnings.push(`controller ${id}: ${e.message}`)
      return
    }
    const jointNames = jointSourceData.kind === "name"
      ? [...jointSourceData.values]
      : [...jointSourceData.values].map((v) => String(v))
    const jointNodes = jointNames.map((jointId) => ensureNode(jointId))
    const jointIndexByName = new Map(jointNames.map((name, i) => [name, i]))
    const ibm = new Float32Array(jointNodes.length * 16)
    for (let j = 0; j < jointNodes.length; j++) {
      if (ibmData.values.length >= j * 16 + 16) {
        for (let k = 0; k < 16; k++) ibm[j * 16 + k] = ibmData.values[j * 16 + k]
      } else {
        ibm[j * 16] = ibm[j * 16 + 5] = ibm[j * 16 + 10] = ibm[j * 16 + 15] = 1
      }
    }
    const skinIndex = model.skins.length
    model.skins.push({
      name: attr(controller, "name") || `skin_${skinIndex}`,
      joints: jointNodes,
      inverseBindMatrices: ibm,
      skeleton: null,
    })

    const weightsNode = child(skin, "vertex_weights")
    if (!weightsNode) {
      model.warnings.push(`controller ${id}: missing vertex_weights`)
      return
    }
    const jointWeightsInput = inputBySemantic(weightsNode, "JOINTS")
    const weightInput = inputBySemantic(weightsNode, "WEIGHTS")
    const vcount = numbers(textOf(child(weightsNode, "vcount"))).map((n) => Math.max(0, n | 0))
    const v = numbers(textOf(child(weightsNode, "v")))
    if (!jointWeightsInput || !weightInput) {
      model.warnings.push(`controller ${id}: vertex_weights lacks JOINTS/WEIGHTS`)
      return
    }
    const jOffset = Number(attr(jointWeightsInput, "offset")) || 0
    const wOffset = Number(attr(weightInput, "offset")) || 0
    const stride = Math.max(jOffset, wOffset) + 1
    const weightsSourceNode = byId.get(sourceIdOf(weightInput))
    const weightsSource = weightsSourceNode ? parseSource(weightsSourceNode) : null
    const jointValueSourceNode = byId.get(sourceIdOf(jointWeightsInput))
    const jointValueSource = jointValueSourceNode ? parseSource(jointValueSourceNode) : null
    if (!weightsSource || !jointValueSource) {
      model.warnings.push(`controller ${id}: vertex weight sources not found`)
      return
    }

    const vertCount = vcount.length || Math.floor(v.length / stride)
    const joints = new Uint16Array(vertCount * 4)
    const weights = new Float32Array(vertCount * 4)
    let at = 0
    for (let vertex = 0; vertex < vertCount; vertex++) {
      const count = vcount.length ? vcount[vertex] : 1
      const pairs = []
      for (let k = 0; k < count; k++) {
        const jraw = v[at + k * stride + jOffset]
        const wraw = v[at + k * stride + wOffset]
        const weight = Number.isFinite(weightsSource.values[wraw])
          ? weightsSource.values[wraw]
          : (Number.isFinite(wraw) ? wraw : 0)
        let joint
        if (jointValueSource.kind === "name") {
          const name = jointValueSource.values[jraw]
          joint = jointIndexByName.has(name) ? jointIndexByName.get(name) : 0
        } else {
          joint = Number.isFinite(jointValueSource.values[jraw]) ? jointValueSource.values[jraw] : jraw
        }
        pairs.push({ joint, weight })
      }
      at += count * stride
      const top = topFour(pairs)
      for (let k = 0; k < 4; k++) {
        joints[vertex * 4 + k] = top[k].joint
        weights[vertex * 4 + k] = top[k].weight
      }
    }

    const bindShape = matrixFromText(textOf(child(skin, "bind_shape_matrix"))) || null
    const bindings = bindingMap(instance)
    for (const prim of geom.primitives) {
      // Geometry corners reference original POSITION indices; expand weights to
      // match the corner-expanded vertex stream the mesh uses.
      const cornerJoints = new Uint16Array(prim.positionIndices.length * 4)
      const cornerWeights = new Float32Array(prim.positionIndices.length * 4)
      for (let i = 0; i < prim.positionIndices.length; i++) {
        const src = prim.positionIndices[i]
        for (let k = 0; k < 4; k++) {
          cornerJoints[i * 4 + k] = joints[src * 4 + k] || 0
          cornerWeights[i * 4 + k] = weights[src * 4 + k] || 0
        }
      }
      pushPrimitiveMesh({
        geom, prim, nodeIndex, bindings, skinIndex,
        joints: cornerJoints, weights: cornerWeights, bindShape,
      })
    }
  }

  // Jump through every record once. Node records are already flattened (each
  // <instance_node> added its own copies), so there is no recursion here.
  for (const [xmlNode, index] of visits) {
    for (const inst of children(xmlNode, "instance_geometry")) addGeometryInstance(inst, index)
    for (const inst of children(xmlNode, "instance_controller")) addControllerInstance(inst, index)
  }

  // No visual scene: accept a geometry-only DAE as an unparented mesh.
  if (roots.length === 0) {
    for (const geomNode of findAll(root, "geometry")) {
      const id = attr(geomNode, "id")
      const geom = geometryFor(id)
      if (!geom) continue
      for (const prim of geom.primitives) {
        pushPrimitiveMesh({ geom, prim, nodeIndex: null, bindings: new Map() })
      }
    }
  }

  // ---- animations --------------------------------------------------------
  const clipMap = new Map()
  for (const lib of children(root, "library_animations")) {
    for (const anim of findAll(lib, "animation")) {
      const samplers = new Map()
      for (const sampler of children(anim, "sampler")) {
        const sid = attr(sampler, "id")
        if (sid) samplers.set(sid, sampler)
      }
      if (samplers.size === 0) continue
      const clipName = attr(anim, "name") || attr(anim, "id") || `clip_${clipMap.size}`
      const clip = clipMap.get(clipName) || { name: clipName, channels: [] }
      clipMap.set(clipName, clip)
      const warnedInterpolation = new Set()

      for (const channel of children(anim, "channel")) {
        const sampler = samplers.get(stripUrl(attr(channel, "source")))
        const target = attr(channel, "target")
        if (!sampler || !target) continue
        const targetNodeName = target.split("/")[0].replace(/^#/, "")
        const nodeIndex = bySid.get(targetNodeName) ?? byNodeId.get(targetNodeName)
        if (nodeIndex === undefined) {
          model.warnings.push(`animation ${clipName}: target node ${targetNodeName} not found`)
          continue
        }
        const inputNode = byId.get(sourceIdOf(child(sampler, "input")))
        const outputNode = byId.get(sourceIdOf(child(sampler, "output")))
        if (!inputNode || !outputNode) continue
        let input, output
        try {
          input = parseSource(inputNode)
          output = parseSource(outputNode)
        } catch (e) {
          model.warnings.push(`animation ${clipName}: ${e.message}`)
          continue
        }
        if (input.kind !== "float" || output.kind !== "float") continue
        const targetPath = target.split("/")[1] || ""
        const path = targetPath.startsWith("translate") ? "translation"
          : targetPath.startsWith("rotate") ? "rotation"
          : targetPath.startsWith("scale") ? "scale"
          : null
        if (!path) {
          model.warnings.push(`animation ${clipName}: unsupported target ${targetPath}`)
          continue
        }
        const times = Float32Array.from(input.values)
        let values
        if (path === "rotation") {
          values = new Float32Array(times.length * 4)
          for (let i = 0; i < times.length; i++) {
            const x = output.values[i * 4] || 0
            const y = output.values[i * 4 + 1] || 0
            const z = output.values[i * 4 + 2] || 0
            const angle = (output.values[i * 4 + 3] || 0) * Math.PI / 180
            const q = Math.hypot(x, y, z) > 1e-9 ? quatFromAxisAngle([x, y, z], angle) : [0, 0, 0, 1]
            values.set(q, i * 4)
          }
        } else {
          values = new Float32Array(times.length * 3)
          for (let i = 0; i < times.length; i++) {
            values[i * 3] = output.values[i * 3] || 0
            values[i * 3 + 1] = output.values[i * 3 + 1] || 0
            values[i * 3 + 2] = output.values[i * 3 + 2] || 0
          }
        }
        // COLLADA bezier tangents and CUBICSPLINE key layouts are not baked
        // into these values; sampling the keys linearly is the honest fallback.
        const rawInterp = (attr(sampler, "interpolation") || "LINEAR").toUpperCase()
        const interpolation = rawInterp === "STEP" ? "STEP" : "LINEAR"
        if (rawInterp !== interpolation && !warnedInterpolation.has(rawInterp)) {
          warnedInterpolation.add(rawInterp)
          model.warnings.push(`animation ${clipName}: ${rawInterp} tangents ignored, sampled LINEAR`)
        }
        clip.channels.push({
          node: nodeIndex,
          path,
          times,
          values,
          interpolation,
          itemSize: path === "rotation" ? 4 : 3,
        })
      }
    }
  }
  model.animations = [...clipMap.values()].filter((clip) => clip.channels.length > 0)

  model.nodes = nodes
  if (model.meshes.length === 0) model.warnings.push("DAE has no renderable triangles")
  computeBounds(model)
  // Instances place the same geometry at different offsets, so the fit camera
  // needs world-space bounds for non-skinned meshes (skinned vertices are
  // already in skeleton space). Fall back to the local bounds if that is empty.
  const worldBounds = daeWorldBounds(model)
  if (Number.isFinite(worldBounds.min[0])) model.bounds = worldBounds
  return model
}

/** Bounds of non-skinned meshes with their owning node's world transform applied. */
function daeWorldBounds(model) {
  const worlds = new Array(model.nodes.length)
  const resolve = (index) => {
    if (worlds[index]) return worlds[index]
    const node = model.nodes[index]
    const local = node.matrix || fromTRS(node.translation, node.rotation, node.scale)
    worlds[index] = node.parent >= 0 ? multiply(resolve(node.parent), local) : local
    return worlds[index]
  }
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const mesh of model.meshes) {
    const matrix = mesh.skin == null && mesh.node != null ? resolve(mesh.node) : null
    const p = mesh.positions
    for (let i = 0; i < p.length; i += 3) {
      const v = matrix ? transformPoint(matrix, [p[i], p[i + 1], p[i + 2]]) : [p[i], p[i + 1], p[i + 2]]
      for (let k = 0; k < 3; k++) {
        if (v[k] < min[k]) min[k] = v[k]
        if (v[k] > max[k]) max[k] = v[k]
      }
    }
  }
  return { min, max }
}

/** Load a .dae file from disk. */
export async function loadDaeFile(path, { name } = {}) {
  const text = await readFile(path, "utf8")
  return loadDaeText(text, { baseDir: dirname(path), name, source: path })
}
