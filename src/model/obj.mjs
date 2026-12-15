/**
 * OBJ + MTL -> normalized Model.
 *
 * OBJ is a text format with global vertex pools and per-corner face indices.
 * The renderer wants one flat triangle mesh per group/material, so every face
 * corner becomes its own vertex. That costs a little memory and buys correct
 * per-face normals/UVs and trivial negative-index handling.
 */

import { computeBounds, emptyMaterial, emptyModel } from "./types.mjs"

const num = (s) => {
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function readColor(parts) {
  // v x y z r g b
  if (parts.length < 7) return null
  const rgb = parts.slice(4, 7).map(num)
  if (rgb.some((v) => v === null)) return null
  const scale = rgb.some((v) => v > 1) ? 1 / 255 : 1
  return rgb.map((v) => Math.max(0, Math.min(1, v * scale)))
}

/** Resolve an OBJ index: 1-based positive, or -1 = last. */
function resolve(index, count) {
  if (!Number.isInteger(index) || index === 0) return null
  const i = index > 0 ? index - 1 : count + index
  return i >= 0 && i < count ? i : null
}

/**
 * Parse a .mtl document. Texture names are returned but not loaded: the file
 * loader owns resolution relative to the OBJ directory.
 */
export function parseMtl(text) {
  const out = new Map()
  let current = null
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim()
    if (!line) continue
    const parts = line.split(/\s+/)
    const key = parts[0]
    if (key === "newmtl") {
      const name = parts.slice(1).join(" ") || "material"
      current = {
        name,
        baseColor: [0.78, 0.78, 0.78, 1],
        textureName: null,
        doubleSided: false,
        unlit: false,
      }
      out.set(name, current)
    } else if (!current) {
      continue
    } else if (key === "Kd") {
      const rgb = parts.slice(1, 4).map(num)
      if (rgb.every((v) => v !== null)) {
        const scale = rgb.some((v) => v > 1) ? 1 / 255 : 1
        for (let i = 0; i < 3; i++) current.baseColor[i] = Math.max(0, Math.min(1, rgb[i] * scale))
      }
    } else if (key === "d") {
      const v = num(parts[1])
      if (v !== null) current.baseColor[3] = Math.max(0, Math.min(1, v))
    } else if (key === "Tr") {
      const v = num(parts[1])
      if (v !== null) current.baseColor[3] = Math.max(0, Math.min(1, 1 - v))
    } else if (key === "map_Kd") {
      // Map options (e.g. -s 1 1 1) precede the filename; the last token wins.
      const name = parts[parts.length - 1]
      if (name && !name.startsWith("-")) current.textureName = name
    } else if (key === "illum") {
      current.unlit = Number(parts[1]) === 0
    } else if (key === "doubleSided" || key === "double_sided") {
      current.doubleSided = String(parts[1] ?? "1") !== "0"
    }
  }
  return out
}

function makeBuilder(name, material, vcount) {
  return {
    name,
    material,
    positions: [],
    normals: [],
    uvs: [],
    colors: null,
    indices: [],
    hasNormals: true,
    hasUvs: true,
    vcount,
  }
}

function pushVertex(b, p, color, n, uv) {
  b.positions.push(p[0], p[1], p[2])
  if (color && !b.colors) b.colors = new Array(b.vcount * 3).fill(1)
  if (b.colors) {
    if (color) b.colors.push(color[0], color[1], color[2])
    else b.colors.push(1, 1, 1)
  }
  if (n) b.normals.push(n[0], n[1], n[2])
  else { b.normals.push(0, 0, 0); b.hasNormals = false }
  if (uv) b.uvs.push(uv[0], uv[1])
  else { b.uvs.push(0, 0); b.hasUvs = false }
  b.vcount++
  return b.vcount - 1
}

/**
 * Many OBJ exports carry no `vn` lines at all, so the renderer would fall back
 * to per-face normals. Those depend on triangle winding, and a file whose
 * winding is clockwise renders almost black. Average area-weighted corner
 * normals per position and flip the winding when the mesh volume is negative.
 */
function addGeneratedNormals(mesh, model, center) {
  const positions = mesh.positions
  const indices = mesh.indices
  const count = positions.length / 3
  const key = (i) => `${Math.round(positions[i * 3] * 1e5)},${Math.round(positions[i * 3 + 1] * 1e5)},${Math.round(positions[i * 3 + 2] * 1e5)}`

  // Open shells (a shirt, a face patch) have no signed volume, so orient by a
  // vote: an outward normal points away from the character's centre. Summing
  // area-weighted dot products keeps a few small flipped faces from winning.
  let vote = 0
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2]
    const ux = positions[b] - ax, uy = positions[b + 1] - ay, uz = positions[b + 2] - az
    const vx = positions[c] - ax, vy = positions[c + 1] - ay, vz = positions[c + 2] - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const mx = (ax + positions[b] + positions[c]) / 3 - center[0]
    const my = (ay + positions[b + 1] + positions[c + 1]) / 3 - center[1]
    const mz = (az + positions[b + 2] + positions[c + 2]) / 3 - center[2]
    vote += nx * mx + ny * my + nz * mz
  }
  const flipped = vote < 0
  if (flipped) {
    for (let t = 0; t < indices.length; t += 3) {
      const swap = indices[t + 1]
      indices[t + 1] = indices[t + 2]
      indices[t + 2] = swap
    }
    model.warnings.push(`mesh ${mesh.name}: clockwise winding corrected`)
  }

  const sum = new Map()
  const add = (i, nx, ny, nz) => {
    const k = key(i)
    const acc = sum.get(k) || [0, 0, 0]
    acc[0] += nx; acc[1] += ny; acc[2] += nz
    sum.set(k, acc)
  }
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t], ib = indices[t + 1], ic = indices[t + 2]
    const ax = positions[ia * 3], ay = positions[ia * 3 + 1], az = positions[ia * 3 + 2]
    const ux = positions[ib * 3] - ax, uy = positions[ib * 3 + 1] - ay, uz = positions[ib * 3 + 2] - az
    const vx = positions[ic * 3] - ax, vy = positions[ic * 3 + 1] - ay, vz = positions[ic * 3 + 2] - az
    // Area-weighted: the cross product length is twice the triangle area.
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    add(ia, nx, ny, nz)
    add(ib, nx, ny, nz)
    add(ic, nx, ny, nz)
  }

  const normals = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const acc = sum.get(key(i))
    const l = acc ? Math.hypot(acc[0], acc[1], acc[2]) : 0
    if (l > 1e-12) {
      normals[i * 3] = acc[0] / l
      normals[i * 3 + 1] = acc[1] / l
      normals[i * 3 + 2] = acc[2] / l
    } else {
      normals[i * 3 + 1] = 1
    }
  }
  mesh.normals = normals
  return flipped
}

