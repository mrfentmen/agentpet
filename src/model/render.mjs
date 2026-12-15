/**
 * Software mesh renderer for agentpet.
 *
 * This is intentionally a small rasterizer, not a GPU path: the transport is
 * kitty graphics, the image is at most a few hundred pixels, and a mesh with a
 * few thousand triangles is cheap. The renderer owns skinning, clip/procedural
 * pose selection, the fit camera and the z-buffer; the loaders own file formats.
 */

import {
  applyNormal, fromTRS, identity, multiply, normalMatrix, quatFromAxisAngle, scaling, translation,
} from "./mat4.mjs"
import { computeJointMatrices, skinMesh } from "./skin.mjs"
import { clipDuration, findClip, sampleClip } from "./clips.mjs"
import { proceduralTransforms, rigidTransform } from "./pose.mjs"
import { matchBones } from "./rig.mjs"

const LIGHT_A = (() => {
  const v = [0.35, -0.55, -0.75]
  const l = Math.hypot(...v)
  return v.map((x) => x / l)
})()
const LIGHT_B = (() => {
  const v = [-0.6, 0.25, 0.5]
  const l = Math.hypot(...v)
  return v.map((x) => x / l)
})()

const K2 = 4

/* ------------------------------------------------------------------ fit -- */

export function modelFit(model, { targetHeight = 1.7, yaw = 0 } = {}) {
  const { min, max } = model.bounds
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  const largest = Math.max(size[0], size[1], size[2])
  const scale = largest > 1e-9 ? targetHeight / largest : 1
  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
  const rotY = fromTRS([0, 0, 0], quatFromAxisAngle([0, 1, 0], yaw), [1, 1, 1])
  // COLLADA can be Z-up. Rotate about X after centering so the terminal
  // camera still sees a Y-up character; all downstream math stays Y-up.
  const upRot = model.upAxis === "Z_UP"
    ? fromTRS([0, 0, 0], quatFromAxisAngle([1, 0, 0], -Math.PI / 2), [1, 1, 1])
    : identity()
  const move = translation(-center[0], -center[1], -center[2])
  const matrix = multiply(scaling(scale), multiply(rotY, multiply(upRot, move)))
  return {
    matrix,
    normalMatrix: normalMatrix(matrix),
    scale,
    center,
    unit: largest / targetHeight,
    width: size[0] * scale,
    height: (model.upAxis === "Z_UP" ? size[2] : size[1]) * scale,
    depth: (model.upAxis === "Z_UP" ? size[1] : size[2]) * scale,
    yaw,
  }
}

/* --------------------------------------------------------------- world -- */

function localMatrix(node, override) {
  if (override && (!node.matrix || override.rotation || override.translation || override.scale)) {
    return fromTRS(
      override.translation || node.translation,
      override.rotation || node.rotation,
      override.scale || node.scale,
    )
  }
  return node.matrix || fromTRS(node.translation, node.rotation, node.scale)
}

function computeWorlds(nodes, overrides) {
  const out = new Array(nodes.length)
  const local = nodes.map((n, i) => localMatrix(n, overrides.get(i)))
  const stack = new Set()
  const resolve = (i) => {
    if (out[i]) return out[i]
    if (stack.has(i)) throw new Error(`node cycle at ${i}`)
    stack.add(i)
    const parent = nodes[i].parent
    out[i] = parent >= 0 ? multiply(resolve(parent), local[i]) : local[i]
    stack.delete(i)
    return out[i]
  }
  for (let i = 0; i < nodes.length; i++) resolve(i)
  return out
}

/* -------------------------------------------------------------- sample -- */

function mergeBoard(nodes, rig, state, lt, overrides, unit, poseOverride = null) {
  if (!rig || rig.bones.board === undefined) return
  if (overrides.has(rig.bones.board)) return
  const board = proceduralTransforms(nodes, { ...rig, motionScale: unit }, state, lt, poseOverride)
    .get(rig.bones.board)
  if (board) overrides.set(rig.bones.board, board)
}

function applyOverrides(nodes, overrides) {
  if (!overrides || overrides.size === 0) return nodes
  return nodes.map((node, i) => {
    const o = overrides.get(i)
    if (!o) return node
    return {
      ...node,
      translation: o.translation || node.translation,
      rotation: o.rotation || node.rotation,
      scale: o.scale || node.scale,
      matrix: o.rotation || o.translation || o.scale ? null : node.matrix,
    }
  })
}

/* ------------------------------------------------------------ textures -- */

