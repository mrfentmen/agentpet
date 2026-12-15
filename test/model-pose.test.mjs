#!/usr/bin/env node
/**
 * Rig/pose/skin/render tests for the mesh pipeline. These use the procedural
 * cube fixtures, so a failure points at our math rather than at an asset.
 */

import assert from "node:assert/strict"
import { writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeCubeGlb, makeSkinnedGlb } from "./fixtures/make-glb.mjs"
import { loadGltfFile } from "../src/model/gltf.mjs"
import { matchBones, describeRig } from "../src/model/rig.mjs"
import { proceduralTransforms, rigidTransform } from "../src/model/pose.mjs"
import { skinMesh } from "../src/model/skin.mjs"
import { modelFit, renderModel } from "../src/model/render.mjs"
import { DUR, TRICK_NAMES } from "../src/skater.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }
const dir = mkdtempSync(join(tmpdir(), "agentpet-pose-"))
const hash = (buf) => {
  let h = 2166136261 >>> 0
  for (let i = 0; i < buf.length; i++) { h ^= buf[i]; h = Math.imul(h, 16777619) >>> 0 }
  return h
}

try {
  const names = [
    "Hips", "Spine", "Chest", "Neck", "Head",
    "mixamorig:LeftArm", "mixamorig:RightArm", "mixamorig:LeftForeArm", "mixamorig:RightForeArm",
    "mixamorig:LeftHand", "mixamorig:RightHand",
    "mixamorig:LeftUpLeg", "mixamorig:RightUpLeg", "mixamorig:LeftLeg", "mixamorig:RightLeg",
    "mixamorig:LeftFoot", "mixamorig:RightFoot", "Deck",
  ]
  const nodes = names.map((name) => ({
    name, parent: -1, translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    matrix: null, mesh: null, skin: null,
  }))
  const rig = matchBones(nodes)
  assert.equal(Object.keys(rig.matched).length, 18)
  assert.equal(rig.matched.thighL, "mixamorig:LeftUpLeg")
  assert.equal(rig.matched.shinL, "mixamorig:LeftLeg")
  assert.equal(rig.matched.board, "Deck")
  assert.equal(rig.axes.upperArmL, "z")
  ok("bone heuristic maps every semantic joint and keeps arm/leg axes distinct")

  const cruise = proceduralTransforms(nodes, rig, "cruise", 0.5)
  const ollie = proceduralTransforms(nodes, rig, "ollie", 0.5)
  assert.ok(cruise.has(rig.bones.hips))
  assert.ok(ollie.has(rig.bones.hips))
  assert.notDeepEqual([...cruise.get(rig.bones.hips).rotation], [...ollie.get(rig.bones.hips).rotation])
  assert.ok(ollie.has(rig.bones.board))
  assert.ok(ollie.get(rig.bones.board).rotation.some((v, i) => Math.abs(v - [0, 0, 0, 1][i]) > 1e-6))
  ok("procedural trick pose drives hips, limbs and board")

  const rigidA = rigidTransform("cruise", 0.5)
  const rigidB = rigidTransform("bail", 0.9)
  assert.notDeepEqual(rigidA.translation, rigidB.translation)
  assert.notDeepEqual(rigidA.rotation, rigidB.rotation)
  ok("unrigged fallback still has distinct root motion per trick")

  // ---- weight normalization ----------------------------------------------
  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const shifted = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1])
  const mesh = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    joints: new Uint16Array([0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]),
    weights: new Float32Array([0.5, 0.5, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0]),
  }
  const skinned = skinMesh(mesh, [identity, shifted])
  assert.ok(skinned.positions.every(Number.isFinite))
  assert.ok(Math.abs(skinned.positions[0] - 0.5) < 1e-6, `expected blended x=0.5, got ${skinned.positions[0]}`)
  assert.ok(Math.abs(skinned.positions[3] - 1) < 1e-6, "zero weights fall back to the first joint")
  assert.ok(Math.abs(skinned.positions[6] - 3) < 1e-6, "weights summing to 2 are normalized")
  ok("skin weights are normalized; zero-weight vertices fall back to joint 0")

  const fit = modelFit({ bounds: { min: [0, 0, 0], max: [1, 3, 1] } }, { targetHeight: 1.7 })
  assert.ok(Math.abs(fit.height - 1.7) < 1e-6)
  assert.ok(Math.abs(fit.unit - 3 / 1.7) < 1e-6)
  const yaw = modelFit({ bounds: { min: [0, 0, 0], max: [1, 3, 1] } }, { targetHeight: 1.7, yaw: Math.PI / 2 })
  assert.notDeepEqual([...fit.matrix], [...yaw.matrix])
  ok("fit camera normalizes height and applies yaw")

  // ---- renderer distinctness ---------------------------------------------
  const cubePath = join(dir, "cube.glb")
  writeFileSync(cubePath, makeCubeGlb())
  const cube = await loadGltfFile(cubePath)
  const cubeRig = matchBones(cube.nodes)
  const hashes = new Set()
  for (const state of TRICK_NAMES) {
    const buf = renderModel(cube, 96, 96, state, DUR[state] * 0.5, { rig: cubeRig })
    hashes.add(hash(buf))
  }
  assert.ok(hashes.size >= 15, `only ${hashes.size}/${TRICK_NAMES.length} distinct cube frames`)
  ok(`every trick gets a distinct unrigged frame (${hashes.size}/${TRICK_NAMES.length})`)

  const skinPath = join(dir, "skinned.glb")
  writeFileSync(skinPath, makeSkinnedGlb())
  const skinnedModel = await loadGltfFile(skinPath)
  const skRig = matchBones(skinnedModel.nodes)
  const skHashes = new Set()
  for (const state of TRICK_NAMES) {
    const buf = renderModel(skinnedModel, 96, 96, state, DUR[state] * 0.5, { rig: skRig, noClips: true })
    skHashes.add(hash(buf))
  }
  assert.ok(skHashes.size >= 10, `only ${skHashes.size}/${TRICK_NAMES.length} distinct skinned frames`)
  ok(`procedural bones give distinct skinned frames (${skHashes.size}/${TRICK_NAMES.length})`)

  // ---- speed -------------------------------------------------------------
  const t0 = performance.now()
  for (let i = 0; i < 60; i++) renderModel(cube, 224, 224, "ollie", 0.4, { rig: cubeRig })
  const ms = performance.now() - t0
  assert.ok(ms < 3000, `60 frames took ${ms.toFixed(0)}ms`)
  ok(`224px cube render stays interactive (${(ms / 60).toFixed(1)}ms/frame)`)

  // Dense static mesh: the box skater is trivial; a real character is not.
  const gridN = 50
  const gv = [], gn = [], gi = []
  for (let y = 0; y <= gridN; y++) {
    for (let x = 0; x <= gridN; x++) {
      gv.push((x / gridN - 0.5) * 1.2, (y / gridN - 0.5) * 1.6, 0)
      gn.push(0, 0, 1)
    }
  }
  for (let y = 0; y < gridN; y++) {
    for (let x = 0; x < gridN; x++) {
      const a = y * (gridN + 1) + x, b = a + 1, c = a + gridN + 1, d = c + 1
      gi.push(a, b, c, b, d, c)
    }
  }
  const grid = {
    version: 1, name: "grid", format: "test",
    meshes: [{
      name: "grid", positions: new Float32Array(gv), normals: new Float32Array(gn), uvs: null,
      indices: new Uint32Array(gi), material: 0, node: null, skin: null, joints: null, weights: null,
    }],
    materials: [{ name: "m", baseColor: [0.4, 0.8, 1, 1], texture: null, doubleSided: false, unlit: false }],
    nodes: [], skins: [], animations: [],
    bounds: { min: [-0.6, -0.8, 0], max: [0.6, 0.8, 0] }, defaultScene: 0,
  }
  const g0 = performance.now()
  let gridFrame
  for (let i = 0; i < 5; i++) gridFrame = renderModel(grid, 224, 224, "ollie", 0.4)
  const gms = (performance.now() - g0) / 5
  let gridVisible = 0
  for (let i = 3; i < gridFrame.length; i += 4) if (gridFrame[i] > 0) gridVisible++
  assert.ok(gridVisible > 1000, `dense mesh rendered ${gridVisible} pixels`)
  assert.ok(gms < 100, `5k-triangle frame took ${gms.toFixed(1)}ms`)
  ok(`5k-triangle 224px mesh renders in ${gms.toFixed(1)}ms/frame`)

  assert.ok(describeRig(rig).includes("hips=Hips"))
  console.log(`\nMODEL POSE PASS — ${checks} checks`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
