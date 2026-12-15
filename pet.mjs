#!/usr/bin/env node
/**
 * pet — the agent pet CLI.
 *
 *   pet demo            — spinning torus at 30fps as true-color pixels in kitty
 *   pet skate           — trick reel parked in a terminal corner (default 12fps)
 *   pet skate --events FILE
 *                       — agent events: {"state"|"trick"|"combo", "ts"}
 *   pet tricks          — list every trick the renderer knows
 *   pet models          — inventory assets/models (format, tris, joints, clips)
 *   pet kick a[,b,c]    — write an event (a combo when comma-separated)
 *   pet shot            — headless still to PNG
 *   pet demo --selftest — ACK-based protocol check inside a kitty window
 */

import { performance } from "node:perf_hooks"
import { execFileSync } from "node:child_process"
import { renderDonut } from "./src/donut.mjs"
import { encodePNG } from "./src/png.mjs"
import { clearImage, clearDisplayed, sendFrame, sendRawFrame, setIdBase, write, hideCursor, showCursor } from "./src/kitty.mjs"
import { cellSpan, cornerCursor, fitToCorner, parseCellSizePx } from "./src/place.mjs"
import { fitLabel, labelCell } from "./src/label.mjs"
import { writeFileSync, readFileSync, mkdirSync, readdirSync } from "node:fs"
import { dirname, extname, join, relative } from "node:path"
import { stateAt, blendedPose, DUR, TRICKS, TRICK_NAMES, renderSkater, trickLabel } from "./src/skater.mjs"
import { TrickDirector } from "./src/director.mjs"
import { allAnimating, checkAnimation, collectStatus, formatStatus, setWindowTitle } from "./src/status.mjs"
import { loadModelCached } from "./src/model/load.mjs"
import { renderModel } from "./src/model/render.mjs"
import { describeRig, loadRig, matchBones } from "./src/model/rig.mjs"
import { modelStats } from "./src/model/types.mjs"
import { McpClient } from "./src/mcp/client.mjs"
import { downsample } from "./src/aa.mjs"
import { createRoam, stepRoam } from "./src/roam.mjs"

const argv = process.argv.slice(2)
const cmd = argv[0] || "demo"
const VALUED_FLAGS = new Set([
  "out", "fps", "size", "frames", "id", "id-base", "events", "corner", "state", "t", "socket",
  "interval", "health-delay", "model", "rig", "clip", "model-yaw", "url", "command", "match", "aa",
  "dir", "rig-from", "rail", "opacity",
])
const flags = {}
for (let i = cmd === "demo" ? 1 : 0; i < argv.length; i++) {
  const m = argv[i].match(/^--([^=]+)(?:=(.*))?$/)
  if (!m) continue
  const name = m[1]
  if (m[2] !== undefined) flags[name] = m[2]
  else if (VALUED_FLAGS.has(name) && i + 1 < argv.length) flags[name] = argv[++i]
  else flags[name] = true
}

const clampFps = (v) => Math.max(1, Math.min(30, Number(v) || 12))
if (flags["id-base"] !== undefined) {
  const base = Number(flags["id-base"])
  if (!Number.isInteger(base) || base < 0) {
    console.error("--id-base must be a non-negative integer")
    process.exit(2)
  }
  setIdBase(base) // keep two pets' image ids from colliding on a shared tty
}

const FPS = Number(flags.fps) ? clampFps(flags.fps) : 30
// PNG frames compress our flat art roughly 20x compared with raw RGBA, so the
// loop can run at 20fps even at 384px (measured ~12 ms/frame inc. render+AA).
const SKATE_FPS = Number(flags.fps) ? clampFps(flags.fps) : 20
const SIZE = Number(flags.size) || 128
const ID = 1
// Separate image id for the live skate loop: the raw double-buffer used by the
// demo must not collide with the PNG frames, and cleanup clears both.
const SKATE_ID = 2
const MODEL_YAW = Number(flags["model-yaw"]) || 0
// Supersample then box-filter. 2x costs one extra render pass and removes the
// stair-step edges the software rasterizer otherwise leaves on every limb.
const AA = Math.max(1, Math.min(3, Number(flags.aa) || 2))
// Global pet translucency for shared panes: 1 = solid, 0.6 = chat reads
// through him. Applied to the alpha channel pre-downsample so edges stay clean.
const _op = Number(flags.opacity ?? 1)
const OPACITY = Number.isFinite(_op) ? Math.max(0, Math.min(1, _op)) : 1
// Rows of clearance between the image bottom and the window bottom (--rail).
// The input-box rail sits ~8 rows up in a 38-row window.
const _rail = Number(flags.rail ?? 8)
const RAIL = Number.isFinite(_rail) ? Math.max(2, Math.min(40, Math.round(_rail))) : 8
/** Scale every alpha byte so the pet can sit over chat text. */
function scaleAlpha(rgba, k) {
  if (!(k < 1)) return rgba
  for (let o = 3; o < rgba.length; o += 4) rgba[o] = Math.round(rgba[o] * k)
  return rgba
}

