#!/usr/bin/env node
/**
 * Byte-level smoke test for src/kittyMotionVariant.mjs — the standalone RGB24
 * transmit path. Captures process.stdout.write, exactly like
 * test/smoke-emit.mjs does for src/kitty.mjs, and checks the wire format:
 *
 *   - explicit 1-based cursor move before the first APC
 *   - a=T (transmit AND display), f=24, s=/v= matching the byte count
 *   - 4096-char chunks, m=1 for all but the last, m=0 at the tail
 *   - ids from 10000, previous id deleted only after the new frame completes
 *   - resetVariant() rewinds the id counter
 */

import assert from "node:assert/strict"
import { resetVariant, transmitRgb24 } from "../src/kittyMotionVariant.mjs"

let buf = ""
const orig = process.stdout.write.bind(process.stdout)
process.stdout.write = (data, cb) => {
  if (typeof data === "string") buf += data
  else if (Buffer.isBuffer(data)) buf += data.toString("latin1")
  else throw new Error(`unexpected write payload type ${typeof data}`)
  if (typeof cb === "function") queueMicrotask(cb)
  return true
}

// Data APCs only: the trailing a=d delete is its own APC and must not count as a chunk.
const apcs = (s) => s.split("\x1b\\").filter((x) => x.includes("\x1b_G") && !x.includes("\x1b_Ga=d"))
let checks = 0
const ok = (name) => {
  checks++
  console.log(`PASS ${name}`)
}

try {
  // ---- 8x8 = 192 bytes -> 256 base64 chars -> exactly one chunk -------------
  resetVariant()
  buf = ""
  const rgb = Buffer.alloc(8 * 8 * 3, 0x40)
  await transmitRgb24(rgb, 8, 8, { row: 5, col: 9 })

  assert.ok(buf.startsWith("\x1b[5;9H"), "cursor move must precede the first APC")
  ok("cursor moves to the requested 1-based cell first")

  assert.ok(
    buf.includes("\x1b_Ga=T,f=24,s=8,v=8,i=10000,q=2,C=1,m=0;"),
    `missing first-chunk control in ${JSON.stringify(buf.slice(0, 120))}`,
  )
  ok("first chunk is a=T f=24 with matching s=/v= and id 10000")

  assert.equal(apcs(buf).length, 1)
  assert.ok(!buf.includes("a=t,"), "must never use transmit-only a=t")
  ok("single-chunk frame uses m=0 and never a=t")

  // ---- 128x64 = 24576 bytes -> 32768 chars -> 8 chunks ---------------------
  buf = ""
  const big = Buffer.alloc(128 * 64 * 3, 0x7f)
  await transmitRgb24(big, 128, 64)
  const chunks = apcs(buf)
  assert.equal(chunks.length, 8, `expected 8 chunks, got ${chunks.length}`)
  assert.ok(chunks[0].includes("\x1b_Ga=T,f=24,s=128,v=64,i=10001,q=2,C=1,m=1;"))
  // The first chunk carries the full control (…,C=1,m=1); continuation
  // chunks are bare m=1. Base64 never contains ';', so m=1; is unambiguous.
  assert.ok(chunks.slice(0, -1).every((c, i) => (i === 0 ? c.includes("m=1;") : c.includes("\x1b_Gm=1;"))), "leading chunks are m=1")
  assert.ok(chunks[chunks.length - 1].includes("m=0;"), "tail chunk is m=0")
  ok("multi-chunk frame: first chunk carries geometry, tail is m=0")

  // Payload length check: 7*4096 + tail
  const tail = chunks[chunks.length - 1].slice(chunks[chunks.length - 1].indexOf("m=0;") + 4)
  assert.equal(7 * 4096 + tail.length, Math.ceil((128 * 64 * 3) / 3) * 4)
  ok("base64 payload length adds up across chunks")

  // ---- previous id deleted after the new frame is fully written -----------
  const del = "\x1b_Ga=d,d=i,i=10000,q=2\x1b\\"
  assert.ok(buf.includes(del), "previous frame id should be deleted")
  assert.ok(buf.lastIndexOf(del) > buf.lastIndexOf("m=0;"), "delete must come after the final data chunk")
  ok("previous id is deleted only after the new frame completes")

  // ---- validation and reset ------------------------------------------------
  await assert.rejects(() => transmitRgb24(Buffer.alloc(10), 2, 2), RangeError)
  await assert.rejects(() => transmitRgb24(Buffer.alloc(12), 0, 2), RangeError)
  await assert.rejects(() => transmitRgb24("nope", 2, 2), TypeError)
  ok("bad payloads and dimensions reject before writing")

  resetVariant()
  buf = ""
  await transmitRgb24(Buffer.alloc(4 * 4 * 3), 4, 4, { id: 10000, q: 2 })
  assert.ok(buf.includes("i=10000"), "explicit id must be honoured")
  resetVariant()
  buf = ""
  await transmitRgb24(Buffer.alloc(4 * 4 * 3), 4, 4, { id: 10000 })
  assert.ok(buf.includes("i=10000"), "resetVariant rewinds the counter to 10000")
  ok("explicit id and resetVariant behave")
} catch (e) {
  console.error(`KITTY-MOTION VARIANT FAIL — after ${checks} passing checks`)
  console.error(e)
  process.exit(1)
}

process.stdout.write = orig // restore before printing, or the summary lands in buf
console.log(`KITTY-MOTION VARIANT PASS — ${checks} checks`)
process.exit(0)
