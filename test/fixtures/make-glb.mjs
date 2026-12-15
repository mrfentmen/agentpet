#!/usr/bin/env node
/**
 * Synthetic GLB fixtures. No external assets, no licences to worry about.
 *
 * The skinned fixture is a two-bone box: lower vertices ride the root joint,
 * upper vertices ride the child joint, and one animation rotates the child.
 * That is enough to prove accessors, inverse bind matrices, joint indexing,
 * weight normalization and clip sampling end to end.
 */

import { writeFileSync } from "node:fs"

const FLOAT = 5126
const USHORT = 5123
const UBYTE = 5121

function pad4(n) {
  return (4 - (n % 4)) % 4
}

function asBuffer(parts) {
  const chunks = []
  let offset = 0
  const views = []
  for (const part of parts) {
    const data = Buffer.isBuffer(part) ? part : Buffer.from(part.buffer, part.byteOffset, part.byteLength)
    const pad = pad4(data.length)
    views.push({ byteOffset: offset, byteLength: data.length })
    chunks.push(data)
    if (pad) chunks.push(Buffer.alloc(pad))
    offset += data.length + pad
  }
  return { bin: Buffer.concat(chunks), views, byteLength: offset }
}

export function packGlb(json, bin) {
  return glb(json, bin)
}

function glb(json, bin) {
  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8")
  const jsonPad = pad4(jsonBytes.length)
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)])
  const binPad = pad4(bin.length)
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad)])
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length
  const out = Buffer.alloc(total)
  out.writeUInt32LE(0x46546c67, 0)
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(total, 8)
  out.writeUInt32LE(jsonChunk.length, 12)
  out.writeUInt32LE(0x4e4f534a, 16)
  jsonChunk.copy(out, 20)
  let off = 20 + jsonChunk.length
  out.writeUInt32LE(binChunk.length, off)
  out.writeUInt32LE(0x004e4942, off + 4)
  binChunk.copy(out, off + 8)
  return out
}

const CUBE_POS = new Float32Array([
  -0.25, 0, -0.2, 0.25, 0, -0.2, 0.25, 0, 0.2, -0.25, 0, 0.2,
  -0.25, 1.5, -0.2, 0.25, 1.5, -0.2, 0.25, 1.5, 0.2, -0.25, 1.5, 0.2,
])
const CUBE_NOR = (() => {
  const n = new Float32Array(CUBE_POS.length)
  for (let i = 0; i < CUBE_POS.length; i += 3) {
    const x = CUBE_POS[i], y = CUBE_POS[i + 1] - 0.75, z = CUBE_POS[i + 2]
    const l = Math.hypot(x, y, z) || 1
    n[i] = x / l; n[i + 1] = y / l; n[i + 2] = z / l
  }
  return n
})()
const CUBE_IDX = new Uint16Array([
  3, 2, 6, 3, 6, 7,
  1, 0, 4, 1, 4, 5,
  2, 1, 5, 2, 5, 6,
  0, 3, 7, 0, 7, 4,
  4, 5, 6, 4, 6, 7,
  0, 3, 2, 0, 2, 1,
])
const CUBE_JOINTS = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
])
const CUBE_WEIGHTS = new Float32Array([
  1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
])
const IBM = new Float32Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1.5, 0, 1,
])
const ANIM_TIMES = new Float32Array([0, 1])
const ANIM_ROTS = new Float32Array([
  0, 0, 0, 1,
  0, 0, Math.SQRT1_2, Math.SQRT1_2,
])

/** Static, unskinned cube. */
export function makeCubeGlb() {
  const parts = [CUBE_POS, CUBE_NOR, CUBE_IDX]
  const { bin, views } = asBuffer(parts)
  const json = {
    asset: { version: "2.0", generator: "agentpet-test-fixture" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Cube", mesh: 0 }],
    meshes: [{ name: "Cube", primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: "Red", pbrMetallicRoughness: { baseColorFactor: [0.9, 0.2, 0.15, 1] } }],
    accessors: [
      { bufferView: 0, componentType: FLOAT, count: 8, type: "VEC3" },
      { bufferView: 1, componentType: FLOAT, count: 8, type: "VEC3" },
      { bufferView: 2, componentType: USHORT, count: 36, type: "SCALAR" },
    ],
    bufferViews: views.map((v) => ({ buffer: 0, ...v })),
    buffers: [{ byteLength: bin.length }],
  }
  return glb(json, bin)
}

/** Two-bone skinned cube with one rotation clip. */
export function makeSkinnedGlb() {
  const parts = [CUBE_POS, CUBE_NOR, CUBE_IDX, CUBE_JOINTS, CUBE_WEIGHTS, IBM, ANIM_TIMES, ANIM_ROTS]
  const { bin, views } = asBuffer(parts)
  const v = (i) => ({ buffer: 0, byteOffset: views[i].byteOffset, byteLength: views[i].byteLength })
  const json = {
    asset: { version: "2.0", generator: "agentpet-test-fixture" },
    scene: 0,
    scenes: [{ nodes: [0, 2] }],
    nodes: [
      { name: "Hips", translation: [0, 0, 0], children: [1] },
      { name: "Spine", translation: [0, 1.5, 0] },
      { name: "Body", mesh: 0, skin: 0 },
    ],
    meshes: [{
      name: "Body",
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1, JOINTS_0: 3, WEIGHTS_0: 4 },
        indices: 2,
        material: 0,
      }],
    }],
    skins: [{ name: "SkaterRig", joints: [0, 1], inverseBindMatrices: 5, skeleton: 0 }],
    animations: [{
      name: "ollie",
      samplers: [{ input: 6, output: 7, interpolation: "LINEAR" }],
      channels: [{ sampler: 0, target: { node: 1, path: "rotation" } }],
    }],
    materials: [{ name: "Blue", pbrMetallicRoughness: { baseColorFactor: [0.2, 0.5, 0.9, 1] } }],
    accessors: [
      { bufferView: 0, componentType: FLOAT, count: 8, type: "VEC3" },
      { bufferView: 1, componentType: FLOAT, count: 8, type: "VEC3" },
      { bufferView: 2, componentType: USHORT, count: 36, type: "SCALAR" },
      { bufferView: 3, componentType: UBYTE, count: 8, type: "VEC4" },
      { bufferView: 4, componentType: FLOAT, count: 8, type: "VEC4" },
      { bufferView: 5, componentType: FLOAT, count: 2, type: "MAT4" },
      { bufferView: 6, componentType: FLOAT, count: 2, type: "SCALAR" },
      { bufferView: 7, componentType: FLOAT, count: 2, type: "VEC4" },
    ],
    bufferViews: [v(0), v(1), v(2), v(3), v(4), v(5), v(6), v(7)],
    buffers: [{ byteLength: bin.length }],
  }
  return glb(json, bin)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2] || "/tmp/agentpet-fixture.glb"
  writeFileSync(out, process.argv.includes("--skinned") ? makeSkinnedGlb() : makeCubeGlb())
  console.log(`wrote ${out}`)
}
