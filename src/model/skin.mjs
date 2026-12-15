/**
 * Linear blend skinning for the normalized model.
 *
 * A skinned vertex is sum(weight_i * jointMatrix_i * position). jointMatrix is
 * world(joint) * inverseBindMatrix, exactly as glTF defines it. Weights are
 * normalized defensively: exporters regularly emit weights that sum to 0.9999
 * or 0 for unused joints, and an unnormalized weight makes a limb shrink.
 */

import { multiply, transformDirection, transformPoint } from "./mat4.mjs"

/**
 * @param {import("./types.mjs").Model} model
 * @param {number} skinIndex
 * @param {Float32Array[]} worlds world matrix per node
 * @returns {Float32Array[]} one 4x4 per joint
 */
export function computeJointMatrices(model, skinIndex, worlds) {
  const skin = model.skins[skinIndex]
  if (!skin) throw new Error(`skin ${skinIndex} does not exist`)
  const out = new Array(skin.joints.length)
  for (let j = 0; j < skin.joints.length; j++) {
    const joint = skin.joints[j]
    const world = worlds[joint]
    if (!world) throw new Error(`skin ${skinIndex}: joint node ${joint} missing`)
    const ibm = skin.inverseBindMatrices.subarray(j * 16, j * 16 + 16)
    out[j] = multiply(world, ibm)
  }
  return out
}

/**
 * Skin one mesh. Returns fresh arrays; the caller owns them for the frame.
 * Missing weights/joints degrade to the rest mesh instead of throwing.
 */
export function skinMesh(mesh, jointMatrices) {
  if (!mesh.joints || !mesh.weights || !jointMatrices) {
    return { positions: mesh.positions, normals: mesh.normals }
  }
  const count = mesh.positions.length / 3
  const positions = new Float32Array(mesh.positions.length)
  const normals = new Float32Array(mesh.normals ? mesh.normals.length : mesh.positions.length)
  const hasNormals = Boolean(mesh.normals)

  for (let v = 0; v < count; v++) {
    const p = [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]]
    const n = hasNormals ? [mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2]] : null
    const jBase = v * 4
    let w0 = mesh.weights[jBase], w1 = mesh.weights[jBase + 1]
    let w2 = mesh.weights[jBase + 2], w3 = mesh.weights[jBase + 3]
    let sum = w0 + w1 + w2 + w3
    if (!(sum > 1e-8)) {
      w0 = 1; w1 = w2 = w3 = 0; sum = 1
    }
    const ws = [w0 / sum, w1 / sum, w2 / sum, w3 / sum]
    const acc = [0, 0, 0]
    const nacc = [0, 0, 0]
    for (let k = 0; k < 4; k++) {
      const w = ws[k]
      if (w === 0) continue
      const joint = mesh.joints[jBase + k]
      const m = jointMatrices[joint]
      if (!m) continue
      const tp = transformPoint(m, p)
      acc[0] += tp[0] * w; acc[1] += tp[1] * w; acc[2] += tp[2] * w
      if (n) {
        const tn = transformDirection(m, n)
        nacc[0] += tn[0] * w; nacc[1] += tn[1] * w; nacc[2] += tn[2] * w
      }
    }
    positions[v * 3] = acc[0]
    positions[v * 3 + 1] = acc[1]
    positions[v * 3 + 2] = acc[2]
    if (n) {
      const l = Math.hypot(nacc[0], nacc[1], nacc[2]) || 1
      normals[v * 3] = nacc[0] / l
      normals[v * 3 + 1] = nacc[1] / l
      normals[v * 3 + 2] = nacc[2] / l
    }
  }
  return { positions, normals: hasNormals ? normals : null }
}