let activeLabel = null // set by skate so cleanup can erase it

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Ask kitty for its cell size (ESC[16t) so the image can be parked in a
 * corner with real geometry instead of guessed cells. The reply is
 * ESC[6;<cellH>;<cellW>t. Falls back to a sane Retina default if the
 * terminal never answers (kitty does; dumb ptys do not).
 */
async function queryGeometry(waitMs = 400) {
  const fallback = {
    cols: process.stdout.columns || 80,
    rows: process.stdout.rows || 24,
    cellW: 16,
    cellH: 32,
  }
  if (!process.stdin.isTTY) return fallback

  let acc = ""
  const onData = (d) => { acc += d }
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", onData)
  await write("\x1b[16t")
  await sleep(waitMs)
  process.stdin.off("data", onData)
  process.stdin.setRawMode(false)
  process.stdin.pause()

  const cell = parseCellSizePx(acc)
  return {
    cols: process.stdout.columns || 80,
    rows: process.stdout.rows || 24,
    cellW: cell ? cell.width : fallback.cellW,
    cellH: cell ? cell.height : fallback.cellH,
  }
}

let A = 1.05
let B = 0.55

function donutFrame() {
  const rgba = renderDonut(SIZE, SIZE, A, B)
  A += 0.021
  B += 0.043
  return rgba
}

function frameColor() {
  const rgba = renderDonut(SIZE, SIZE, A, B)
  A += 0.021
  B += 0.043
  return encodePNG(SIZE, SIZE, rgba)
}

async function cleanup() {
  if (activeLabel) {
    try { await activeLabel.clear() } catch {}
    activeLabel = null
  }
  await clearImage(ID) // selftest/png path
  await clearImage(SKATE_ID) // live skate PNG frames
  await clearDisplayed() // raw animation double-buffer id
  await showCursor()
  // Home without a newline: a trailing newline on the bottom row would scroll
  // the whole pane and drag the parked pet up by one row.
  await write("\x1b[H")
}

async function runSelftest(outPath, frames = 6) {
  const boot = { boot: true, node: process.execPath, pid: process.pid, ts: new Date().toISOString() }
  if (outPath) {
    try { writeFileSync(outPath, JSON.stringify(boot, null, 2)) } catch {}
  }
  if (!process.stdout.isTTY) {
    const err = { ...boot, stage: "not-tty", pass: false }
    if (outPath) { try { writeFileSync(outPath, JSON.stringify(err, null, 2)) } catch {} }
    console.error("selftest must run inside a real terminal (kitty)")
    process.exit(1)
  }

  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.setEncoding("utf8")

  const responses = []
  let acc = ""
  const resRe = /\x1b_Gi=\d+;(OK|\s*ERR[^\x1b\\\s]{0,120}[^\\]*)\x1b\\/g
  process.stdin.on("data", (d) => {
    acc += d
    let m
    while ((m = resRe.exec(acc))) {
      responses.push(m[1] === "OK" ? "OK" : String(m[1]).trimStart())
    }
    acc = acc.slice(resRe.lastIndex < acc.length ? resRe.lastIndex : acc.length)
  })

  const result = { frames, ok: 0, err: 0, errors: [], pass: false }
  await hideCursor()
  try {
    for (let f = 0; f < frames; f++) {
      await sendFrame(frameColor(), { id: ID, q: 2 })
      // responses arrive asynchronously; sleep a beat per frame
      await new Promise((r) => setTimeout(r, Math.max(30, 120)))
    }
    // wait for stragglers
    await new Promise((r) => setTimeout(r, 300))
  } finally {
    result.ok = responses.filter((r) => r === "OK").length
    result.errors = responses.filter((r) => r !== "OK")
    result.err = result.errors.length
    result.pass = result.ok >= frames
    await cleanup()
    if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 2))
    // console.log for the human inside the kitty window
    console.log(`SELFTEST ${result.pass ? "PASSED" : "FAILED"} — frames=${frames} ok=${result.ok} err=${result.err}`, result.errors.slice(0, 3))
    process.exit(result.pass ? 0 : 1)
  }
}
async function runDemo(frameFn, emit, fps = FPS, origin = null, hide = true) {
  if (!process.stdout.isTTY) {
    console.error("pet demo|skate must run inside a terminal (kitty). Try: node pet.mjs demo")
    process.exit(1)
  }

  let alive = true
  process.on("SIGINT", onExit)
  process.on("SIGTERM", onExit)

  async function onExit() {
    alive = false
    await cleanup()
    process.exit(0)
  }

  if (hide) await hideCursor()
  if (origin) await write(`\x1b[${origin.row};${origin.col}H`)

  const maxFrames = Number(flags.frames) || Infinity
  const delay = 1000 / clampFps(fps)
  let t0 = performance.now()
  let i = 0
  while (alive && i < maxFrames) {
    await emit(frameFn())
    i++
    t0 += delay
    const wait = t0 - performance.now()
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait))
    } else {
      // fell behind: drop backpressure and resync
      t0 = performance.now()
    }
    if (!process.stdout.isTTY) break
  }
}

