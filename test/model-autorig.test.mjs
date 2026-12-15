#!/usr/bin/env node
/**
 * Auto-rig tests. The character is a generated box humanoid, never an asset.
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadModel, loadModelCached, clearModelCache } from "../src/model/load.mjs"
import { autorigHumanoid } from "../src/model/autorig.mjs"
import { matchBones } from "../src/model/rig.mjs"
import { worldMatrices } from "../src/model/gltf.mjs"
import { computeJointMatrices, skinMesh } from "../src/model/skin.mjs"
import { renderModel } from "../src/model/render.mjs"
import { modelStats } from "../src/model/types.mjs"
import { personObj } from "./fixtures/make-obj.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }
const here = fileURLToPath(new URL(".", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "agentpet-autorig-"))

const visible = (buf) => {
  let n = 0
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 0) n++
  return n
}

try {
  const file = join(dir, "box-man.obj")
  writeFileSync(file, personObj())

  // ---- a plain OBJ stays static -----------------------------------------
  const plain = await loadModel(file)
  assert.equal(plain.skins.length, 0)
  assert.equal(plain.nodes.length, 0)
  assert.ok(plain.meshes[0].normals, "OBJ without vn gets generated normals")
  const plainFrame = renderModel(plain, 96, 96, "cruise", 0.4)
  assert.ok(visible(plainFrame) > 300)
  const plainMove = renderModel(plain, 96, 96, "ollie", 0.8)
  ok("static OBJ loads with generated normals and a rigid pose")

  // ---- auto-rig ----------------------------------------------------------
  clearModelCache()
  const rigged = await loadModel(file, { autorig: true })
  const stats = modelStats(rigged)
  assert.equal(stats.skins, 1)
  assert.equal(stats.joints, 18)
  assert.equal(stats.nodes, 18)
  assert.equal(stats.meshes, 7, "six body boxes plus the board")
  const board = rigged.meshes.find((m) => m.name === "board")
  assert.ok(board, "a skateboard mesh is generated")
  assert.equal(board.skin, 0)
  const rig = matchBones(rigged.nodes)
  for (const key of ["hips", "spine", "chest", "head", "upperArmL", "upperArmR", "thighL", "shinR", "footL", "board"]) {
    assert.ok(rig.bones[key] !== undefined, `${key} should be matched`)
  }

  // Weights are normalized and skinning at rest reproduces the bind mesh.
  for (const mesh of rigged.meshes) {
    const count = mesh.positions.length / 3
    for (let v = 0; v < count; v++) {
      const sum = mesh.weights[v * 4] + mesh.weights[v * 4 + 1] + mesh.weights[v * 4 + 2] + mesh.weights[v * 4 + 3]
      assert.ok(Math.abs(sum - 1) < 1e-4, `vertex ${v} weights sum to ${sum}`)
    }
  }
  const worlds = worldMatrices(rigged.nodes)
  const jm = computeJointMatrices(rigged, 0, worlds)
  for (const mesh of rigged.meshes) {
    const rest = skinMesh(mesh, jm)
    for (let i = 0; i < mesh.positions.length; i++) {
      assert.ok(Math.abs(rest.positions[i] - mesh.positions[i]) < 1e-4, `${mesh.name} rest pose drifted at ${i}`)
    }
  }
  ok("auto-rig builds 18 joints, matches bones, normalizes weights and binds exactly")

  // The A-pose is baked into the bind mesh: the arm box should now be taller
  // (rotated down) instead of lying flat along X.
  const armL = rigged.meshes.find((m) => m.name === "armL")
  let armMinY = Infinity, armMaxY = -Infinity
  for (let i = 1; i < armL.positions.length; i += 3) {
    armMinY = Math.min(armMinY, armL.positions[i])
    armMaxY = Math.max(armMaxY, armL.positions[i])
  }
  assert.ok(armMaxY - armMinY > 0.4, `A-posed arm should span vertically (got ${(armMaxY - armMinY).toFixed(2)})`)
  ok("T-pose is relaxed into an A-pose by bending the bind mesh")

  const cruise = renderModel(rigged, 128, 128, "cruise", 0.4)
  const ollie = renderModel(rigged, 128, 128, "ollie", 0.8)
  assert.ok(visible(cruise) > 400)
  assert.notDeepEqual(cruise, ollie)
  ok("posing the auto-rig changes the rendered frame")

  // ---- cache + guards ----------------------------------------------------
  const cachedPlain = await loadModelCached(file)
  const cachedRigged = await loadModelCached(file, { autorig: true })
  assert.equal(cachedPlain.skins.length, 0)
  assert.equal(cachedRigged.skins.length, 1, "the cache key includes the autorig flag")
  assert.throws(() => autorigHumanoid(cachedRigged), /already has a skin/)
  ok("cache keys separate rigged and unrigged loads; double-rigging is refused")

  // ---- CLI ---------------------------------------------------------------
  const json = execFileSync(process.execPath, [join(here, "..", "pet.mjs"), "model", "info", file, "--autorig", "--json"], { encoding: "utf8" })
  const report = JSON.parse(json)
  assert.equal(report.skins, 1)
  assert.equal(report.joints, 18)
  assert.ok(report.rig.bones.hips, "CLI reports matched bones")
  ok("pet model info --autorig reports the generated rig")

  console.log(`\nAUTORIG PASS — ${checks} checks`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
