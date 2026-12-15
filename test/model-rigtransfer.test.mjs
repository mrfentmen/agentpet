#!/usr/bin/env node
/**
 * Rig-transfer tests: bind a static OBJ to a downloaded skeleton + clips.
 *
 * The donor is the synthetic two-bone GLB fixture and the target is the
 * generated box humanoid, so nothing here depends on a licensed asset.
 */

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeCubeGlb, makeSkinnedGlb } from "./fixtures/make-glb.mjs"
import { personObj } from "./fixtures/make-obj.mjs"
import { bindToDonorRig } from "../src/model/rigtransfer.mjs"
import { loadModel } from "../src/model/load.mjs"
import { worldMatrices } from "../src/model/gltf.mjs"
import { computeJointMatrices, skinMesh } from "../src/model/skin.mjs"
import { modelStats } from "../src/model/types.mjs"
import { renderModel } from "../src/model/render.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }
const here = fileURLToPath(new URL(".", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "agentpet-rigtransfer-"))
const hash = (buf) => {
  let h = 2166136261 >>> 0
  for (let i = 0; i < buf.length; i++) { h ^= buf[i]; h = Math.imul(h, 16777619) >>> 0 }
  return h
}

try {
  const targetPath = join(dir, "box-man.obj")
  const donorPath = join(dir, "donor.glb")
  const staticPath = join(dir, "static.glb")
  writeFileSync(targetPath, personObj())
  writeFileSync(donorPath, makeSkinnedGlb())
  writeFileSync(staticPath, makeCubeGlb())

  const target = await loadModel(targetPath)
  const donor = await loadModel(donorPath)
  assert.equal(target.skins.length, 0)

  // A translation channel proves the bone-length guard: moving a placeholder
  // joint to the donor's proportions would tear the mesh, so it is dropped.
  donor.animations[0].channels.push({
    node: 1,
    path: "translation",
    times: new Float32Array([0, 1]),
    values: new Float32Array([0, 0, 0, 0, 0.5, 0, 0]),
    interpolation: "LINEAR",
    itemSize: 3,
  })

  // ---- bind ---------------------------------------------------------------
  bindToDonorRig(target, donor)
  const stats = modelStats(target)
  assert.equal(stats.skins, 1)
  assert.equal(stats.joints, 2, "the donor's two joints are reused")
  assert.equal(stats.nodes, 2)
  assert.equal(stats.animations.length, 1, "the donor's clip is copied")
  assert.equal(stats.animations[0].name, "ollie")
  assert.equal(target.meshes.every((m) => m.skin === 0), true)
  assert.ok(target.warnings.some((w) => w.includes("bound 2 donor joints")))
  assert.ok(target.warnings.some((w) => w.includes("copied 1 clip")))
  assert.ok(target.warnings.some((w) => w.includes("translation/scale channels dropped")))
  ok("static OBJ binds to the donor skeleton and copies its clip")

  // The retargeted skeleton is scaled into the target's bounds, not left at
  // the donor's size.
  const root = target.nodes[0]
  const spine = target.nodes[1]
  assert.ok(Math.abs(spine.translation[1] - 1.74) < 0.05, `spine offset ${spine.translation[1]}`)
  assert.deepEqual(root.translation, [0, 0, 0])
  ok("donor joints are rescaled to the target's height")

  // ---- rest pose round-trip ----------------------------------------------
  const worlds = worldMatrices(target.nodes)
  const jm = computeJointMatrices(target, 0, worlds)
  for (const mesh of target.meshes) {
    const count = mesh.positions.length / 3
    const rest = skinMesh(mesh, jm)
    for (let i = 0; i < mesh.positions.length; i++) {
      assert.ok(Math.abs(rest.positions[i] - mesh.positions[i]) < 1e-4, `${mesh.name} rest pose drifted at ${i}`)
    }
    for (let v = 0; v < count; v++) {
      const base = v * 4
      const sum = mesh.weights[base] + mesh.weights[base + 1] + mesh.weights[base + 2] + mesh.weights[base + 3]
      assert.ok(Math.abs(sum - 1) < 1e-4, `vertex ${v} weights sum to ${sum}`)
    }
  }
  ok("distance weights are normalized and bind exactly at rest")

  // A two-bone collinear donor can only ever point along one line (the root
  // segment covers the body), so prove the spread with a real 18-joint donor.
  const humanoidDonor = await loadModel(targetPath, { autorig: true })
  const spread = await loadModel(targetPath)
  bindToDonorRig(spread, humanoidDonor)
  const used = new Set()
  for (const mesh of spread.meshes) {
    const count = mesh.positions.length / 3
    for (let v = 0; v < count; v += 4) {
      let best = 0
      for (let k = 1; k < 4; k++) if (mesh.weights[v * 4 + k] > mesh.weights[v * 4 + best]) best = k
      used.add(mesh.joints[v * 4 + best])
    }
  }
  assert.ok(used.size >= 5, `weights only reached ${used.size} joints`)
  ok(`weights spread across a humanoid donor (${used.size} joints)`)

  // ---- clips land on the right node --------------------------------------
  const clip = target.animations[0]
  assert.equal(clip.channels.length, 1, "only the rotation channel survives")
  assert.equal(clip.channels[0].node, 1, "channel retargets onto the spine node")
  assert.equal(clip.channels[0].path, "rotation")
  assert.deepEqual([...clip.channels[0].values], [...donor.animations[0].channels[0].values])
  ok("rotation clip is remapped to the retargeted node index")

  const a = renderModel(target, 96, 96, "ollie", 0)
  const b = renderModel(target, 96, 96, "ollie", 0.5)
  assert.notEqual(hash(a), hash(b), "clip sampling should animate the mesh")
  ok("the copied clip animates the rendered frame")

  // ---- guards -------------------------------------------------------------
  assert.throws(() => bindToDonorRig(target, donor), /already has a skin/)
  const staticDonor = await loadModel(staticPath)
  const fresh = await loadModel(targetPath)
  assert.throws(() => bindToDonorRig(fresh, staticDonor), /no skeleton/)
  ok("re-binding and skeleton-less donors are refused")

  // Donor joint lists are not guaranteed parent-first. A child listed before
  // its parent must still keep the hierarchy.
  const reversed = {
    name: "reversed",
    meshes: [],
    materials: [],
    bounds: { min: [-1, 0, -1], max: [1, 1, 1] },
    nodes: [
      { name: "Child", parent: 1, translation: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], matrix: null, mesh: null, skin: null },
      { name: "Root", parent: -1, translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], matrix: null, mesh: null, skin: null },
    ],
    skins: [{ name: "rev", joints: [0, 1], inverseBindMatrices: new Float32Array(32), skeleton: 1 }],
    animations: [],
    warnings: [],
  }
  const reversedTarget = await loadModel(targetPath)
  bindToDonorRig(reversedTarget, reversed)
  assert.equal(reversedTarget.nodes[0].parent, 1, "early child keeps its parent")
  assert.equal(reversedTarget.nodes[1].parent, -1)
  assert.equal(reversedTarget.skins[0].joints.length, 2)
  ok("donor joint order does not break the hierarchy")

  // ---- loader + CLI -------------------------------------------------------
  const viaLoader = await loadModel(targetPath, { rigFrom: donorPath })
  assert.equal(viaLoader.skins.length, 1)
  assert.equal(modelStats(viaLoader).joints, 2)
  const nearest = await loadModel(targetPath, { rigFrom: staticPath })
  assert.equal(nearest.skins.length, 0)
  assert.ok(nearest.warnings.some((w) => w.includes("donor has no skeleton")))
  ok("loadModel({rigFrom}) binds a donor and reports a bad donor as a warning")

  const both = await loadModel(targetPath, { rigFrom: donorPath, autorig: true })
  assert.equal(modelStats(both).joints, 2, "rigFrom wins over the generated rig")
  ok("rigFrom takes precedence over --autorig")

  const json = execFileSync(process.execPath, [
    join(here, "..", "pet.mjs"), "model", "info", targetPath, "--rig-from", donorPath, "--json",
  ], { encoding: "utf8" })
  const report = JSON.parse(json)
  assert.equal(report.joints, 2)
  assert.equal(report.animations.length, 1)
  assert.ok(report.warnings.length >= 2)
  ok("pet model info --rig-from reports the borrowed rig and clips")

  console.log(`\nRIG TRANSFER PASS — ${checks} checks`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
