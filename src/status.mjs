/**
 * Status parsing for `pet status`.
 *
 * Kitty's `ls` already tells us everything we need: each pane exposes its
 * foreground process command line, so the pet's own flags reveal its corner,
 * size, image-id base and event file. No extra state file to drift.
 */

import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Flatten kitty's os_windows -> tabs -> windows tree into panes. */
export function flattenPanes(osWindows) {
  const out = []
  for (const win of osWindows || []) {
    for (const tab of win.tabs || []) {
      for (const pane of tab.windows || []) out.push(pane)
    }
  }
  return out
}

/** Find the pet process and its arguments inside one pane. */
function petProcess(pane) {
  for (const proc of pane.foreground_processes || []) {
    const cmd = proc.cmdline || []
    const i = cmd.findIndex((arg) => arg === "pet" || arg === "pet.mjs" || arg.endsWith("/pet.mjs"))
    if (i >= 0) return { proc, args: cmd.slice(i + 1) }
  }
  return null
}

/**
 * Parse a pane into a pet summary, or null when the pane is not running a pet.
 * Returns the raw flags the process was started with.
 */
export function parsePane(pane) {
  const found = petProcess(pane)
  if (!found) return null
  const { proc, args } = found
  const value = (name) => {
    const i = args.indexOf(name)
    if (i < 0) return null
    const v = args[i + 1]
    return v && !v.startsWith("--") ? v : null
  }
  return {
    paneID: pane.id,
    pid: proc.pid,
    corner: value("--corner") || "bottom-right",
    size: Number(value("--size")) || null,
    idBase: value("--id-base"),
    events: value("--events"),
    model: value("--model"),
    clip: value("--clip"),
    rig: value("--rig"),
    focused: !!pane.is_focused,
  }
}

/** Read the event file behind a pane without throwing. */
export function readEvent(path, now = Date.now()) {
  if (!path) return { path: null, state: "ambient", ageMs: null }
  try {
    const ev = JSON.parse(readFileSync(path, "utf8"))
    const ts = Number(ev.ts)
    let state
    if (typeof ev.state === "string") state = ev.state
    else if (Array.isArray(ev.combo)) state = `combo: ${ev.combo.join(" -> ")}`
    else if (typeof ev.trick === "string") state = ev.trick
    else state = "unknown"
    return {
      path,
      state,
      ageMs: Number.isFinite(ts) ? Math.max(0, now - ts) : null,
    }
  } catch {
    return { path, state: "no events", ageMs: null }
  }
}

/** Compare two captured frames without decoding the PNG. */
export function framesDiffer(a, b) {
  return Boolean(a && b) && !a.equals(b)
}

/** Capture one pane to a PNG with kitty's own renderer. */
export function capturePaneFrame({ socket, paneID, path }) {
  execFileSync("kitten", [
    "@", "--to", `unix:${socket}`, "screenshot", "--match", `id:${paneID}`, path,
  ], {
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 5000,
  })
  return readFileSync(path)
}

/**
 * Take two screenshots of every pet pane `delayMs` apart. A pane whose PNG
 * bytes changed is animating; identical bytes mean it is stuck or not started.
 * Bytes are a cheap, decoder-free oracle and the pet hides the cursor, so no
 * blinking-text false positives.
 */
export async function checkAnimation({ socket, panes, delayMs = 600 }) {
  const dir = mkdtempSync(join(tmpdir(), "agentpet-health-"))
  const before = new Map()
  const health = new Map()
  try {
    for (const pane of panes) {
      const path = join(dir, `pane-${pane.paneID}-a.png`)
      try {
        before.set(pane.paneID, capturePaneFrame({ socket, paneID: pane.paneID, path }))
      } catch (e) {
        health.set(pane.paneID, { animating: null, error: String(e.message || e) })
      }
    }
    if (before.size > 0) await new Promise((r) => setTimeout(r, delayMs))
    for (const pane of panes) {
      if (!before.has(pane.paneID)) continue
      const path = join(dir, `pane-${pane.paneID}-b.png`)
      try {
        const after = capturePaneFrame({ socket, paneID: pane.paneID, path })
        health.set(pane.paneID, {
          animating: framesDiffer(before.get(pane.paneID), after),
          bytes: after.length,
          error: null,
        })
      } catch (e) {
        health.set(pane.paneID, { animating: null, error: String(e.message || e) })
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return panes.map((pane) => ({ ...pane, health: health.get(pane.paneID) || null }))
}

/** True only when every pet pane proved it is animating. */
export function allAnimating(status) {
  return Boolean(status && status.panes.length > 0
    && status.panes.every((p) => p.health && p.health.animating === true))
}

/** Set the OS window title that contains a pane (opt-in health alert). */
export function setWindowTitle({ socket, paneID, text }) {
  execFileSync("kitten", [
    "@", "--to", `unix:${socket}`, "set-os-window-title", "--match", `id:${paneID}`, text,
  ], {
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 5000,
  })
}

/** Build the serializable status document used by both text and --json. */
export function collectStatus({ socket, osWindows, now = Date.now() }) {
  const panes = flattenPanes(osWindows)
    .map(parsePane)
    .filter(Boolean)
    .map((pane) => ({ ...pane, event: readEvent(pane.events, now) }))
  return {
    socket,
    windows: (osWindows || []).length,
    panes,
  }
}

/** Compact age for the one-line pane summaries. */
export function formatAge(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  return `${Math.floor(ms / 60_000)}m`
}

/** Human-readable status block. */
export function formatStatus(status) {
  const { socket, windows, panes } = status
  const head = `agentpet: ${panes.length} pet pane${panes.length === 1 ? "" : "s"} in ${windows} OS window${windows === 1 ? "" : "s"} (${socket})`
  if (panes.length === 0) return `${head}\n  (no pet panes found)`

  const lines = [head]
  for (const pane of panes) {
    const bits = [`pane ${pane.paneID}`, `pid ${pane.pid ?? "?"}`, pane.corner]
    if (pane.size) bits.push(`${pane.size}px`)
    if (pane.idBase) bits.push(`id-base ${pane.idBase}`)
    if (pane.model) bits.push(`model ${String(pane.model).split(/[\\/]/).pop()}`)
    if (pane.clip) bits.push(`clip ${pane.clip}`)
    if (pane.rig) bits.push("rig override")
    if (pane.focused) bits.push("focused")
    const label = pane.event.ageMs === null
      ? pane.event.state
      : `last ${pane.event.state} (${formatAge(pane.event.ageMs)} ago)`
    lines.push(`  ${bits.join("  ")} — ${label}`)
    lines.push(`    events: ${pane.event.path || "(ambient)"}`)
    if (pane.health) {
      const h = pane.health
      const text = h.animating === true ? "animating"
        : h.animating === false ? "static (two frames identical)"
        : `unavailable (${h.error || "no screenshot"})`
      lines.push(`    animation: ${text}`)
      if (pane.history) lines.push(`    history: ${pane.history}`)
    }
  }
  return lines.join("\n")
}