function flush(b, model, materialIndex) {
  if (!b || b.indices.length === 0) return
  const mesh = {
    name: b.name || "mesh",
    positions: new Float32Array(b.positions),
    normals: b.hasNormals ? new Float32Array(b.normals) : null,
    uvs: b.hasUvs ? new Float32Array(b.uvs) : null,
    indices: new Uint32Array(b.indices),
    material: materialIndex,
    node: null,
    skin: null,
    joints: null,
    weights: null,
  }
  if (b.colors) mesh.colors = new Float32Array(b.colors)
  model.meshes.push(mesh)
}

/**
 * Parse an OBJ document into { model, mtllibs }. Malformed lines are skipped;
 * a file with no faces is an error because there is nothing to render.
 */
export function parseObj(text, { name = "model", source = "" } = {}) {
  const model = emptyModel({ name, source, format: "obj" })
  model.warnings = []
  const positions = []
  const colors = []
  const uvs = []
  const normals = []
  const mtllibs = []
  const materialIndex = new Map()
  const material = (matName) => {
    const key = matName || "default"
    if (!materialIndex.has(key)) {
      materialIndex.set(key, model.materials.length)
      model.materials.push(emptyMaterial(key))
    }
    return materialIndex.get(key)
  }

  let group = name
  let currentMaterial = "default"
  let builder = makeBuilder(group, -1, 0)

  const start = (nextGroup, nextMaterial) => {
    flush(builder, model, builder.material)
    builder = makeBuilder(nextGroup || group, nextMaterial ? material(nextMaterial) : material(currentMaterial), 0)
  }

  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim()
    if (!line) continue
    const parts = line.split(/\s+/)
    const key = parts[0]

    if (key === "v") {
      const p = parts.slice(1, 4).map(num)
      if (p.length === 3 && p.every((v) => v !== null)) {
        positions.push(p)
        colors.push(readColor(parts))
      }
    } else if (key === "vt") {
      const uv = parts.slice(1, 3).map(num)
      if (uv.length >= 1 && uv[0] !== null) uvs.push([uv[0], uv[1] ?? 0])
    } else if (key === "vn") {
      const n = parts.slice(1, 4).map(num)
      if (n.length === 3 && n.every((v) => v !== null)) normals.push(n)
    } else if (key === "o" || key === "g") {
      group = parts.slice(1).join(" ") || group
      start(group, currentMaterial)
    } else if (key === "usemtl") {
      const next = parts.slice(1).join(" ") || "default"
      if (next !== currentMaterial) {
        currentMaterial = next
        start(group, currentMaterial)
      }
    } else if (key === "mtllib") {
      for (const lib of parts.slice(1)) if (lib) mtllibs.push(lib)
    } else if (key === "f") {
      if (builder.material < 0) builder.material = material(currentMaterial)
      const corners = []
      for (const token of parts.slice(1)) {
        const [vi, ti, ni] = token.split("/")
        const v = resolve(Number(vi), positions.length)
        if (v === null) continue
        const t = ti === undefined || ti === "" ? null : resolve(Number(ti), uvs.length)
        const n = ni === undefined || ni === "" ? null : resolve(Number(ni), normals.length)
        corners.push({ p: positions[v], c: colors[v], n: t === null && n === null ? null : n === null ? null : normals[n], uv: t === null ? null : uvs[t] })
      }
      if (corners.length < 3) continue
      const base = builder.vcount
      for (const c of corners) pushVertex(builder, c.p, c.c, c.n, c.uv)
      for (let i = 1; i < corners.length - 1; i++) builder.indices.push(base, base + i, base + i + 1)
      // A face corner with normals but no UV (or vice versa) must invalidate
      // the whole attribute stream, not just that corner.
      if (corners.some((c) => !c.n)) builder.hasNormals = false
      if (corners.some((c) => !c.uv)) builder.hasUvs = false
    }
  }
  flush(builder, model, builder.material)

  if (model.meshes.length === 0) throw new Error(`OBJ has no usable faces: ${source || name}`)
  computeBounds(model)
  const center = [0, 1, 2].map((k) => (model.bounds.min[k] + model.bounds.max[k]) / 2)
  for (const mesh of model.meshes) {
    if (!mesh.normals) addGeneratedNormals(mesh, model, center)
  }
  return { model, mtllibs }
}
