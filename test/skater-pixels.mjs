#!/usr/bin/env node
/**
 * Headless pixel assertions for the software skater renderer (src/skater.mjs).
 * No terminal, no kitty, no graphics protocol: pure RGBA buffer checks, so the
 * renderer can be trusted independently of the transport layer.
 *
 * Run:
 *   /Users/test/.local/node/bin/node /Users/test/agentpet/test/skater-pixels.mjs
 *
 * Exit 0 = every check passed, 1 = at least one failed.
 */

import { DUR, SHOW, stateAt, renderSkater } from "../src/skater.mjs"

const W = 128
const H = 128
const STATES = Object.keys(DUR) // cruise, push, ollie, kickflip, shuvit, bail, getup

let checks = 0
let failures = 0

function check(name, fn) {
  checks++
  try {
    const detail = fn()
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`)
  } catch (e) {
    failures++
    console.error(`FAIL ${name} — ${e && e.message ? e.message : e}`)
  }
}

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg)
}

/** FNV-1a over the raw RGBA bytes — cheap, stable identity for a frame. */
function hash(buf) {
  let h = 0x811c9dc5
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i]
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

/** Mid-state frame per state: deterministic, and past the idle first frame. */
const frames = new Map()
for (const s of STATES) frames.set(s, renderSkater(W, H, s, DUR[s] * 0.5))

check("every state renders a w*h*4 RGBA buffer", () => {
  for (const [s, buf] of frames) {
    assert(Buffer.isBuffer(buf), `${s}: not a Buffer (${typeof buf})`)
    assert(buf.length === W * H * 4, `${s}: ${buf.length} bytes, want ${W * H * 4}`)
  }
  return `${STATES.length} states @ ${W}x${H}`
})

check("alpha domain: opaque character + translucent shadow", () => {
  let opaque = 0
  let partial = 0
  for (const [s, buf] of frames) {
    for (let i = 3; i < buf.length; i += 4) {
      const a = buf[i]
      assert(a >= 0 && a <= 255, `${s}: alpha ${a} out of range`)
      if (a === 255) opaque++
      else if (a > 0) partial++
    }
  }
  // The character is alpha=255; only the ground shadow is translucent.
  assert(opaque > 0, "no fully opaque character pixels")
  assert(partial > 0, "no translucent shadow pixels")
  return `${opaque} opaque, ${partial} translucent`
})

check("background corners are transparent", () => {
  const corners = [0, W - 1, (H - 1) * W, W * H - 1]
  for (const [s, buf] of frames) {
    for (const p of corners) {
      const a = buf[p * 4 + 3]
      assert(a === 0, `${s}: corner pixel ${p} has alpha ${a}`)
    }
  }
  return "4 corners x every state"
})

check("silhouette is non-empty but does not fill the canvas", () => {
  const maxVisible = W * H * 0.4
  for (const [s, buf] of frames) {
    let visible = 0
    let opaque = 0
    for (let i = 3; i < buf.length; i += 4) {
      if (buf[i] > 0) visible++
      if (buf[i] === 255) opaque++
    }
    assert(visible >= 300, `${s}: only ${visible} visible pixels`)
    assert(visible <= maxVisible, `${s}: ${visible} visible pixels covers too much`)
    assert(opaque >= 200, `${s}: only ${opaque} fully opaque pixels`)
  }
  return "300 <= visible <= 40% of canvas"
})

check("states are visually distinct", () => {
  const hashes = new Set([...frames.values()].map(hash))
  assert(hashes.size >= 6, `only ${hashes.size} distinct frames across ${STATES.length} states`)
  return `${hashes.size}/${STATES.length} distinct`
})

check("rendering is deterministic", () => {
  for (const s of ["cruise", "kickflip", "bail"]) {
    const t = DUR[s] * 0.37
    const a = hash(renderSkater(W, H, s, t))
    const b = hash(renderSkater(W, H, s, t))
    assert(a === b, `${s}: two renders differ (${a} vs ${b})`)
  }
  return "3 states x 2 renders"
})

check("stateAt covers every state with a valid local time", () => {
  const total = SHOW.reduce((sum, s) => sum + DUR[s], 0)
  const seen = new Set()
  for (let t = 0; t < total; t += 0.013) {
    const { state, lt } = stateAt(t)
    assert(state in DUR, `unknown state ${JSON.stringify(state)} at t=${t}`)
    assert(lt >= 0 && lt < DUR[state], `lt=${lt} out of range for ${state} at t=${t}`)
    seen.add(state)
  }
  for (const s of STATES) assert(seen.has(s), `stateAt never produced ${s}`)
  return `${seen.size} states over ${total.toFixed(2)}s`
})

check("odd dimensions render the exact buffer size", () => {
  const buf = renderSkater(37, 23, "bail", 1.2)
  assert(Buffer.isBuffer(buf), "not a Buffer")
  assert(buf.length === 37 * 23 * 4, `${buf.length} bytes, want ${37 * 23 * 4}`)
  return "37x23"
})

console.log(`\nSKATER PIXELS ${failures === 0 ? "PASS" : "FAIL"} — ${checks - failures}/${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
