#!/usr/bin/env node
/**
 * Replay a recorded OpenCode v2 event stream through plugin/agentpet.js.
 *
 * This is the closest headless equivalent of a real agent session: setup()
 * subscribes exactly as it does in OpenCode, then the fixture's
 * message.part.updated tool parts drive the same event file the pet polls.
 *
 * Expected sequence: wake cruise, read -> ollie, completed -> cruise,
 * bash -> grind, bash error -> bail, permission -> bail, idle -> getup.
 */

import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { setup } from "../plugin/agentpet.js"

const here = dirname(fileURLToPath(import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = mkdtempSync(join(tmpdir(), "agentpet-replay-"))
const eventPath = join(dir, "pet-events.json")
const previousPath = process.env.AGENTPET_EVENTS
const previousDisabled = process.env.AGENTPET_DISABLE
process.env.AGENTPET_EVENTS = eventPath
delete process.env.AGENTPET_DISABLE

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }

try {
  const events = readFileSync(join(here, "fixtures", "opencode-events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  assert.ok(events.length >= 12, "fixture should contain both v2 event envelopes")

  let handler = null
  let unsubscribed = false
  const cleanup = await setup({
    event: {
      subscribe(fn) {
        handler = fn
        return () => { unsubscribed = true }
      },
    },
  })
  assert.equal(typeof handler, "function", "setup must subscribe to the event stream")
  assert.equal(typeof cleanup, "function", "setup must return a cleanup function")
  assert.equal(JSON.parse(readFileSync(eventPath, "utf8")).state, "cruise")
  ok("setup subscribes and announces itself")

  const seen = []
  for (const event of events) {
    handler(event)
    await sleep(100)
    seen.push(JSON.parse(readFileSync(eventPath, "utf8")).state)
  }
  assert.deepEqual(seen, [
    "cruise",  // session.created does not move the pet
    "ollie",   // read running
    "cruise",  // read completed
    "grind",   // bash running
    "bail",    // bash error
    "bail",    // permission updated
    "getup",   // session idle
    "kickflip", // durable session.next.tool.called(edit)
    "cruise",  // session.next.tool.success
    "bail",    // session.next.tool.failed
    "bail",    // session.next.step.failed
    "getup",   // session.next idle
  ])
  ok("recorded stream produces the expected trick sequence")

  // Unrelated and malformed events must not disturb the pet.
  for (const event of [
    { type: "message.part.updated", properties: { part: { type: "text", text: "hi" } } },
    { type: "message.updated", properties: {} },
    null,
    {},
    { type: 42 },
  ]) {
    handler(event)
  }
  await sleep(120)
  assert.equal(JSON.parse(readFileSync(eventPath, "utf8")).state, "getup")
  ok("unrelated and malformed events are ignored")

  cleanup()
  assert.equal(unsubscribed, true)
  ok("cleanup unsubscribes")

  console.log(`\nPLUGIN REPLAY PASS — ${checks} checks, ${events.length} events`)
} finally {
  if (previousPath === undefined) delete process.env.AGENTPET_EVENTS
  else process.env.AGENTPET_EVENTS = previousPath
  if (previousDisabled === undefined) delete process.env.AGENTPET_DISABLE
  else process.env.AGENTPET_DISABLE = previousDisabled
  rmSync(dir, { recursive: true, force: true })
}
