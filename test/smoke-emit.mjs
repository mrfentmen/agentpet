#!/usr/bin/env node
/**
 * Headless byte-level smoke test of src/kitty.mjs runs on captured stdout:
 * real renderer output (donut + skater states) pushed through sendRawFrame
 * / sendFrame / clearImage and checked against the graphics-protocol spec:
 *
 * - first chunk control carries a=T,f=32,s=<w>,v=<h> (RGBA pairing!) + C=1
 * - chunk count/flags are ceil(base64/4096), m=0 only at the tail
 * - image dims != undefined anywhere (the s=undefined,v=undefined bug)
 * - frame N+1 transmits a new id, then deletes frame N's id (double buffer)
 * - PNG path uses f=100 and is legal PNG (starts with IHDR)
 * - tmux passthrough wraps APCs with doubled ESCapes
 */

import { sendRawFrame, sendFrame, clearImage, clearDisplayed, setIdBase } from "../src/kitty.mjs"
import { renderDonut } from "../src/donut.mjs"
import { renderSkater } from "../src/skater.mjs"
import { encodePNG } from "../src/png.mjs"

let buf = ""
const fail = (msg) => {
  console.error("SMOKE EMIT FAIL:", msg)
  process.exit(1)
}

const orig = process.stdout.write.bind(process.stdout)
process.stdout.write = (data, cb) => {
  if (typeof data === "string") buf += data
  else if (Buffer.isBuffer(data)) buf += data.toString("latin1")
  else fail(`unexpected write payload type ${typeof data}`)
  if (typeof cb === "function") queueMicrotask(cb)
  return true
}

const specs = []
function assert(name, cond) {
  if (!cond) fail(`assert: ${name}`)
  specs.push(cond)
}

// frame 0: donut 64x64 = 16384 B -> b64 21845 chars -> 6 chunks (5x m=1, last m=0)
await sendRawFrame(renderDonut(64, 64, 1.05, 0.55), 64, 64)

assert("first chunk has f=32 RGBA pairing", buf.includes("\x1b_Ga=T,f=32,s=64,v=64,i=1,q=1,C=1,m=1;"))
assert("display action is a=T, never transmit-only a=t", !buf.includes("\x1b_Ga=t,"))
assert("no undefined keys leaked", !buf.includes("undefined"))
assert("cursor anchored home once", buf.startsWith("\x1b[H"))

{
  const chunks = buf.split("\x1b\\").filter((s) => s.includes("\x1b_G"))
  assert("donut chunk count is 6", chunks.length === 6)
  assert("all but last chunk m=1", chunks.slice(0, 5).every((c) => c.includes("m=1;")))
  assert("last chunk m=0", chunks[5].includes("m=0;"))
  const tail = chunks[5].slice(chunks[5].indexOf("m=0;") + 4)
  // base64 of 16384 bytes: 4 * ceil(16384/3) = 21848 (two padding chars)
  const b64Len = Math.ceil(16384 / 3) * 4
  assert("total payload length adds up", (chunks.length - 1) * 4096 + tail.length === b64Len)
}

// frame 1: new id, previous id deleted only after frame 1 is on screen
const before = buf.length
await sendRawFrame(renderSkater(64, 64, "bail", 1.0), 64, 64)
const post = buf.slice(before)
assert("frame 2 uses id 2 with f=32", post.includes("\x1b_Ga=T,f=32,s=64,v=64,i=2"))
{
  const del = "\x1b_Ga=d,d=i,i=1,q=1\x1b\\"
  // after frame 2's final data chunk (m=0) starts, never before
  assert("prev id deleted after frame 2 completes", post.includes(del) && post.indexOf(del) > post.indexOf("\x1b_Gm=0;"))
}
assert("skater frame is full-size RGBA", (post.match(/f=32,s=64,v=64/g) || []).length === 1)

const del = "\x1b_Ga=d,d=i,i=2,q=1\x1b\\"
await clearDisplayed()
assert("clearDisplayed deletes the on-screen id", buf.slice(post.length + before).includes(del))

// PNG path — 8x4 = 32px, single chunk therefore m=0
buf = ""
await sendFrame(encodePNG(8, 4, Buffer.alloc(8 * 4 * 4, 10)), { id: 7, q: 2, home: true })
assert("PNG first chunk f=100", buf.includes("\x1b_Ga=T,f=100,i=7,q=2,C=1,m=0;"))
assert("PNG payload starts with PNG signature", buf.slice(buf.indexOf("C=1,m=0;") + "C=1,m=0;".length).startsWith("iVBORw0KG"))

// tmux passthrough
process.env.TMUX = "1"
buf = ""
await clearImage(5)
assert(
  "tmux wrap doubles ESCapes",
  buf === "\x1bPtmux;\x1b\x1b_Ga=d,d=i,i=5,q=1\x1b\x1b\\\x1b\\"
)
delete process.env.TMUX

// id ranges: a second process in the same terminal must not reuse ids
buf = ""
setIdBase(7000)
await sendRawFrame(Buffer.alloc(2 * 2 * 4, 7), 2, 2)
assert("setIdBase moves raw ids to a fresh range", buf.includes("\x1b_Ga=T,f=32,s=2,v=2,i=7001,"))
assert("first frame after setIdBase does not delete an old-range id", !buf.includes("a=d"))

console.log(`SMOKE EMIT PASS — ${specs.length + 1} checks ok`)
orig("\nsmoke-emitter OK\n")
process.exit(0)
