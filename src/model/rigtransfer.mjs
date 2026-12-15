/**
 * Bind a static mesh to another file's skeleton ("throw the skin over a rig").
 *
 * The target keeps its own geometry, UVs and materials; only the bones and
 * clips come from the donor. Donor joints are scaled into the target's bounds,
 * the target's vertices get distance-based weights, and rotation channels are
 * copied as rest-relative deltas so they still mean the same motion on a
 * skeleton whose rest pose differs. Translations and scales are dropped: a
 * donor's bone lengths are not the target's, so copying them would tear the
 * mesh apart.
 */

import { fromTRS, invert, multiply, quatMultiply } from "./mat4.mjs"
import { worldMatrices } from "./gltf.mjs"
import { computeBounds, emptyNode } from "./types.mjs"

const RADIUS = 6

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

const quatInverse = (q) => [-q[0], -q[1], -q[2], q[3]]

/**
 * @param {import("./types.mjs").Model} model static target (no nodes, no skin)
 * @param {import("./types.mjs").Model} donor rigged source
 * @param {{name?:string, clips?:boolean}} [opts]
 */
export function bindToDonorRig(model, donor, { name = "donor", clips = true } = {}) {
  if (!model || !Array.isArray(model.meshes) || model.meshes.length === 0) {
    throw new Error("rig transfer: target has no meshes")
  }
  if (model.skins && model.skins.length > 0) throw new Error("rig transfer: target already has a skin")
  if (model.nodes && model.nodes.length > 0) throw new Error("rig transfer: target already has a node hierarchy")
  if (!donor || !Array.isArray(donor.skins) || donor.skins.length === 0) {
    throw new Error("rig transfer: donor has no skeleton")
  }

  const donorSkin = donor.skins[0]
  const donorJoints = donorSkin.joints
  if (donorJoints.length === 0) throw new Error("rig transfer: donor skin has no joints")

  const target = model.bounds
  const source = donor.bounds
  const targetH = target.max[1] - target.min[1]
  const sourceH = source.max[1] - source.min[1]
  if (!(targetH > 1e-6) || !(sourceH > 1e-6)) throw new Error("rig transfer: zero-height bounds")
  const scale = targetH / sourceH
  const tx = (target.min[0] + target.max[0]) / 2
  const ty = target.min[1]
  const tz = (target.min[2] + target.max[2]) / 2
  const sx = (source.min[0] + source.max[0]) / 2
  const sy = source.min[1]
  const sz = (source.min[2] + source.max[2]) / 2
  const mapPoint = (p) => [tx + (p[0] - sx) * scale, ty + (p[1] - sy) * scale, tz + (p[2] - sz) * scale]

  const donorWorlds = worldMatrices(donor.nodes)
  const worldPosition = (index) => [donorWorlds[index][12], donorWorlds[index][13], donorWorlds[index][14]]

  // ---- nodes --------------------------------------------------------------
  // Skin joint lists are not guaranteed parent-first, so reserve every slot
  // before linking parents or a child that appears early loses its hierarchy.
  const indexOf = new Map(donorJoints.map((donorIndex, i) => [donorIndex, i]))
  const nodes = donorJoints.map((donorIndex, i) => {
    const donorNode = donor.nodes[donorIndex]
    const node = emptyNode(donorNode.name || `joint_${i}`)
    const donorParent = donorNode.parent
    node.parent = indexOf.has(donorParent) ? indexOf.get(donorParent) : -1
    node.translation = mapPoint(worldPosition(donorIndex))
    return node
  })
  // Local translations become offsets from the parent's retargeted position.
  const world = nodes.map((node) => node.translation)
  for (const node of nodes) {
    if (node.parent < 0) continue
    const parent = world[node.parent]
    node.translation = [node.translation[0] - parent[0], node.translation[1] - parent[1], node.translation[2] - parent[2]]
  }
  model.nodes = nodes

  const joints = donorJoints.map((donorIndex) => indexOf.get(donorIndex))
  const rest = new Array(nodes.length)
  const resolve = (i) => {
    if (rest[i]) return rest[i]
    const node = nodes[i]
    const local = fromTRS(node.translation, node.rotation, node.scale)
    rest[i] = node.parent >= 0 ? multiply(resolve(node.parent), local) : local
    return rest[i]
  }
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
    skeleton: rootIndex(nodes),
  })

  // ---- weights ------------------------------------------------------------
  // Each bone spans from its joint to the average of its children, so a limb
  // without an explicit tail still gets a useful capsule.
  const childrenOf = new Map()
  nodes.forEach((node, i) => {
    if (node.parent >= 0) {
      const list = childrenOf.get(node.parent) || []
      list.push(i)
      childrenOf.set(node.parent, list)
    }
  })
  const segments = nodes.map((node, i) => {
    const kids = childrenOf.get(i) || []
    const tail = kids.length
      ? kids.reduce((acc, k) => [acc[0] + world[k][0], acc[1] + world[k][1], acc[2] + world[k][2]], [0, 0, 0]).map((v) => v / kids.length)
      : [world[i][0], world[i][1] + 0.08 * targetH, world[i][2]]
    return { a: world[i], b: tail }
  })

  for (const mesh of model.meshes) {
    const count = mesh.positions.length / 3
    const mJoints = new Uint16Array(count * 4)
    const mWeights = new Float32Array(count * 4)
    for (let v = 0; v < count; v++) {
      const p = [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]]
      const scored = segments.map((seg, i) => ({ joint: i, d2: segmentDistance2(p, seg.a, seg.b) }))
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
    mesh.skin = skinIndex
    mesh.node = joints[0]
  }

  // ---- clips --------------------------------------------------------------
  if (!Array.isArray(model.warnings)) model.warnings = []
  let copied = 0
  let droppedMoves = 0
  if (clips && donor.animations && donor.animations.length) {
    const newClips = []
    for (const clip of donor.animations) {
      const channels = []
      for (const channel of clip.channels) {
        const newIndex = indexOf.get(channel.node)
        if (newIndex === undefined) continue
        if (channel.path !== "rotation") { droppedMoves++; continue }
        const restQ = donor.nodes[channel.node].rotation || [0, 0, 0, 1]
        const invRest = quatInverse(restQ)
        const values = new Float32Array(channel.values.length)
        for (let i = 0; i < channel.values.length; i += 4) {
          const q = [channel.values[i], channel.values[i + 1], channel.values[i + 2], channel.values[i + 3]]
          values.set(quatMultiply(invRest, q), i)
        }
        channels.push({
          node: newIndex,
          path: "rotation",
          times: channel.times,
          values,
          interpolation: channel.interpolation,
          itemSize: 4,
        })
      }
      if (channels.length) {
        newClips.push({ name: clip.name || `clip_${newClips.length}`, channels })
        copied++
      }
    }
    model.animations = newClips
  }
  if (droppedMoves > 0) {
    model.warnings.push(`rig transfer: ${droppedMoves} translation/scale channels dropped (bone lengths differ)`)
  }
  if (copied > 0) model.warnings.push(`rig transfer: copied ${copied} clip${copied === 1 ? "" : "s"} from ${donor.name || "donor"}`)
  model.warnings.push(`rig transfer: bound ${joints.length} donor joints${copied ? "" : " (no clips copied)"}`)

  computeBounds(model)
  return model
}

function rootIndex(nodes) {
  const index = nodes.findIndex((node) => node.parent < 0)
  return index >= 0 ? index : 0
}
