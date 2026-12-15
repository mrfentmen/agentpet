#!/usr/bin/env node
/**
 * OBJ/MTL + PNG tests. The OBJ is generated in a temp directory so the repo
 * never contains a model, ripped or otherwise.
 */

import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { encodePNG } from "../src/png.mjs"
import { decodePng, isPng } from "../src/model/png-decode.mjs"
import { decodeImage, sniffImage } from "../src/model/image.mjs"
import { parseMtl, parseObj } from "../src/model/obj.mjs"
import { clearModelCache, loadModel, loadModelCached } from "../src/model/load.mjs"
import { renderModel } from "../src/model/render.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }
const dir = mkdtempSync(join(tmpdir(), "agentpet-obj-"))

function visible(buf) {
  let n = 0
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 0) n++
  return n
}

try {
  // ---- PNG ---------------------------------------------------------------
  const w = 5, h = 4
  const rgba = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      rgba[o] = x * 50; rgba[o + 1] = y * 60; rgba[o + 2] = 120; rgba[o + 3] = 200
    }
  }
  const png = encodePNG(w, h, rgba)
  assert.equal(isPng(png), true)
  assert.equal(sniffImage(png), "png")
  const decoded = decodePng(png)
  assert.equal(decoded.width, w)
  assert.equal(decoded.height, h)
  assert.deepEqual(Buffer.from(decoded.rgba), rgba)
  assert.throws(() => decodePng(Buffer.from("not a png")), /bad signature/)
  const img = decodeImage(png, { name: "test" })
  assert.equal(img.format, "png")
  ok("PNG encode/decode round-trips exactly; bad input is rejected")

  // ---- palette / low-bit PNGs -------------------------------------------
  // Hand-built chunks: our decoder skips CRC, so a zero CRC keeps this small.
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    return Buffer.concat([len, Buffer.from(type, "latin1"), data, Buffer.alloc(4)])
  }
  const rawPng = ({ width, height, depth, colorType, rows, plte, trns }) => {
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(width, 0)
    ihdr.writeUInt32BE(height, 4)
    ihdr[8] = depth
    ihdr[9] = colorType
    const payload = Buffer.concat(rows.map((row) => Buffer.concat([Buffer.from([0]), Buffer.from(row)])))
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      ...(plte ? [chunk("PLTE", Buffer.from(plte))] : []),
      ...(trns ? [chunk("tRNS", Buffer.from(trns))] : []),
      chunk("IDAT", deflateSync(payload)),
      chunk("IEND", Buffer.alloc(0)),
    ])
  }
  const px = (decoded, x, y) => [...decoded.rgba.subarray((y * decoded.width + x) * 4, (y * decoded.width + x) * 4 + 4)]

  const palette8 = decodePng(rawPng({
    width: 2, height: 2, depth: 8, colorType: 3,
    plte: [255, 0, 0, 0, 255, 0],
    trns: [255, 64],
    rows: [[0, 1], [1, 0]],
  }))
  assert.deepEqual(px(palette8, 0, 0), [255, 0, 0, 255])
  assert.deepEqual(px(palette8, 1, 0), [0, 255, 0, 64])
  assert.deepEqual(px(palette8, 0, 1), [0, 255, 0, 64])

  const palette4 = decodePng(rawPng({
    width: 3, height: 1, depth: 4, colorType: 3,
    plte: [0, 0, 255, 255, 255, 255, 0, 0, 0],
    rows: [[0x01, 0x20]],
  }))
  assert.deepEqual(px(palette4, 0, 0), [0, 0, 255, 255])
  assert.deepEqual(px(palette4, 1, 0), [255, 255, 255, 255])
  assert.deepEqual(px(palette4, 2, 0), [0, 0, 0, 255])

  const gray1 = decodePng(rawPng({
    width: 4, height: 1, depth: 1, colorType: 0,
    trns: [0, 1],
    rows: [[0x60]],
  }))
  assert.deepEqual(px(gray1, 0, 0), [0, 0, 0, 255])
  assert.deepEqual(px(gray1, 1, 0), [255, 255, 255, 0])
  assert.throws(() => decodePng(rawPng({ width: 1, height: 1, depth: 8, colorType: 3, rows: [[0]] })), /missing PLTE/)
  ok("palette PNGs (8/4-bit, tRNS) and 1-bit gray decode; missing PLTE is rejected")

  if (process.platform === "darwin") {
    writeFileSync(join(dir, "src.png"), png)
    execFileSync("sips", ["-s", "format", "jpeg", join(dir, "src.png"), "--out", join(dir, "src.jpg")], { stdio: "ignore" })
    const jpg = decodeImage(readFileSync(join(dir, "src.jpg")), { name: "jpeg" })
    assert.equal(jpg.format, "jpeg")
    assert.equal(jpg.width, w)
    assert.equal(jpg.height, h)
    ok("JPEG textures decode through the macOS sips fallback")
  }

  // ---- MTL ---------------------------------------------------------------
  const mtl = parseMtl([
    "newmtl red",
    "Kd 1 0.5 0.25",
    "d 0.8",
    "map_Kd -s 1 1 1 tex.png",
    "illum 0",
    "doubleSided 1",
  ].join("\n"))
  const red = mtl.get("red")
  assert.deepEqual(red.baseColor, [1, 0.5, 0.25, 0.8])
  assert.equal(red.textureName, "tex.png")
  assert.equal(red.unlit, true)
  assert.equal(red.doubleSided, true)
  ok("MTL parses Kd/alpha/texture/unlit/double-sided")

  // ---- OBJ ---------------------------------------------------------------
  const obj = [
    "mtllib m.mtl",
    "o quad",
    "v 0 0 0 1 0 0",
    "v 1 0 0 0 1 0",
    "v 0 1 0 0 0 1",
    "v 1 1 0 1 1 1",
    "usemtl red",
    "f 1 2 3 4",
  ].join("\n")
  const parsed = parseObj(obj, { name: "quad" })
  assert.deepEqual(parsed.mtllibs, ["m.mtl"])
  const mesh = parsed.model.meshes[0]
  assert.equal(mesh.positions.length, 12)
  assert.deepEqual([...mesh.indices], [0, 1, 2, 0, 2, 3])
  assert.deepEqual([...mesh.colors], [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1])
  assert.equal(parsed.model.materials.find((m) => m.name === "red").name, "red")
  ok("OBJ parses groups, vertex colors, MTL references and n-gon fan triangulation")

  const negative = parseObj("v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\n", { name: "neg" })
  assert.deepEqual([...negative.model.meshes[0].indices], [0, 1, 2])
  assert.throws(() => parseObj("v 0 0 0\n", { name: "empty" }), /no usable faces/)
  ok("OBJ resolves negative indices and rejects files with no faces")

  // ---- textured OBJ through the facade -----------------------------------
  writeFileSync(join(dir, "tex.png"), png)
  writeFileSync(join(dir, "m.mtl"), "newmtl red\nKd 1 0.2 0.1\nd 0.9\nmap_Kd tex.png\n")
  writeFileSync(join(dir, "box.obj"), [
    "mtllib m.mtl",
    "o box",
    "v 0 0 0",
    "v 1 0 0",
    "v 1 1 0",
    "v 0 1 0",
    "usemtl red",
    "f 1 2 3 4",
  ].join("\n"))
  const loaded = await loadModel(join(dir, "box.obj"))
  assert.equal(loaded.format, "obj")
  assert.equal(loaded.warnings.length, 0)
  const mat = loaded.materials.find((m) => m.name === "red")
  assert.deepEqual(mat.baseColor, [1, 0.2, 0.1, 0.9])
  assert.equal(mat.texture.width, w)
  assert.equal(mat.texture.height, h)
  const frame = renderModel(loaded, 64, 64, "cruise", 0.3)
  assert.ok(visible(frame) > 100, `textured OBJ rendered ${visible(frame)} pixels`)
  clearModelCache()
  const cachedA = await loadModelCached(join(dir, "box.obj"))
  const cachedB = await loadModelCached(join(dir, "box.obj"))
  assert.equal(cachedA, cachedB, "second load must reuse the parsed model")
  ok("OBJ+MTL loads a texture and the parser cache reuses the model")

  const fake = join(dir, "thing.fbx")
  writeFileSync(fake, "not a model")
  await assert.rejects(() => loadModel(fake), /convert FBX to GLB/)
  ok("unsupported formats name the Blender conversion path")

  console.log(`\nMODEL OBJ PASS — ${checks} checks`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