function sampleTexture(tex, u, v) {
  if (!tex) return [1, 1, 1, 1]
  // Repeat wrap, then bilinear between texel centres. Nearest sampling on a
  // 64x128 game texture makes every surface crawl during motion; four taps
  // cost little and smooth both the colour and the silhouette.
  const w = tex.width, h = tex.height
  const x = (u - Math.floor(u)) * w - 0.5
  const y = (v - Math.floor(v)) * h - 0.5
  const x0 = Math.floor(x), y0 = Math.floor(y)
  const fx = x - x0, fy = y - y0
  const wrap = (i, n) => ((i % n) + n) % n
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy
  const o = (wrap(y0, h) * w + wrap(x0, w)) * 4
  const o10 = (wrap(y0, h) * w + wrap(x0 + 1, w)) * 4
  const o01 = (wrap(y0 + 1, h) * w + wrap(x0, w)) * 4
  const o11 = (wrap(y0 + 1, h) * w + wrap(x0 + 1, w)) * 4
  const mix = (k) => (
    tex.rgba[o + k] * w00 + tex.rgba[o10 + k] * w10 + tex.rgba[o01 + k] * w01 + tex.rgba[o11 + k] * w11
  ) / 255
  return [mix(0), mix(1), mix(2), mix(3)]
}

/* ------------------------------------------------------------ raster -- */

function drawTriangle(out, zbuf, w, h, A, B, C, mat, cull) {
  const area = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x)
  if (Math.abs(area) < 1e-7) return
  // CCW world triangles project with negative screen area because screen Y is
  // down. Back faces are positive; double-sided materials draw both.
  if (cull && area >= 0) return

  const minx = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x)))
  const maxx = Math.min(w - 1, Math.ceil(Math.max(A.x, B.x, C.x)))
  const miny = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y)))
  const maxy = Math.min(h - 1, Math.ceil(Math.max(A.y, B.y, C.y)))
  if (minx > maxx || miny > maxy) return

  const invArea = 1 / area
  const alphaMode = mat.alphaMode || "OPAQUE"
  const cutoff = mat.alphaCutoff ?? 0.5
  const hasTex = Boolean(mat.texture)

  for (let py = miny; py <= maxy; py++) {
    const fy = py + 0.5
    for (let px = minx; px <= maxx; px++) {
      const fx = px + 0.5
      const w0 = ((B.y - C.y) * (fx - C.x) + (C.x - B.x) * (fy - C.y)) * invArea
      const w1 = ((C.y - A.y) * (fx - C.x) + (A.x - C.x) * (fy - C.y)) * invArea
      const w2 = 1 - w0 - w1
      if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue
      const ooz = w0 * A.ooz + w1 * B.ooz + w2 * C.ooz
      const idx = py * w + px
      if (ooz <= zbuf[idx]) continue

      let r = w0 * A.r + w1 * B.r + w2 * C.r
      let g = w0 * A.g + w1 * B.g + w2 * C.g
      let b = w0 * A.b + w1 * B.b + w2 * C.b
      let a = w0 * A.a + w1 * B.a + w2 * C.a
      const shade = w0 * A.shade + w1 * B.shade + w2 * C.shade
      if (hasTex) {
        const u = w0 * A.u + w1 * B.u + w2 * C.u
        const v = w0 * A.v + w1 * B.v + w2 * C.v
        const t = sampleTexture(mat.texture, u, v)
        r *= t[0]; g *= t[1]; b *= t[2]; a *= t[3]
      }
      if (alphaMode === "MASK" && a < cutoff) continue
      if (a <= 0.002) continue

      const rr = Math.max(0, Math.min(255, Math.round(r * shade * 255)))
      const gg = Math.max(0, Math.min(255, Math.round(g * shade * 255)))
      const bb = Math.max(0, Math.min(255, Math.round(b * shade * 255)))
      const o = idx * 4
      if (a >= 0.998) {
        out[o] = rr; out[o + 1] = gg; out[o + 2] = bb; out[o + 3] = 255
      } else {
        const da = out[o + 3] / 255
        const oa = a + da * (1 - a)
        out[o] = Math.round((rr * a + out[o] * da * (1 - a)) / (oa || 1))
        out[o + 1] = Math.round((gg * a + out[o + 1] * da * (1 - a)) / (oa || 1))
        out[o + 2] = Math.round((bb * a + out[o + 2] * da * (1 - a)) / (oa || 1))
        out[o + 3] = Math.round(oa * 255)
      }
      if (a > 0.5) zbuf[idx] = ooz
    }
  }
}

/* --------------------------------------------------------------- render -- */

/**
 * @param {import("./types.mjs").Model} model
 * @param {number} width
 * @param {number} height
 * @param {string} state
 * @param {number} lt local trick seconds
 * @param {object} [opts]
 * @param {object|null} [opts.rig] result of matchBones() or override
 * @param {string} [opts.clip] preferred clip name
 * @param {boolean} [opts.noClips]
 * @param {number} [opts.yaw]
 * @param {boolean} [opts.shadow]
 * @param {object|null} [opts.pose] precomputed skater pose (state-boundary blend)
 */
