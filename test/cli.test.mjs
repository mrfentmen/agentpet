#!/usr/bin/env node
/**
 * CLI regression tests for pet.mjs — the surface the scripts and the pair use.
 *
 * Everything here runs headless: `kick` writes an event document, `tricks`
 * prints the registry, and `shot` renders a PNG without a terminal.
 */

import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pet = join(root, "pet.mjs")
const dir = mkdtempSync(join(tmpdir(), "agentpet-cli-"))
let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }

const run = (...args) => spawnSync(process.execPath, [pet, ...args], {
  cwd: root,
  encoding: "utf8",
  timeout: 20_000,
})

try {
  // ---- registry listing ---------------------------------------------------
  const tricks = run("tricks")
  assert.equal(tricks.status, 0, tricks.stderr)
  const lines = tricks.stdout.trim().split("\n")
  assert.equal(lines.length, 22, "one line per renderer trick")
  assert.match(tricks.stdout, /\btreflip\b.*360 flip/)
  assert.match(tricks.stdout, /\bgrind\b.*50-50/)
  assert.match(tricks.stdout, /\bboardslide\b/)
  assert.match(tricks.stdout, /\blaserflip\b.*laser flip/)
  ok("pet tricks lists all 22 tricks with labels")

  // ---- single kick --------------------------------------------------------
  const one = join(dir, "one.json")
  const kick = run("kick", "treflip", "--out", one)
  assert.equal(kick.status, 0, kick.stderr)
  const event = JSON.parse(readFileSync(one, "utf8"))
  assert.equal(event.state, "treflip")
  assert.equal(typeof event.ts, "number")
  assert.ok(event.ts > 1_700_000_000_000)
  ok("pet kick treflip --out writes a valid event")

  // ---- combo kick ---------------------------------------------------------
  const comboPath = join(dir, "combo.json")
  const combo = run("kick", "ollie,kickflip,heelflip", "--out", comboPath)
  assert.equal(combo.status, 0, combo.stderr)
  const comboEvent = JSON.parse(readFileSync(comboPath, "utf8"))
  assert.deepEqual(comboEvent.combo, ["ollie", "kickflip", "heelflip"])
  assert.equal(typeof comboEvent.ts, "number")
  ok("pet kick a,b,c --out writes a combo payload")

  // ---- invalid input ------------------------------------------------------
  const badPath = join(dir, "bad.json")
  const bad = run("kick", "not-a-trick", "--out", badPath)
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /unknown trick/)
  assert.match(bad.stderr, /known:/)
  assert.throws(() => readFileSync(badPath), /ENOENT/)
  ok("an unknown trick exits 2 and writes nothing")

  // ---- headless shot ------------------------------------------------------
  const shotPath = join(dir, "shot.png")
  const shot = run("shot", "--state", "grind", "--size", "96", "--t", "0.4", "--out", shotPath)
  assert.equal(shot.status, 0, shot.stderr)
  const png = readFileSync(shotPath)
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(png.readUInt32BE(16), 96, "IHDR width")
  assert.equal(png.readUInt32BE(20), 96, "IHDR height")
  assert.ok(png.length > 100)
  ok("pet shot renders a 96x96 PNG headlessly")

  // ---- real-mesh surface --------------------------------------------------
  const { makeSkinnedGlb } = await import("./fixtures/make-glb.mjs")
  const modelPath = join(dir, "skater.glb")
  writeFileSync(modelPath, makeSkinnedGlb())
  const info = run("model", "info", modelPath)
  assert.equal(info.status, 0, info.stderr)
  assert.match(info.stdout, /1 skin, 2 joints/)
  assert.match(info.stdout, /clip:\s+ollie/)
  assert.match(info.stdout, /hips=Hips/)
  ok("pet model info reports geometry, skin, clip and matched bones")

  const modelShot = join(dir, "model.png")
  const meshShot = run("shot", "--model", modelPath, "--state", "ollie", "--size", "96", "--t", "0.5", "--out", modelShot)
  assert.equal(meshShot.status, 0, meshShot.stderr)
  const modelPng = readFileSync(modelShot)
  assert.equal(modelPng.readUInt32BE(16), 96)
  // PNG byte size is not a proxy for content (antialiasing changes it), so
  // compare the rendered output instead: a model must not be the procedural pet.
  assert.notDeepEqual(modelPng, png)
  ok("pet shot --model renders a skinned GLB headlessly")

  const { makeStaticDae } = await import("./fixtures/make-dae.mjs")
  const daePath = join(dir, "skater.dae")
  writeFileSync(daePath, makeStaticDae())
  const daeInfo = run("model", "info", daePath)
  assert.equal(daeInfo.status, 0, daeInfo.stderr)
  assert.match(daeInfo.stdout, /\(dae\)/)
  assert.match(daeInfo.stdout, /12 triangles/)
  const daeShot = join(dir, "dae.png")
  const daeRun = run("shot", "--model", daePath, "--state", "ollie", "--size", "96", "--out", daeShot)
  assert.equal(daeRun.status, 0, daeRun.stderr)
  assert.equal(readFileSync(daeShot).readUInt32BE(16), 96)
  ok("pet model info and pet shot --model handle a COLLADA .dae")

  // ---- local model inventory ---------------------------------------------
  const list = run("models", "--dir", dir)
  assert.equal(list.status, 0, list.stderr)
  assert.match(list.stdout, /skater\.glb[\s\S]*2 joints, 1 clips/, "rigged GLB should report its skeleton")
  assert.match(list.stdout, /skater\.dae[\s\S]*static \(use --autorig or --rig-from donor\.glb\)/, "static DAE should be flagged")
  const listJson = JSON.parse(run("models", "--dir", dir, "--json").stdout)
  assert.ok(listJson.some((m) => m.file.endsWith("skater.glb") && m.joints === 2 && m.clips === 1))
  ok("pet models lists local files and distinguishes rigged from static")

  console.log(`\nCLI PASS — ${checks} checks`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
