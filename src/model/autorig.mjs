/**
 * Auto-rigging for static humanoid meshes.
 *
 * OBJ has no skeleton, so a character from an archive loads as a T-pose statue.
 * This module builds a simple humanoid skeleton from the mesh bounds, binds the
 * existing vertices to it with distance-based weights and adds a skateboard
 * bound to its own joint. The pose layer in pose.mjs then drives the model with
 * the same procedural tricks as a real rig.
 *
 * It is deliberately opt-in (`--autorig`): guessing a skeleton for every OBJ
 * would silently change models that are not humanoids. It also only handles a
 * Y-up, T-posed character whose meshes are already in model space (no node
 * hierarchy), which is what an OBJ import produces.
 *
 * Axes follow pose.mjs defaults: arms along X, legs/spine along Y.
 */

import { fromTRS, invert, multiply, quatFromAxisAngle } from "./mat4.mjs"
import { computeBounds, emptyMaterial, emptyNode } from "./types.mjs"

const RADIUS = 6 // weight falloff exponent applied to a squared distance

function segmentDistance2(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2]
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2]
  const denom = abx * abx + aby * aby + abz * abz
  let t = denom > 1e-12 ? (apx * abx + apy * aby + apz * abz) / denom : 0
  t = Math.max(0, Math.min(1, t))
  const qx = a[0] + abx * t - p[0]
  const qy = a[1] + aby * t - p[1]
  const qz = a[2] + abz * t - p[2]
  return qx * qx + qy * qy + qz * qz
}