/**
 * skate mode: ambient show reel until an agent event lands, then the trick
 * director owns the screen (combos, priorities, landing after aerials).
 * Events are re-read every frame; the director rejects stale timestamps, so
 * reading the same file 12x/second is harmless.
 */
function skateFrame(size, renderOpts = null, { hold = false } = {}) {
  const evPath = flags.events
  const director = new TrickDirector()
  const t0 = Date.now()
  const draw = (state, lt, poseOverride = null, railScale = 1) => {
    const px = size * AA
    const frame = renderOpts && renderOpts.model
      ? renderModel(renderOpts.model, px, px, state, lt, { ...renderOpts, pose: poseOverride })
      : renderSkater(px, px, state, lt, poseOverride, railScale)
    const rgba = AA > 1 ? downsample(frame, px, px, AA).rgba : frame
    return scaleAlpha(rgba, OPACITY)
  }
  // The previous frame's trick feeds the boundary blend (blendedPose), so
  // transitions ease instead of teleporting the board, arms and rail.
  let prevState = null
  // Hold mode (shared OpenCode pane): render nothing until the first session
  // event lands, so the pet doesn't skate over the session picker.
  let awake = !hold
  return () => {
    if (evPath) {
      try {
        const ev = JSON.parse(readFileSync(evPath, "utf8"))
        if (ev && typeof ev.ts === "number") {
          if (!awake && ev.ts >= t0) awake = true
          if (Array.isArray(ev.combo)) director.submitCombo(ev.combo, ev.ts)
          else if (typeof ev.trick === "string") director.submit(ev.trick, ev.ts)
          else if (typeof ev.state === "string") director.submit(ev.state, ev.ts)
        }
      } catch {}
    }
    if (!awake) return null
    let front = director.tick()
    if (!front) front = stateAt((Date.now() - t0) / 1000)
    const blended = blendedPose(prevState, front.state, front.lt)
    prevState = front.state
    return { rgba: draw(front.state, front.lt, blended.pose, blended.rail), state: front.state }
  }
}

/** Load a model + rig once, or report why the procedural pet is still used. */
async function loadModelBundle() {
  if (!flags.model) return null
  try {
    const model = await loadModelCached(flags.model, {
      autorig: Boolean(flags.autorig),
      rigFrom: flags["rig-from"] || null,
    })
    const override = flags.rig ? await loadRig(flags.rig) : {}
    const rig = matchBones(model.nodes, override)
    const stats = modelStats(model)
    console.error(`model: ${stats.name} ${stats.format} ${stats.vertices}v/${stats.triangles}t ${stats.joints}j ${stats.animations.length} clip${stats.animations.length === 1 ? "" : "s"}`)
    if (stats.joints === 0) console.error("model: no skeleton — tricks will move the mesh rigidly")
    const matched = describeRig(rig)
    if (matched) console.error(`rig: ${matched}`)
    for (const warning of model.warnings || []) console.error(`model warning: ${warning}`)
    return { model, rig }
  } catch (e) {
    console.error(`model: ${e.message}`)
    console.error("model: falling back to the procedural skater")
    return null
  }
}

