/**
 * TrickDirector — turns independent agent events into a coherent trick reel.
 *
 * Events arrive as {state, ts} or {combo:[...], ts}. The director owns what is
 * on screen: it plays one trick at a time for that trick's DUR, chains combos,
 * appends a short landing after aerial tricks, and rejects stale/duplicate
 * timestamps so re-reading the same event file every frame is harmless.
 *
 * Priority keeps agent noise from cancelling a trick mid-air: a `push` (2)
 * cannot interrupt a `treflip` (6), while `bail` (8) can. A trick that just
 * started is protected for minHoldMs regardless, so events cannot flicker.
 */

import { DUR, TRICKS } from "./skater.mjs"

export const PRIORITY = {
  cruise: 1,
  push: 2,
  manual: 2,
  powerslide: 2,
  land: 3,
  ollie: 4,
  shuvit: 4,
  boneless: 4,
  nocomply: 4,
  shuv360: 5,
  kickflip: 5,
  heelflip: 5,
  impossible: 5,
  grind: 5,
  boardslide: 5,
  nosegrind: 5,
  tailslide: 5,
  hardflip: 5,
  treflip: 6,
  laserflip: 6,
  getup: 7,
  bail: 8,
}

const aerial = (state) => {
  const kind = TRICKS[state] && TRICKS[state].kind
  return kind === "flip" || kind === "air" || kind === "grind"
}

export class TrickDirector {
  /**
   * @param {{now?: () => number, minHoldMs?: number, autoLand?: boolean}} [opts]
   */
  constructor({ now = Date.now, minHoldMs = 150, autoLand = true } = {}) {
    this.now = now
    this.minHoldMs = minHoldMs
    this.autoLand = autoLand
    this.queue = []
    this.playing = null
    this.lastTs = 0
  }

  get pending() {
    return this.queue.length
  }

  get current() {
    return this.playing ? { ...this.playing } : null
  }

  /** True when a state name is something the renderer knows. */
  static isTrick(state) {
    return typeof state === "string" && Object.prototype.hasOwnProperty.call(DUR, state)
  }

  /**
   * Queue one trick. Returns false for unknown states, stale timestamps and
   * events that would interrupt a higher-priority trick too early.
   *
   * @param {string} state
   * @param {number} [ts] epoch ms from the event file
   * @param {{force?: boolean}} [opts]
   */
  submit(state, ts = this.now(), opts = {}) {
    if (!TrickDirector.isTrick(state)) return false
    if (!Number.isFinite(ts) || ts <= this.lastTs) return false
    if (!this.#admit(state, opts)) return false
    this.lastTs = ts
    this.queue.push(state)
    if (this.autoLand && aerial(state)) this.queue.push("land")
    return true
  }

  /**
   * Queue a whole combo in order, landing after the final aerial trick.
   * Returns false when nothing in the list is valid or the event is stale.
   */
  submitCombo(states, ts = this.now(), opts = {}) {
    if (!Array.isArray(states)) return false
    const valid = states.filter((s) => TrickDirector.isTrick(s))
    if (valid.length === 0) return false
    if (!Number.isFinite(ts) || ts <= this.lastTs) return false
    if (!this.#admit(valid[0], opts)) return false

    this.lastTs = ts
    // A combo flows trick-to-trick; only the final aerial needs a landing.
    for (const state of valid) this.queue.push(state)
    if (this.autoLand && aerial(valid[valid.length - 1])) this.queue.push("land")
    return true
  }

  #admit(state, { force = false } = {}) {
    if (!this.playing) return true
    if (force) return true
    const elapsed = this.now() - this.playing.start
    if (elapsed < this.minHoldMs) return false
    return (PRIORITY[state] || 2) >= (PRIORITY[this.playing.state] || 2)
  }

  /**
   * Advance the reel. Returns {state, lt, t} while a trick is on screen, or
   * null when the director is idle (caller falls back to the ambient show).
   *
   * @param {number} [now] epoch ms
   */
  tick(now = this.now()) {
    if (!this.playing) return this.#startNext(now)

    const lt = (now - this.playing.start) / 1000
    if (lt < DUR[this.playing.state]) {
      return { state: this.playing.state, lt, t: lt }
    }

    this.playing = null
    return this.#startNext(now)
  }

  #startNext(now) {
    const state = this.queue.shift()
    if (!state) return null
    this.playing = { state, start: now }
    return { state, lt: 0, t: 0 }
  }

  /** Drop everything (used on shutdown and between tests). */
  clear() {
    this.queue = []
    this.playing = null
  }
}
