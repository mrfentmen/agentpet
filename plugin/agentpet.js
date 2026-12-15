/**
 * agentpet — OpenCode plugin that turns agent activity into skater events.
 *
 * It never talks to the terminal itself. It writes the tiny event file that
 * `pet skate --events` polls:
 *
 *     {"state": "kickflip", "ts": 1792820000000}
 *
 * OpenCode v2 loads file plugins as `{ id, setup }`. The setup context exposes
 * the server event stream (`ctx.event.subscribe`), so tool activity arrives as
 * `message.part.updated` events with `part.type === "tool"`. A legacy v1 hook
 * table is still exported as `AgentPetPlugin` for older OpenCode builds.
 *
 * Install by copying this file into ~/.config/opencode/plugin/ and restarting
 * OpenCode (or point a project plugin dir at it). Escape hatches:
 *
 *     AGENTPET_EVENTS=/tmp/pet-events.json   # where to write (default)
 *     AGENTPET_DISABLE=1                     # write no events at all
 *
 * Failure policy: a pet must never break the agent, so every I/O error is
 * swallowed and reported only by the boolean return value.
 */

import { renameSync, unlinkSync, writeFileSync } from "node:fs"

/** Every state the software renderer understands (src/skater.mjs TRICKS). */
export const PET_STATES = [
  "cruise", "push", "manual", "powerslide", "ollie", "kickflip", "heelflip",
  "treflip", "impossible", "shuvit", "shuv360", "boneless", "nocomply",
  "grind", "boardslide", "land", "bail", "getup",
]

const VALID = new Set(PET_STATES)
const DEFAULT_PATH = "/tmp/pet-events.json"
const THROTTLE_MS = 80

/**
 * Tool name -> trick. Reading is a small hop, writing is a flip, a long shell
 * job is a grind, a subagent is a 360 flip. Unknown tools still push.
 */
export const TOOL_TRICKS = {
  read: "ollie",
  grep: "shuvit",
  glob: "shuvit",
  list: "shuvit",
  ls: "shuvit",
  edit: "kickflip",
  write: "kickflip",
  patch: "kickflip",
  bash: "grind",
  task: "treflip",
  webfetch: "heelflip",
  todowrite: "manual",
}

/** Map a tool name to a trick; anything unknown becomes a push. */
export function stateForTool(tool) {
  const key = String(tool || "").toLowerCase()
  return TOOL_TRICKS[key] || "push"
}

/** Map an OpenCode v1 hook name to a skater state, or null when unrelated. */
export function stateForHook(name) {
  switch (name) {
    case "tool.execute.before": return "push"
    case "tool.execute.after": return "cruise"
    case "permission.ask": return "bail"
    case "chat.message": return "ollie"
    case "session.idle": return "getup"
    case "session.error": return "bail"
    case "session.failed": return "bail"
    default: return null
  }
}

/**
 * Map a decoded OpenCode v2 event to a skater state.
 *
 * Accepts the raw event (`{type, properties}`) and the v1 hook wrapper
 * (`{event: {type, properties}}`). Tool parts carry their lifecycle in
 * `state.status`: running starts the trick, error bails, completed rolls on.
 */
export function stateForEvent(event) {
  if (!event || typeof event !== "object") return null
  const ev = event.event && typeof event.event === "object" ? event.event : event
  const type = ev.type
  if (!type) return null

  // OpenCode v2 uses two envelopes: the SDK event union carries `properties`,
  // while the durable `session.next.*` records carry `data`. Merge both so a
  // future event carrying a bit of each still maps correctly.
  const props = {
    ...(ev.data && typeof ev.data === "object" ? ev.data : {}),
    ...(ev.properties && typeof ev.properties === "object" ? ev.properties : {}),
  }

  // Session-level outcomes first: they must not be mistaken for a tool update.
  if (type === "session.error" || type === "session.failed" || type === "session.next.step.failed") return "bail"
  if (type === "session.idle") return "getup"
  if (type === "session.created" || type === "session.updated") return "cruise"
  if (type === "permission.asked" || type === "permission.v2.asked" || type === "permission.updated") return "bail"

  // The durable v2 tool lifecycle. `called` is the only one that names the
  // tool; success/failure mirror the message-part statuses.
  if (type === "session.next.tool.called") return stateForTool(props.tool)
  if (type === "session.next.tool.success") return "cruise"
  if (type === "session.next.tool.failed") return "bail"

  if (type === "message.part.updated") {
    const part = props.part || ev.part
    if (!part || part.type !== "tool") return null
    const status = part.state && part.state.status
    if (status === "error") return "bail"
    if (status === "running") return stateForTool(part.tool)
    if (status === "completed") return "cruise"
    return null
  }

  return stateForHook(type)
}