/**
 * One-line trick label beside the pet. Writes only when the trick changes and
 * restores the cursor, because any text write moves it and the image frames
 * rely on C=1 to stay pinned.
 */
function makeLabeler({ at, geo, size, corner }) {
  const span = cellSpan(size, size, geo.cellW, geo.cellH)
  const cell = labelCell({ at, imageRows: span.rows, corner, rows: geo.rows, cols: geo.cols })
  let last = null
  let lastWidth = 0
  const restore = () => write(`\x1b[${at.row};${at.col}H`)
  return {
    async show(state) {
      const text = fitLabel(trickLabel(state), cell.maxLen)
      if (text === "" || text === last) return
      const padded = text.padEnd(lastWidth, " ")
      lastWidth = Math.max(lastWidth, text.length)
      last = text
      await write(`\x1b[${cell.row};${cell.col}H\x1b[90m${padded}\x1b[0m`)
      await restore()
    },
    async clear() {
      if (last === null) return
      await write(`\x1b[${cell.row};${cell.col}H${" ".repeat(lastWidth)}`)
      last = null
      lastWidth = 0
      await restore()
    },
  }
}

async function main() {
  if (cmd === "shot") {
    // Render a single still frame to a PNG file — no terminal needed.
    // Verifiable with kitten icat, and by scripts, headless.
    const state = flags.state || "ollie"
    if (!DUR[state]) {
      console.error(`unknown trick ${state}; using ollie (see: pet tricks)`)
    }
    const t = Number(flags.t) || 0.5
    const bundle = flags.model ? await loadModelBundle() : null
    const px = SIZE * AA
    const big = bundle
      ? renderModel(bundle.model, px, px, DUR[state] ? state : "ollie", t, {
        rig: bundle.rig, clip: flags.clip, noClips: Boolean(flags["no-clips"]), yaw: MODEL_YAW,
      })
      : flags.donut
        ? renderDonut(px, px, A, B)
        : renderSkater(px, px, DUR[state] ? state : "ollie", t)
    const rgba = scaleAlpha(AA > 1 ? downsample(big, px, px, AA).rgba : big, OPACITY)
    const png = encodePNG(SIZE, SIZE, rgba)
    const out = flags.out || "/tmp/pet-shot.png"
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, png)
    console.log(`wrote ${out} — ${png.length} bytes, ${SIZE}x${SIZE}`)
    process.exit(0)
  }
  if (cmd === "model") {
    const sub = argv[1] || "info"
    const file = argv[2] || flags.model
    if (sub !== "info") {
      console.error(`pet model ${sub} — supported: pet model info FILE`)
      process.exit(2)
    }
    if (!file) {
      console.error("usage: pet model info FILE [--json] [--rig FILE] [--autorig] [--rig-from DONOR]")
      process.exit(2)
    }
    try {
      const model = await loadModelCached(file, {
        autorig: Boolean(flags.autorig),
        rigFrom: flags["rig-from"] || null,
      })
      const override = flags.rig ? await loadRig(flags.rig) : {}
      const rig = matchBones(model.nodes, override)
      const stats = modelStats(model)
      const report = {
        ...stats,
        warnings: model.warnings || [],
        rig: { bones: rig.matched, axes: rig.axes },
      }
      if (flags.json) {
        console.log(JSON.stringify(report, null, 2))
      } else {
        console.log(`model:      ${stats.name} (${stats.format})`)
        console.log(`geometry:   ${stats.meshes} mesh${stats.meshes === 1 ? "" : "es"}, ${stats.vertices} vertices, ${stats.triangles} triangles`)
        console.log(`materials:  ${stats.materials} (${stats.textures} textured)`)
        console.log(`rig:        ${stats.nodes} nodes, ${stats.skins} skin${stats.skins === 1 ? "" : "s"}, ${stats.joints} joints`)
        for (const clip of stats.animations) console.log(`clip:       ${clip.name} (${clip.channels} channels)`)
        const { min, max } = stats.bounds
        console.log(`bounds:     min [${min.map((v) => v.toFixed(3)).join(", ")}] max [${max.map((v) => v.toFixed(3)).join(", ")}]`)
        console.log(`bones:      ${describeRig(rig) || "(no semantic bones matched)"}`)
        for (const warning of report.warnings) console.log(`warning:    ${warning}`)
      }
      process.exit(0)
    } catch (e) {
      console.error(`model: ${e.message}`)
      process.exit(1)
    }
  }
  if (cmd === "mcp") {
    const sub = argv[1] || "list"
    if (sub !== "list") {
      console.error(`pet mcp ${sub} — supported: pet mcp list --url URL | --command \"CMD\"`)
      process.exit(2)
    }
    const url = flags.url || process.env.AGENTPET_MCP_URL
    const commandLine = flags.command || process.env.AGENTPET_MCP_COMMAND
    if (!url && !commandLine) {
      console.error("usage: pet mcp list --url URL | --command \"node server.mjs\"")
      process.exit(2)
    }
    const parts = String(commandLine || "").trim().split(/\s+/).filter(Boolean)
    let client
    try {
      client = await McpClient.connect({
        url,
        command: parts[0],
        args: parts.slice(1),
        timeoutMs: 15000,
      })
      const [tools, resources] = await Promise.all([
        client.listTools().catch((e) => ({ error: e.message })),
        client.listResources().catch((e) => ({ error: e.message })),
      ])
      const report = {
        server: client.server && client.server.serverInfo ? client.server.serverInfo : null,
        tools: Array.isArray(tools) ? tools.map((t) => ({ name: t.name, description: t.description || "" })) : tools,
        resources,
      }
      if (flags.json) console.log(JSON.stringify(report, null, 2))
      else {
        console.log(`mcp: ${report.server ? `${report.server.name} ${report.server.version || ""}` : "connected"}`)
        if (Array.isArray(report.tools)) {
          console.log(`tools: ${report.tools.length}`)
          for (const tool of report.tools) console.log(`  ${tool.name}${tool.description ? ` — ${tool.description}` : ""}`)
        } else console.log(`tools: error — ${report.tools.error}`)
        if (Array.isArray(report.resources)) {
          console.log(`resources: ${report.resources.length}`)
          for (const r of report.resources) console.log(`  ${r.uri}${r.name ? ` — ${r.name}` : ""}`)
        } else console.log(`resources: error — ${report.resources.error}`)
      }
      if (client) await client.close().catch(() => {})
      process.exit(0)
    } catch (e) {
      if (client) await client.close().catch(() => {})
      console.error(`mcp: ${e.message}`)
      process.exit(1)
    }
  }
  if (cmd === "models") {
    // Inventory of local assets: shows which files carry their own skeleton so
    // a rigged DAE/GLB is used as-is instead of going through the auto-rig.
    const root = flags.dir || "assets/models"
    const found = []
    const walk = (dir) => {
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        if (![".glb", ".gltf", ".dae", ".obj"].includes(extname(entry.name).toLowerCase())) continue
        found.push(full)
      }
    }
    walk(root)
    if (found.length === 0) {
      console.log(`no models in ${root} — drop a .glb/.gltf/.dae/.obj (with its textures) there`)
      process.exit(0)
    }
    const report = []
    for (const file of found.sort()) {
      let line = { file: relative(process.cwd(), file), format: extname(file).slice(1).toLowerCase(), joints: 0, meshes: 0, triangles: 0, clips: 0, error: null }
      try {
        const model = await loadModelCached(file)
        const stats = modelStats(model)
        line = { ...line, format: stats.format, joints: stats.joints, meshes: stats.meshes, triangles: stats.triangles, clips: stats.animations.length }
      } catch (e) {
        line.error = e.message
      }
      report.push(line)
    }
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      for (const r of report) {
        if (r.error) {
          console.log(`${r.file}  ERR  ${r.error}`)
          continue
        }
        const rig = r.joints > 0 ? `${r.joints} joints${r.clips ? `, ${r.clips} clips` : ""}` : "static (use --autorig or --rig-from donor.glb)"
        console.log(`${r.file}\n  ${r.format}  ${r.meshes} mesh${r.meshes === 1 ? "" : "es"}  ${r.triangles} tris  ${rig}`)
      }
    }
    process.exit(0)
  }
  if (cmd === "tricks") {
    for (const name of TRICK_NAMES) {
      const t = TRICKS[name]
      console.log(`${name.padEnd(12)} ${t.label.padEnd(12)} ${String(t.dur).padStart(4)}s  ${t.kind}`)
    }
    process.exit(0)
  }
  if (cmd === "status") {
    const sock = flags.socket || process.env.AGENTPET_SOCK || "/tmp/agentpet-pet.sock"
    const interval = Math.max(250, Math.min(10_000, Number(flags.interval) || 1000))
    const healthDelay = Math.max(100, Math.min(5000, Number(flags["health-delay"]) || 600))
    const doHealth = Boolean(flags.health || flags.strict) // --strict implies a health check
    const read = () => {
      try {
        const osWindows = JSON.parse(execFileSync("kitten", ["@", "--to", `unix:${sock}`, "ls"], {
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"],
        }))
        return collectStatus({ socket: sock, osWindows, now: Date.now() })
      } catch {
        return null
      }
    }
    const readAll = async () => {
      const status = read()
      if (status && doHealth && status.panes.length > 0) {
        status.panes = await checkAnimation({ socket: sock, panes: status.panes, delayMs: healthDelay })
        if (flags.alert) {
          const bad = status.panes.find((p) => !p.health || p.health.animating !== true)
          const text = bad
            ? `agentpet: pane ${bad.paneID} ${bad.health && bad.health.animating === false ? "static" : "health error"}`
            : `agentpet: ${status.panes.length} pane${status.panes.length === 1 ? "" : "s"} animating`
          try { setWindowTitle({ socket: sock, paneID: status.panes[0].paneID, text }) } catch {}
        }
      }
      return status
    }
    const render = (status) => {
      // One-shot JSON is pretty; watch mode is newline-delimited JSON.
      const indent = flags.watch ? undefined : 2
      if (status) {
        if (flags.json) console.log(JSON.stringify(status, null, indent))
        else console.log(formatStatus(status))
      } else if (flags.json) {
        console.log(JSON.stringify({ running: false, socket: sock }, null, indent))
      } else {
        console.error(`agentpet: not running (${sock})`)
      }
    }

    if (!flags.watch) {
      const status = await readAll()
      render(status)
      if (!status || status.panes.length === 0) process.exit(1)
      process.exit(flags.strict && !allAnimating(status) ? 2 : 0)
    }

    let stop = false
    let strictFail = false
    const history = new Map()
    process.once("SIGINT", () => { stop = true })
    process.once("SIGTERM", () => { stop = true })
    while (!stop) {
      if (!flags.json && process.stdout.isTTY) process.stdout.write("\x1b[2J\x1b[H")
      const status = await readAll()
      if (flags.strict) strictFail = !allAnimating(status)
      if (status && doHealth) {
        for (const pane of status.panes) {
          if (!pane.health) continue
          const mark = pane.health.animating === true ? "#" : pane.health.animating === false ? "." : "!"
          const next = `${history.get(pane.paneID) || ""}${mark}`.slice(-20)
          history.set(pane.paneID, next)
          pane.history = next
        }
      }
      render(status)
      await sleep(interval)
    }
    process.exit(flags.strict && strictFail ? 2 : 0)
  }
  if (cmd === "kick") {
    const raw = String(argv[1] || "bail")
    const names = raw.split(",").map((s) => s.trim()).filter(Boolean)
    const bad = names.filter((s) => !TrickDirector.isTrick(s))
    if (names.length === 0 || bad.length > 0) {
      console.error(`unknown trick${bad.length === 1 ? "" : "s"}: ${bad.join(", ") || "(none)"}`)
      console.error(`known: ${TRICK_NAMES.join(", ")}`)
      process.exit(2)
    }
    const payload = names.length > 1
      ? { combo: names, ts: Date.now() }
      : { state: names[0], ts: Date.now() }
    writeFileSync(flags.out || "/tmp/pet-events.json", JSON.stringify(payload))
    console.log("kicked:", names.join(" -> "))
    process.exit(0)
  }
  if (cmd === "demo") {
    if (flags.selftest) await runSelftest(flags.out, Number(flags.frames) || 6)
    else if (flags.png) await runDemo(frameColor, (b) => sendFrame(b, { id: ID }))
    else await runDemo(donutFrame, (b) => sendRawFrame(b, SIZE, SIZE))
  } else if (cmd === "skate") {
    const bundle = await loadModelBundle()
    const renderOpts = bundle ? {
      model: bundle.model,
      rig: bundle.rig,
      clip: flags.clip,
      noClips: Boolean(flags["no-clips"]),
      yaw: MODEL_YAW,
    } : null
    const geo = await queryGeometry()
    const corner = flags.corner === true ? "bottom-right" : String(flags.corner || "bottom-right")
    // Never ask for more pixels than the corner can hold (no scrolling, no
    // clipped pet on small windows).
    const fit = fitToCorner(SIZE, SIZE, {
      cols: geo.cols, rows: geo.rows, cellW: geo.cellW, cellH: geo.cellH, margin: 1,
    })
    const size = Math.max(16, Math.min(SIZE, fit.width, fit.height))
    const at = cornerCursor({
      cols: geo.cols, rows: geo.rows, cellW: geo.cellW, cellH: geo.cellH,
      imgW: size, imgH: size, margin: 1, corner,
    })
    // Dedicated pet windows want a blank canvas; --clear is opt-in because
    // clearing someone's working pane would be rude.
    if (flags.clear) await write("\x1b[2J")
    const roam = Boolean(flags.roam)
    const patrol = Boolean(flags.patrol)
    if (flags.label && !roam && !patrol) activeLabel = makeLabeler({ at, geo, size, corner })
    // Roaming moves the image placement every frame inside the terminal, so the
    // label would be stranded in a corner; the trick name is still in status.
    let roamPos = null
    if (roam) {
      const span = cellSpan(size, size, geo.cellW, geo.cellH)
      roamPos = {
        ...createRoam({ cols: geo.cols, rows: geo.rows, spanCols: span.cols, spanRows: span.rows }),
        last: performance.now(),
      }
    } else if (patrol) {
      // Back-and-forth on the input-box rail: image bottom sits RAIL rows
      // above the window bottom, horizontal bounce only.
      const span = cellSpan(size, size, geo.cellW, geo.cellH)
      roamPos = {
        ...createRoam({ cols: geo.cols, rows: geo.rows, spanCols: span.cols, spanRows: span.rows, vx: 12, vy: 0 }),
        last: performance.now(),
      }
      roamPos.y = Math.max(1, geo.rows - RAIL - span.rows + 1)
    }
    const railY = roamPos && patrol ? roamPos.y : null
    // Shared-tty safe: re-pin the anchor every frame, wrapped in cursor
    // save/restore so a fullscreen TUI keeps its input cursor. In a dedicated
    // pet window this is a harmless no-op (same cells, C=1); in a shared pane
    // with OpenCode it keeps the pet above the chat without stealing typing.
    // --hold starts invisible (cursor untouched) until the first session event.
    const hold = Boolean(flags.hold)
    let hidden = !hold
    await runDemo(skateFrame(size, renderOpts, { hold }), async (f) => {
      if (!f) return
      if (!hidden) { hidden = true; await hideCursor() }
      if (activeLabel) await activeLabel.show(f.state)
      await write("\x1b7")
      if (roamPos) {
        const now = performance.now()
        roamPos = stepRoam(roamPos, (now - roamPos.last) / 1000)
        roamPos.last = now
        if (railY !== null) roamPos.y = railY
        await write(`\x1b[${Math.round(roamPos.y)};${Math.round(roamPos.x)}H`)
      } else {
        await write(`\x1b[${at.row};${at.col}H`)
      }
      // PNG transport: ~20 KB per 384px frame instead of ~590 KB of raw RGBA.
      await sendFrame(encodePNG(size, size, f.rgba), { id: SKATE_ID, home: false })
      await write("\x1b8")
    }, SKATE_FPS, (roam || patrol) ? null : at, !hold)
  } else {
    console.log(`pet ${cmd} — coming later`)
    process.exit(0)
  }
}

main().catch(async (e) => {
  console.error(e)
  await cleanup()
  process.exit(1)
})
