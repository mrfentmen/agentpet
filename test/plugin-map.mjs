#!/usr/bin/env node
/**
 * Headless test for plugin/agentpet.js — no OpenCode process needed.
 *
 * Covers the v2 { id, setup } loader contract, event-stream subscription and
 * cleanup, message.part.updated tool→trick mapping, the v1 hook table, the
 * full renderer state list, atomic event writes, and the invalid-state and
 * AGENTPET_DISABLE escape hatches.
 */

import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import plugin, {
  AgentPetPlugin, PET_STATES, TOOL_TRICKS, handleEvent, setup,
  stateForEvent, stateForHook, stateForTool, writeEvent,
} from "../plugin/agentpet.js"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }

const dir = mkdtempSync(join(tmpdir(), "agentpet-plugin-"))
const eventPath = join(dir, "pet-events.json")
process.env.AGENTPET_EVENTS = eventPath
delete process.env.AGENTPET_DISABLE

try {
  // ---- loader contract ----------------------------------------------------
  // OpenCode v2 rejects a bare function; a file plugin must default-export
  // { id, setup } (or an effect plugin).
  assert.equal(plugin.id, "agentpet")
  assert.equal(typeof plugin.setup, "function")
  assert.equal(plugin.setup, setup)
  ok("default export is the v2 { id, setup } definition")

  // ---- state list ---------------------------------------------------------
  assert.equal(PET_STATES.length, 18)
  for (const state of ["grind", "boardslide", "treflip", "impossible", "bail", "getup"]) {
    assert.ok(PET_STATES.includes(state), `${state} missing from PET_STATES`)
  }
  ok("PET_STATES covers the 18 renderer states")

  // ---- tool -> trick ------------------------------------------------------
  const toolExpected = {
    read: "ollie",
    grep: "shuvit",
    edit: "kickflip",
    write: "kickflip",
    bash: "grind",
    task: "treflip",
    webfetch: "heelflip",
    todowrite: "manual",
  }
  for (const [tool, state] of Object.entries(toolExpected)) {
    assert.equal(stateForTool(tool), state, `${tool} should map to ${state}`)
    assert.equal(TOOL_TRICKS[tool], state)
  }
  assert.equal(stateForTool("EDIT"), "kickflip")
  assert.equal(stateForTool("mystery-tool"), "push")
  assert.equal(stateForTool(undefined), "push")
  ok("tool names map to tricks, unknown tools push")

  // ---- hook -> state ------------------------------------------------------
  const expected = {
    "tool.execute.before": "push",
    "tool.execute.after": "cruise",
    "permission.ask": "bail",
    "chat.message": "ollie",
    "session.idle": "getup",
    "session.error": "bail",
    "session.failed": "bail",
  }
  for (const [hook, state] of Object.entries(expected)) {
    assert.equal(stateForHook(hook), state, `${hook} should map to ${state}`)
  }
  for (const unrelated of ["message.updated", "session.created", ""]) {
    assert.equal(stateForHook(unrelated), null)
  }
  ok("hook names map to states; errors map to bail")

  // ---- v2 event -> state ------------------------------------------------
  const toolEvent = (tool, status) => ({
    type: "message.part.updated",
    properties: { part: { type: "tool", tool, state: { status } } },
  })
  assert.equal(stateForEvent(toolEvent("edit", "running")), "kickflip")
  assert.equal(stateForEvent(toolEvent("bash", "running")), "grind")
  assert.equal(stateForEvent(toolEvent("bash", "error")), "bail")
  assert.equal(stateForEvent(toolEvent("bash", "completed")), "cruise")
  assert.equal(stateForEvent(toolEvent("bash", "pending")), null)
  assert.equal(stateForEvent({ event: toolEvent("read", "running") }), "ollie")
  assert.equal(stateForEvent({ type: "message.part.updated", properties: { part: { type: "text" } } }), null)
  assert.equal(stateForEvent({ type: "session.idle" }), "getup")
  assert.equal(stateForEvent({ type: "session.error" }), "bail")
  assert.equal(stateForEvent({ type: "message.updated" }), null)
  assert.equal(stateForEvent(null), null)

  // Durable v2 records put their payload under `data`, not `properties`.
  assert.equal(stateForEvent({ type: "session.next.tool.called", data: { tool: "edit" } }), "kickflip")
  assert.equal(stateForEvent({ type: "session.next.tool.called", data: { tool: "bash" } }), "grind")
  assert.equal(stateForEvent({ type: "session.next.tool.success", data: {} }), "cruise")
  assert.equal(stateForEvent({ type: "session.next.tool.failed", data: {} }), "bail")
  assert.equal(stateForEvent({ type: "session.next.step.failed", data: {} }), "bail")
  assert.equal(stateForEvent({ type: "permission.v2.asked", data: {} }), "bail")
  assert.equal(stateForEvent({ type: "session.next.tool.progress", data: {} }), null)
  ok("v2 tool parts and durable session.next records map to tricks")

  // ---- v2 setup entrypoint -----------------------------------------------
  assert.equal(typeof setup, "function")
  const subscriptions = []
  let unsubscribed = false
  const unsub = await setup({
    event: {
      subscribe(fn) {
        subscriptions.push(fn)
        return () => { unsubscribed = true }
      },
    },
  })
  assert.equal(subscriptions.length, 1, "setup must subscribe to the event stream")
  assert.equal(typeof unsub, "function", "setup must return the unsubscribe function")
  assert.equal(JSON.parse(readFileSync(eventPath, "utf8")).state, "cruise")
  assert.equal(handleEvent(toolEvent("read", "running")), "ollie")
  await sleep(110)
  subscriptions[0](toolEvent("write", "running"))
  await sleep(110)
  assert.equal(JSON.parse(readFileSync(eventPath, "utf8")).state, "kickflip")
  subscriptions[0](toolEvent("bash", "error"))
  await sleep(110)
  assert.equal(JSON.parse(readFileSync(eventPath, "utf8")).state, "bail")
  unsub()
  assert.equal(unsubscribed, true)
  assert.equal(await setup({}), undefined, "a context without events is inert")
  ok("setup subscribes, drives events, and cleans up")

  // ---- direct event write -------------------------------------------------
  assert.equal(writeEvent("bail"), true)
  const written = JSON.parse(readFileSync(eventPath, "utf8"))
  assert.equal(written.state, "bail")
  assert.equal(typeof written.ts, "number")
  assert.ok(written.ts > 1_700_000_000_000)
  ok("writeEvent writes a valid {state, ts} document")

  assert.equal(writeEvent("nonsense"), false)
  assert.equal(writeEvent("grind"), true)
  assert.equal(JSON.parse(readFileSync(eventPath, "utf8")).state, "grind")
  ok("new tricks are accepted; invalid states are rejected")

  // ---- disable switch -----------------------------------------------------
  const disabledPath = join(dir, "disabled.json")
  process.env.AGENTPET_EVENTS = disabledPath
  process.env.AGENTPET_DISABLE = "1"
  assert.equal(writeEvent("push"), false)
  assert.equal(existsSync(disabledPath), false)
  delete process.env.AGENTPET_DISABLE
  process.env.AGENTPET_EVENTS = eventPath
  ok("AGENTPET_DISABLE=1 writes nothing")

  // ---- plugin hooks -------------------------------------------------------
  await sleep(110)
  const hooks = await AgentPetPlugin({})
  const readState = () => JSON.parse(readFileSync(eventPath, "utf8")).state

  await hooks["tool.execute.before"]({ tool: "edit" })
  assert.equal(readState(), "kickflip")
  ok("plugin tool.execute.before(edit) -> kickflip")

  await sleep(110)
  await hooks["tool.execute.before"]({ tool: "bash" })
  assert.equal(readState(), "grind")
  ok("plugin tool.execute.before(bash) -> grind")

  await sleep(110)
  await hooks["tool.execute.after"]({ tool: "bash" })
  assert.equal(readState(), "cruise")
  ok("plugin tool.execute.after -> cruise")

  await sleep(110)
  await hooks["permission.ask"]()
  assert.equal(readState(), "bail")
  ok("plugin permission.ask -> bail")

  await sleep(110)
  await hooks.event({ event: { type: "session.error" } })
  assert.equal(readState(), "bail")
  ok("plugin event session.error -> bail")

  await sleep(110)
  await hooks.event({ event: { type: "session.idle" } })
  assert.equal(readState(), "getup")
  ok("plugin event session.idle -> getup")

  await sleep(110)
  await hooks["chat.message"]({})
  assert.equal(readState(), "ollie")
  ok("plugin chat.message -> ollie")

  console.log(`\nPLUGIN MAP PASS — ${checks} checks`)
} finally {
  delete process.env.AGENTPET_EVENTS
  delete process.env.AGENTPET_DISABLE
  rmSync(dir, { recursive: true, force: true })
}