/**
 * Atomically write one event. Returns true on success, false when disabled,
 * rejected, or when the write failed for any reason.
 *
 * @param {string} state one of PET_STATES
 * @param {string} [path]
 * @returns {boolean}
 */
export function writeEvent(state, path = process.env.AGENTPET_EVENTS || DEFAULT_PATH) {
  if (process.env.AGENTPET_DISABLE === "1") return false
  if (!VALID.has(state)) return false

  let tmp = null
  try {
    tmp = `${path}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify({ state, ts: Date.now() }))
    renameSync(tmp, path) // atomic: pet never reads a half-written file
    return true
  } catch {
    if (tmp) {
      try { unlinkSync(tmp) } catch {}
    }
    return false
  }
}

// Per-process throttle: newest state wins, at most one write per THROTTLE_MS.
let lastWrite = 0
let pending = null
let timer = null

function emit(state) {
  if (process.env.AGENTPET_DISABLE === "1") return false
  const now = Date.now()
  const wait = THROTTLE_MS - (now - lastWrite)
  if (wait <= 0) {
    lastWrite = now
    return writeEvent(state)
  }
  pending = state
  if (!timer) {
    timer = setTimeout(() => {
      timer = null
      const next = pending
      pending = null
      if (next) {
        lastWrite = Date.now()
        writeEvent(next)
      }
    }, wait)
    if (typeof timer.unref === "function") timer.unref()
  }
  return true
}

/** Feed one event through the mapping and emitter. Returns the state sent. */
export function handleEvent(event) {
  const state = stateForEvent(event)
  if (state) emit(state)
  return state
}

/**
 * OpenCode v2 setup entrypoint.
 *
 * Subscribes to the server event stream and returns the unsubscribe function
 * so the plugin scope can clean itself up. An unavailable event stream is not
 * fatal — the plugin simply becomes inert instead of breaking the agent.
 *
 * @param {object} ctx OpenCode v2 PluginContext
 * @returns {Promise<Function|undefined>}
 */
export async function setup(ctx) {
  // Clear a stale event file so a restarted pet starts on its ambient reel —
  // unless the launcher holds the pet until session activity (shared pane).
  if (process.env.AGENTPET_HOLD !== "1") writeEvent("cruise")

  let sub
  try {
    sub = ctx && ctx.event && typeof ctx.event.subscribe === "function"
      ? ctx.event.subscribe((event) => { handleEvent(event) })
      : undefined
  } catch {
    return undefined
  }

  if (typeof sub === "function") return sub
  if (sub && typeof sub.dispose === "function") return () => sub.dispose()
  return undefined
}

/**
 * Legacy OpenCode v1 server plugin entrypoint.
 *
 * @param {object} _input OpenCode PluginInput (unused: the pet is one-way)
 * @returns {Promise<object>} hook table
 */
export async function AgentPetPlugin(_input) {
  return {
    event: async ({ event }) => { handleEvent({ event }) },
    "tool.execute.before": async (input) => {
      emit(stateForTool(input && input.tool))
    },
    "tool.execute.after": async () => { emit("cruise") },
    "permission.ask": async () => { emit("bail") },
    "chat.message": async () => { emit("ollie") },
  }
}

export default { id: "agentpet", setup }
