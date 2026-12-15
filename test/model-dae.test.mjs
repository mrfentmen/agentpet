#!/usr/bin/env node
/**
 * COLLADA/DAE tests. The fixtures are generated XML, not downloaded models.
 */

import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  makeStaticDae, makeSkinnedDae, makeStripDae, makeInstancedDae, makeBezierDae, makeMorphDae, makeZUpDae,
} from "./fixtures/make-dae.mjs"
import { parseXml, child, children, attr, textOf, indexById, decodeEntities, findAll } from "../src/model/xml.mjs"
import { loadDaeText } from "../src/model/dae.mjs"
import { parseDaeMaterials } from "../src/model/dae/material.mjs"
import { encodePNG } from "../src/png.mjs"
import { loadModel, clearModelCache } from "../src/model/load.mjs"
import { matchBones } from "../src/model/rig.mjs"
import { worldMatrices } from "../src/model/gltf.mjs"
import { computeJointMatrices, skinMesh } from "../src/model/skin.mjs"
import { renderModel } from "../src/model/render.mjs"
import { modelStats } from "../src/model/types.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }
const dir = mkdtempSync(join(tmpdir(), "agentpet-dae-"))
const visible = (buf) => {
  let n = 0
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 0) n++
  return n
}

try {
  // ---- XML ---------------------------------------------------------------
  const xml = parseXml(`<?xml version="1.0"?>
    <!-- comment -->
    <root id="r"><a x="1 &amp; 2">hi<![CDATA[ <raw> ]]></a><b id="b"/></root>`)
  assert.equal(xml.name, "root")
  assert.equal(attr(xml, "id"), "r")
  assert.equal(textOf(child(xml, "a")), "hi <raw>")
  assert.equal(attr(child(xml, "a"), "x"), "1 & 2")
  assert.equal(children(xml, "b").length, 1)
  assert.equal(findAll(xml, "b").length, 1)
  assert.equal(indexById(xml).get("b").name, "b")
  assert.equal(decodeEntities("&lt;&#65;&#x42;"), "<AB")
  assert.throws(() => parseXml("<a><b></a>"), /does not match/)
  assert.throws(() => parseXml("<a>"), /unclosed/)
  ok("XML parser handles entities, CDATA, comments, ids and malformed input")

  // ---- COLLADA material -> sampler -> surface -> image chain -------------
  writeFileSync(join(dir, "tex.png"), encodePNG(2, 2, Buffer.from([
    0, 255, 0, 255, 0, 255, 0, 255,
    0, 255, 0, 255, 0, 255, 0, 255,
  ])))
  const texXml = parseXml(`<COLLADA>
    <library_images><image id="tex-img"><init_from>tex.png</init_from></image></library_images>
    <library_effects><effect id="tex-effect"><profile_COMMON>
      <newparam sid="tex-surface"><surface type="2D"><init_from>tex-img</init_from></surface></newparam>
      <newparam sid="tex-sampler"><sampler2D><source>tex-surface</source></sampler2D></newparam>
      <technique sid="common"><lambert><diffuse><texture texture="tex-sampler" texcoord="UVMap"/></diffuse></lambert></technique>
    </profile_COMMON></effect></library_effects>
    <library_materials><material id="TexMat"><instance_effect url="#tex-effect"/></material></library_materials>
  </COLLADA>`)
  const texMats = await parseDaeMaterials(texXml, { baseDir: dir })
  assert.equal(texMats.get("TexMat").texture.width, 2)
  assert.equal(texMats.get("TexMat").texture.height, 2)
  ok("DAE material resolves sampler/surface/image and decodes the texture")

  // ---- static DAE --------------------------------------------------------
  const staticModel = await loadDaeText(makeStaticDae(), { name: "static", baseDir: dir })
  const ss = modelStats(staticModel)
  assert.equal(ss.format, "dae")
  assert.equal(ss.meshes, 1)
  assert.equal(ss.triangles, 12)
  assert.equal(ss.vertices, 36)
  assert.equal(ss.skins, 0)
  assert.equal(ss.materials, 1)
  assert.deepEqual(staticModel.materials[0].baseColor, [0.9, 0.2, 0.15, 1])
  assert.equal(staticModel.upAxis, "Y_UP")
  const staticFrame = renderModel(staticModel, 96, 96, "cruise", 0.4)
  assert.ok(visible(staticFrame) > 300, `static DAE rendered ${visible(staticFrame)} pixels`)
  ok("static DAE parses geometry/material/visual scene and renders")

  // ---- skinned DAE -------------------------------------------------------
  const skinned = await loadDaeText(makeSkinnedDae(), { name: "skinned", baseDir: dir })
  const sk = modelStats(skinned)
  assert.equal(sk.skins, 1)
  assert.equal(sk.joints, 2)
  assert.equal(sk.animations.length, 1)
  assert.equal(sk.animations[0].name, "ollie")
  assert.equal(skinned.meshes[0].joints.length, 36 * 4)
  assert.equal(skinned.meshes[0].weights.length, 36 * 4)
  assert.deepEqual(skinned.skins[0].joints, [0, 1])
  const rig = matchBones(skinned.nodes)
  assert.equal(rig.matched.hips, "Hips")
  assert.equal(rig.matched.spine, "Spine")

  const worlds = worldMatrices(skinned.nodes)
  const jm = computeJointMatrices(skinned, 0, worlds)
  const rest = skinMesh(skinned.meshes[0], jm)
  for (let i = 0; i < rest.positions.length; i++) {
    assert.ok(Math.abs(rest.positions[i] - skinned.meshes[0].positions[i]) < 1e-5)
  }
  ok("DAE skin/IBM at rest reproduces the bind pose")

  const restFrame = renderModel(skinned, 96, 96, "ollie", 0, { rig, clip: "ollie" })
  const poseFrame = renderModel(skinned, 96, 96, "ollie", 0.8, { rig, clip: "ollie" })
  const procedural = renderModel(skinned, 96, 96, "bail", 0.4, { rig, noClips: true })
  assert.ok(visible(restFrame) > 300)
  assert.notDeepEqual(restFrame, poseFrame)
  assert.ok(visible(procedural) > 100)
  ok("DAE clip sampling and procedural skinning produce distinct frames")

  // ---- tristrips / trifans ----------------------------------------------
  const strip = await loadDaeText(makeStripDae(), { name: "strip", baseDir: dir })
  const stripStats = modelStats(strip)
  // One mesh per primitive, matching the glTF loader.
  assert.equal(stripStats.meshes, 2)
  // 4 strip triangles from 6 indexed corners + 3 fan triangles from 5.
  assert.equal(stripStats.triangles, 7)
  assert.equal(stripStats.vertices, 11)
  for (const mesh of strip.meshes) assert.equal(mesh.normals, null)
  assert.ok(visible(renderModel(strip, 96, 96, "cruise", 0.4)) > 150)
  ok("tristrips/trifans expand to triangles and render")

  // ---- morph controller fallback ----------------------------------------
  const morph = await loadDaeText(makeMorphDae(), { name: "morph", baseDir: dir })
  const mo = modelStats(morph)
  assert.equal(mo.meshes, 1)
  assert.equal(mo.triangles, 12)
  assert.equal(mo.skins, 0)
  assert.ok(morph.warnings.some((w) => /morph targets ignored/.test(w)), morph.warnings.join("; "))
  assert.ok(visible(renderModel(morph, 96, 96, "cruise", 0.4)) > 300)
  ok("a <morph> controller draws its base geometry with a warning")

  // ---- interpolation fallback -------------------------------------------
  const bezier = await loadDaeText(makeBezierDae(), { name: "bezier", baseDir: dir })
  assert.equal(bezier.animations[0].channels[0].interpolation, "LINEAR")
  assert.equal(bezier.warnings.filter((w) => /BEZIER/.test(w)).length, 1)
  assert.ok(visible(renderModel(bezier, 96, 96, "ollie", 0.8, { rig: matchBones(bezier.nodes), clip: "ollie" })) > 300)
  ok("BEZIER samplers fall back to LINEAR with one warning (no unknown interpolation modes)")

  // ---- <instance_node> ---------------------------------------------------
  const inst = await loadDaeText(makeInstancedDae(), { name: "instanced", baseDir: dir })
  const instStats = modelStats(inst)
  // LampRow -> Lamp, plus Direct -> Lamp: two geometry instances, one nested.
  assert.equal(instStats.meshes, 2)
  assert.equal(instStats.triangles, 24)
  assert.equal(instStats.vertices, 72)
  assert.equal(instStats.nodes, 8)
  assert.ok(inst.warnings.some((w) => /recursive instance/.test(w)), inst.warnings.join("; "))
  // The clone under Direct keeps its parent link and carries the parent offset.
  const direct = inst.nodes.findIndex((n) => n.name === "Direct")
  const directLamp = inst.nodes.findIndex((n, i) => n.name === "Lamp" && n.parent === direct)
  assert.ok(direct >= 0 && directLamp > direct, `nodes: ${inst.nodes.map((n) => n.name).join(",")}`)
  assert.deepEqual(inst.nodes[direct].translation, [1, 0, 0])
  // Instance offsets must reach the fit camera, not just the rasterizer.
  assert.ok(Math.abs(inst.bounds.min[0] + 1.25) < 1e-6, `min ${inst.bounds.min}`)
  assert.ok(Math.abs(inst.bounds.max[0] - 1.25) < 1e-6, `max ${inst.bounds.max}`)
  assert.ok(Math.abs(inst.bounds.max[1] - 2.5) < 1e-6, `maxY ${inst.bounds.max}`)
  assert.ok(visible(renderModel(inst, 96, 96, "cruise", 0.4)) > 900)
  ok("instance_node clones nested subtrees, guards recursion and renders")

  // ---- Z-up + facade -----------------------------------------------------
  const zup = await loadDaeText(makeZUpDae(), { name: "zup", baseDir: dir })
  assert.equal(zup.upAxis, "Z_UP")
  assert.ok(visible(renderModel(zup, 96, 96, "cruise", 0.4)) > 200)

  const file = join(dir, "static.dae")
  writeFileSync(file, makeStaticDae())
  clearModelCache()
  const viaFacade = await loadModel(file)
  assert.equal(viaFacade.format, "dae")
  const a = await loadModel(file)
  const b = await loadModel(file)
  assert.notEqual(a, b, "loadModel itself does not cache; loadModelCached does")
  ok("Z-up rotates into the camera; .dae loads through the facade")

  const bad = join(dir, "bad.dae")
  writeFileSync(bad, "<not-collada/>")
  await assert.rejects(() => loadModel(bad), /expected <COLLADA>/)
  ok("a non-COLLADA root fails with a clear error")

  console.log(`\nMODEL DAE PASS — ${checks} checks`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