export function renderModel(model, width, height, state, lt, opts = {}) {
  const out = Buffer.alloc(width * height * 4)
  if (!model || !model.meshes.length || width < 1 || height < 1) return out

  const fit = modelFit(model, { targetHeight: opts.targetHeight || 1.7, yaw: opts.yaw || 0 })
  const rig = opts.rig || matchBones(model.nodes)
  const unit = rig.motionScale && rig.motionScale !== 1 ? rig.motionScale : fit.unit

  // Pick a clip when the file has one for this trick. Clips describe authored
  // motion; procedural bones remain the fallback and the board layer.
  let clip = null
  if (!opts.noClips) {
    clip = findClip(model, opts.clip || state)
    if (!clip && state === "cruise" && model.animations.length) clip = model.animations[0]
  }
  const overrides = clip ? sampleClip(clip, lt % Math.max(1e-6, clipDuration(clip) || 1e-6)) : new Map()
  const poseOverride = opts.pose || null
  if (!clip) {
    if (rig && rig.bones.hips !== undefined) {
      for (const [i, o] of proceduralTransforms(model.nodes, { ...rig, motionScale: unit }, state, lt, poseOverride)) {
        overrides.set(i, o)
      }
    }
  } else {
    mergeBoard(model.nodes, rig, state, lt, overrides, unit, poseOverride)
  }

  const animatedNodes = applyOverrides(model.nodes, overrides)
  const worlds = computeWorlds(animatedNodes, new Map())
  const jointCache = new Map()
  const jointsFor = (skin) => {
    if (!jointCache.has(skin)) jointCache.set(skin, computeJointMatrices(model, skin, worlds))
    return jointCache.get(skin)
  }

  const rigid = !clip && (!rig || rig.bones.hips === undefined)
  const rigidT = rigid
    ? rigidTransform(state, lt, poseOverride)
    : null
  const rigidMatrix = rigidT
    ? multiply(
      translation(rigidT.translation[0] * unit, rigidT.translation[1] * unit, 0),
      fromTRS([0, 0, 0], rigidT.rotation, [1, 1, 1]),
    )
    : null
  const rigidNm = rigidMatrix ? normalMatrix(rigidMatrix) : null
  const airLift = Math.max(0, (rigidT || rigidTransform(state, lt, poseOverride)).translation[1])

  const K1 = Math.min(width, height) * 1.25
  const cx = width / 2
  const cy = height / 2
  const project = (p) => {
    const z = p[2] + K2
    if (z <= 0.01) return null
    const ooz = 1 / z
    return { x: cx + K1 * ooz * p[0], y: cy - K1 * ooz * p[1], ooz }
  }
  const xf = (matrix, p) => [
    matrix[0] * p[0] + matrix[4] * p[1] + matrix[8] * p[2] + matrix[12],
    matrix[1] * p[0] + matrix[5] * p[1] + matrix[9] * p[2] + matrix[13],
    matrix[2] * p[0] + matrix[6] * p[1] + matrix[10] * p[2] + matrix[14],
  ]

  const zbuf = new Float32Array(width * height)

  // Ground shadow before the mesh, so the skater is never tinted by it.
  if (opts.shadow !== false) {
    const floor = -fit.height / 2
    const p = project([0, floor, 0])
    if (p) {
      const air = airLift
      const r = (K1 / K2) * Math.max(0.18, fit.width * 0.34) / (1 + air * 1.4)
      const shR = Math.ceil(r)
      const a0 = Math.round(90 / (1 + air * 1.2))
      for (let dy = -shR; dy <= shR; dy++) {
        for (let dx = -shR; dx <= shR; dx++) {
          const d = (dx * dx + dy * dy) / (r * r)
          if (d > 1) continue
          const px = Math.round(p.x + dx), py = Math.round(p.y + dy)
          if (px < 0 || px >= width || py < 0 || py >= height) continue
          const o = (py * width + px) * 4
          out[o] = 48; out[o + 1] = 40; out[o + 2] = 56
          out[o + 3] = Math.max(out[o + 3], Math.round(a0 * (1 - d)))
        }
      }
    }
  }

  for (const mesh of model.meshes) {
    const mat = model.materials[mesh.material] || model.materials[0] || {
      baseColor: [0.8, 0.8, 0.8, 1], texture: null, doubleSided: false, unlit: false, alphaMode: "OPAQUE",
    }
    let positions = mesh.positions
    let normals = mesh.normals
    if (mesh.skin !== null && mesh.skin !== undefined && mesh.joints) {
      const skinned = skinMesh(mesh, jointsFor(mesh.skin))
      positions = skinned.positions
      normals = skinned.normals
    } else if (mesh.node !== null && mesh.node !== undefined) {
      // Bake the owning node's world transform into non-skinned geometry.
      const w = worlds[mesh.node]
      positions = new Float32Array(mesh.positions.length)
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const p = xf(w, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]])
        positions[i] = p[0]; positions[i + 1] = p[1]; positions[i + 2] = p[2]
      }
      if (normals) {
        const nm = normalMatrix(w)
        normals = new Float32Array(normals.length)
        for (let i = 0; i < mesh.normals.length; i += 3) {
          const n = applyNormal(nm, [mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]])
          normals[i] = n[0]; normals[i + 1] = n[1]; normals[i + 2] = n[2]
        }
      }
    }

    // Final fit + optional rigid root.
    const finalPos = new Float32Array(positions.length)
    const finalNor = normals ? new Float32Array(normals.length) : null
    const fitNm = fit.normalMatrix
    for (let i = 0; i < positions.length; i += 3) {
      let p = [positions[i], positions[i + 1], positions[i + 2]]
      if (rigidMatrix) p = xf(rigidMatrix, p)
      const q = xf(fit.matrix, p)
      finalPos[i] = q[0]; finalPos[i + 1] = q[1]; finalPos[i + 2] = q[2]
      if (finalNor) {
        let n = [normals[i], normals[i + 1], normals[i + 2]]
        if (rigidNm) n = applyNormal(rigidNm, n)
        n = applyNormal(fitNm, n)
        finalNor[i] = n[0]; finalNor[i + 1] = n[1]; finalNor[i + 2] = n[2]
      }
    }

    const idx = mesh.indices
    for (let t = 0; t < idx.length; t += 3) {
      const ia = idx[t] * 3, ib = idx[t + 1] * 3, ic = idx[t + 2] * 3
      const pa = [finalPos[ia], finalPos[ia + 1], finalPos[ia + 2]]
      const pb = [finalPos[ib], finalPos[ib + 1], finalPos[ib + 2]]
      const pc = [finalPos[ic], finalPos[ic + 1], finalPos[ic + 2]]
      const A = project(pa), B = project(pb), C = project(pc)
      if (!A || !B || !C) continue

      let na, nb, nc
      if (finalNor) {
        na = [finalNor[ia], finalNor[ia + 1], finalNor[ia + 2]]
        nb = [finalNor[ib], finalNor[ib + 1], finalNor[ib + 2]]
        nc = [finalNor[ic], finalNor[ic + 1], finalNor[ic + 2]]
      } else {
        const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2]
        const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2]
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
        const l = Math.hypot(nx, ny, nz) || 1
        nx /= l; ny /= l; nz /= l
        na = nb = nc = [nx, ny, nz]
      }
      const shade = (n) => {
        if (mat.unlit) return 1
        const d1 = Math.max(0, n[0] * LIGHT_A[0] + n[1] * LIGHT_A[1] + n[2] * LIGHT_A[2])
        const d2 = Math.max(0, n[0] * LIGHT_B[0] + n[1] * LIGHT_B[1] + n[2] * LIGHT_B[2])
        // Higher ambient than the first pass: at pet size the old 0.22 floor
        // crushed dark game textures (black shirt, denim) into a silhouette.
        return Math.min(1, 0.34 + 0.62 * d1 + 0.2 * d2)
      }
      const vcol = mesh.colors || null
      const color = (i) => vcol
        ? [vcol[i] * mat.baseColor[0], vcol[i + 1] * mat.baseColor[1], vcol[i + 2] * mat.baseColor[2]]
        : [mat.baseColor[0], mat.baseColor[1], mat.baseColor[2]]
      const ca = color(ia), cb = color(ib), cc = color(ic)
      const uv = mesh.uvs
      const uvA = uv ? [uv[ia / 3 * 2], uv[ia / 3 * 2 + 1]] : [0, 0]
      const uvB = uv ? [uv[ib / 3 * 2], uv[ib / 3 * 2 + 1]] : [0, 0]
      const uvC = uv ? [uv[ic / 3 * 2], uv[ic / 3 * 2 + 1]] : [0, 0]
      const alpha = mat.baseColor[3]
      drawTriangle(out, zbuf, width, height,
        { ...A, r: ca[0], g: ca[1], b: ca[2], a: alpha, shade: shade(na), u: uvA[0], v: uvA[1] },
        { ...B, r: cb[0], g: cb[1], b: cb[2], a: alpha, shade: shade(nb), u: uvB[0], v: uvB[1] },
        { ...C, r: cc[0], g: cc[1], b: cc[2], a: alpha, shade: shade(nc), u: uvC[0], v: uvC[1] },
        mat, !mat.doubleSided)
    }
  }

  return out
}