function box(positions, normals, indices, center, size) {
  const [cx, cy, cz] = center
  const [sx, sy, sz] = size.map((v) => v / 2)
  const faces = [
    { n: [0, 0, 1], corners: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
    { n: [0, 0, -1], corners: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
    { n: [1, 0, 0], corners: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
    { n: [-1, 0, 0], corners: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
    { n: [0, 1, 0], corners: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { n: [0, -1, 0], corners: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
  ]
  for (const face of faces) {
    const base = positions.length / 3
    for (const c of face.corners) {
      positions.push(cx + c[0] * sx, cy + c[1] * sy, cz + c[2] * sz)
      normals.push(face.n[0], face.n[1], face.n[2])
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
}

function skeletonSpecs(min, max) {
  const H = max[1] - min[1]
  const half = Math.max(1e-6, (max[0] - min[0]) / 2)
  const cx = (min[0] + max[0]) / 2
  const cz = (min[2] + max[2]) / 2
  const y = (f) => min[1] + f * H
  const hipX = 0.075 * H
  const shoulderY = y(0.76)
  // The arm reach comes from the mesh span, so a short-armed character still
  // gets joints inside its own hands instead of floating past them.
  const shoulderX = 0.22 * half
  const elbowX = 0.55 * half
  const wristX = 0.88 * half
  const endX = 0.99 * half

  const arms = (side, sign) => [
    { key: `upperArm${side}`, parent: "chest", head: [cx + sign * shoulderX, shoulderY, cz], tail: [cx + sign * elbowX, shoulderY, cz] },
    { key: `forearm${side}`, parent: `upperArm${side}`, head: [cx + sign * elbowX, shoulderY, cz], tail: [cx + sign * wristX, shoulderY, cz] },
    { key: `hand${side}`, parent: `forearm${side}`, head: [cx + sign * wristX, shoulderY, cz], tail: [cx + sign * endX, shoulderY, cz] },
  ]
  const legs = (side, sign) => [
    { key: `thigh${side}`, parent: "hips", head: [cx + sign * hipX, y(0.52), cz], tail: [cx + sign * hipX, y(0.28), cz] },
    { key: `shin${side}`, parent: `thigh${side}`, head: [cx + sign * hipX, y(0.28), cz], tail: [cx + sign * hipX, y(0.05), cz] },
    { key: `foot${side}`, parent: `shin${side}`, head: [cx + sign * hipX, y(0.05), cz], tail: [cx + sign * hipX, min[1], cz + 0.08 * H] },
  ]

  return {
    H,
    cx,
    cz,
    specs: [
      { key: "hips", parent: null, head: [cx, y(0.52), cz], tail: [cx, y(0.60), cz] },
      { key: "spine", parent: "hips", head: [cx, y(0.60), cz], tail: [cx, y(0.72), cz] },
      { key: "chest", parent: "spine", head: [cx, y(0.72), cz], tail: [cx, y(0.79), cz] },
      { key: "neck", parent: "chest", head: [cx, y(0.79), cz], tail: [cx, y(0.84), cz] },
      { key: "head", parent: "neck", head: [cx, y(0.84), cz], tail: [cx, max[1], cz] },
      ...arms("L", 1),
      ...arms("R", -1),
      ...legs("L", 1),
      ...legs("R", -1),
      { key: "board", parent: "hips", head: [cx, min[1] - 0.02 * H, cz], tail: [cx + 0.3 * H, min[1] - 0.02 * H, cz] },
    ],
  }
}

/**
 * Add a humanoid skeleton, skin weights and a skateboard to a static model.
 * Mutates and returns `model`; throws when the model is already rigged.
 */
export function autorigHumanoid(model, { board = true, relaxArms = true, name = "autorig" } = {}) {
  if (!model || !Array.isArray(model.meshes) || model.meshes.length === 0) {
    throw new Error("auto-rig: model has no meshes")
  }
  if (model.skins && model.skins.length > 0) throw new Error("auto-rig: model already has a skin")
  if (model.nodes && model.nodes.length > 0) throw new Error("auto-rig: model already has a node hierarchy")

  const { min, max } = model.bounds
  const H = max[1] - min[1]
  if (!(H > 1e-6)) throw new Error("auto-rig: model has zero height")
  const width = max[0] - min[0]

  const { specs, cx, cz } = skeletonSpecs(min, max)
  const character = specs.filter((s) => s.key !== "board")

  // ---- nodes --------------------------------------------------------------
  const nodes = []
  const indexOf = new Map()
  for (const spec of specs) {
    const node = emptyNode(spec.key)
    const parentIndex = spec.parent ? indexOf.get(spec.parent).index : -1
    const parentHead = spec.parent ? indexOf.get(spec.parent).head : [0, 0, 0]
    node.parent = parentIndex
    node.translation = [spec.head[0] - parentHead[0], spec.head[1] - parentHead[1], spec.head[2] - parentHead[2]]
    nodes.push(node)
    indexOf.set(spec.key, { index: nodes.length - 1, head: spec.head })
  }

  model.nodes = nodes

  // ---- weights ------------------------------------------------------------
  const boneIndex = new Map(character.map((spec, i) => [spec.key, i]))
  const boardJoint = boneIndex.size
  const hipsIndex = indexOf.get("hips").index
  const corners = character.map((spec) => ({ key: spec.key, a: spec.head, b: spec.tail }))

  for (const mesh of model.meshes) {
    const count = mesh.positions.length / 3
    const mJoints = new Uint16Array(count * 4)
    const mWeights = new Float32Array(count * 4)
    for (let v = 0; v < count; v++) {
      const p = [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]]
      const scored = corners.map((bone) => ({
        joint: boneIndex.get(bone.key),
        d2: segmentDistance2(p, bone.a, bone.b),
      }))
      scored.sort((a, b) => a.d2 - b.d2)
      const top = scored.slice(0, 4)
      const raw = top.map((s) => 1 / (Math.pow(s.d2 + 1e-6, RADIUS / 2) + 1e-9))
      const sum = raw.reduce((n, w) => n + w, 0) || 1
      for (let k = 0; k < 4; k++) {
        mJoints[v * 4 + k] = k < top.length ? top[k].joint : 0
        mWeights[v * 4 + k] = k < top.length ? raw[k] / sum : 0
      }
    }
    mesh.joints = mJoints
    mesh.weights = mWeights
    mesh.node = hipsIndex
  }

  // The source mesh is T-posed. Bend the arm vertices down around the shoulder
  // into a relaxed A-pose, blended by each vertex's arm weight so the shoulder
  // does not crease. Rotating the bones instead would be undone by the bind
  // matrices, which always reproduce the mesh exactly at rest.
  if (relaxArms) {
    const armIndex = (key) => boneIndex.get(key)
    const side = (keys) => new Set(keys.flatMap((k) => ["upperArm", "forearm", "hand"].map((p) => armIndex(p + k))))
    const leftArm = side(["L"])
    const rightArm = side(["R"])
    const pivotL = indexOf.get("upperArmL").head
    const pivotR = indexOf.get("upperArmR").head
    const drop = 0.8
    const rotate = (angle, px, py, [ox, oy]) => [ox + px * Math.cos(angle) - py * Math.sin(angle), oy + px * Math.sin(angle) + py * Math.cos(angle)]
    for (const mesh of model.meshes) {
      if (mesh.name === "board") continue
      const count = mesh.positions.length / 3
      for (let v = 0; v < count; v++) {
        let wl = 0, wr = 0
        for (let k = 0; k < 4; k++) {
          const joint = mesh.joints[v * 4 + k]
          const w = mesh.weights[v * 4 + k]
          if (leftArm.has(joint)) wl += w
          else if (rightArm.has(joint)) wr += w
        }
        if (wl + wr <= 1e-6) continue
        const angle = (-drop * wl) + (drop * wr)
        const cos = Math.cos(angle), sin = Math.sin(angle)
        const pivot = wl >= wr ? pivotL : pivotR
        const px = mesh.positions[v * 3] - pivot[0]
        const py = mesh.positions[v * 3 + 1] - pivot[1]
        mesh.positions[v * 3] = pivot[0] + px * cos - py * sin
        mesh.positions[v * 3 + 1] = pivot[1] + px * sin + py * cos
        if (mesh.normals) {
          const nx = mesh.normals[v * 3], ny = mesh.normals[v * 3 + 1]
          mesh.normals[v * 3] = nx * cos - ny * sin
          mesh.normals[v * 3 + 1] = nx * sin + ny * cos
        }
      }
    }
    // Move the arm joints with the mesh, so a posed forearm still pivots at the
    // elbow of the A-posed arm instead of at its old T-pose position.
    for (const [side, pivot] of [["L", pivotL], ["R", pivotR]]) {
      const sign = side === "L" ? -1 : 1
      for (const key of [`forearm${side}`, `hand${side}`]) {
        const entry = indexOf.get(key)
        const parent = indexOf.get(key === `forearm${side}` ? `upperArm${side}` : `forearm${side}`)
        const [x, y] = rotate(sign * drop, entry.head[0] - pivot[0], entry.head[1] - pivot[1], pivot)
        entry.head = [x, y, entry.head[2]]
        const node = nodes[entry.index]
        node.translation = [x - parent.head[0], y - parent.head[1], entry.head[2] - parent.head[2]]
      }
    }
    computeBounds(model)
  }

  // ---- rest matrices + inverse bind matrices ------------------------------
  const rest = new Array(nodes.length)
  const resolve = (i) => {
    if (rest[i]) return rest[i]
    const node = nodes[i]
    const local = fromTRS(node.translation, node.rotation, node.scale)
    rest[i] = node.parent >= 0 ? multiply(resolve(node.parent), local) : local
    return rest[i]
  }
  const joints = specs.map((spec) => indexOf.get(spec.key).index)
  const ibm = new Float32Array(joints.length * 16)
  joints.forEach((nodeIndex, j) => {
    const inverse = invert(resolve(nodeIndex))
    for (let k = 0; k < 16; k++) ibm[j * 16 + k] = inverse[k]
  })

  const skinIndex = model.skins.length
  model.skins.push({
    name,
    joints,
    inverseBindMatrices: ibm,
    skeleton: indexOf.get("hips").index,
  })
  for (const mesh of model.meshes) mesh.skin = skinIndex

  // ---- skateboard ---------------------------------------------------------
  if (board) {
    const positions = [], normals = [], indices = []
    const deckY = min[1] - 0.015 * H
    box(positions, normals, indices, [cx, deckY, cz], [0.62 * H, 0.035 * H, 0.19 * H])
    for (const dx of [-0.2, 0.2]) {
      for (const dz of [-0.12, 0.12]) {
        box(positions, normals, indices, [cx + dx * H, deckY - 0.05 * H, cz + dz * H], [0.07 * H, 0.07 * H, 0.07 * H])
      }
    }
    const material = model.materials.length
    const boardMaterial = emptyMaterial("board")
    boardMaterial.baseColor = [0.18, 0.18, 0.21, 1]
    model.materials.push(boardMaterial)

    const count = positions.length / 3
    const bJoints = new Uint16Array(count * 4)
    const bWeights = new Float32Array(count * 4)
    for (let v = 0; v < count; v++) {
      bJoints[v * 4] = boardJoint
      bWeights[v * 4] = 1
    }
    model.meshes.push({
      name: "board",
      positions: Float32Array.from(positions),
      normals: Float32Array.from(normals),
      uvs: null,
      indices: Uint32Array.from(indices),
      material,
      node: hipsIndex,
      skin: skinIndex,
      joints: bJoints,
      weights: bWeights,
    })
  }

  computeBounds(model)
  if (!Array.isArray(model.warnings)) model.warnings = []
  model.warnings.push(
    `auto-rig: no skeleton in file; generated ${joints.length} joints from bounds`
      + (width > 0 && H < 0.55 * width ? " (arms look T-posed)" : ""),
  )
  return model
}
