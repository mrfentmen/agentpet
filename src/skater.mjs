/**
 * Skater — software-rendered 3D character (shaded boxes + limbs), side view.
 * Renders RGBA (transparent bg) → PNG → kitty. The same state machine that
 * drives this demo gets driven by agent events in Phase 1.
 *
 * States: cruise | push | ollie | kickflip | shuvit | bail | getup
 */

const K2 = 4
const LIGHT = (() => {
  const v = [0.35, -0.55, -0.75]
  const l = Math.hypot(v[0], v[1], v[2])
  return v.map((x) => x / l)
})()

const COLORS = {
  hoodie: [24, 140, 160],
  pants: [38, 44, 70],
  skin: [235, 172, 122],
  cap: [255, 118, 38],
  shoe: [246, 246, 240],
  deck: [196, 132, 72],
  wheel: [252, 252, 246],
  rail: [168, 170, 185],
  railPost: [96, 98, 112],
}

/**
 * Every state the renderer understands, with display metadata used by the CLI,
 * the event bridge, the trick label and tests. `kind` also drives scene extras
 * (the rail for grinds, for example). Keep labels short and ASCII: they are
 * printed into a cell grid next to the pet.
 */
export const TRICKS = {
  cruise:     { label: "cruise",     dur: 1.2,  kind: "ride" },
  push:       { label: "push",       dur: 1.6,  kind: "ride" },
  manual:     { label: "manual",     dur: 1.5,  kind: "manual" },
  powerslide: { label: "powerslide", dur: 1.3,  kind: "ride" },
  ollie:      { label: "ollie",      dur: 1.1,  kind: "air" },
  kickflip:   { label: "kickflip",   dur: 1.25, kind: "flip" },
  heelflip:   { label: "heelflip",   dur: 1.25, kind: "flip" },
  treflip:    { label: "360 flip",   dur: 1.45, kind: "flip" },
  impossible: { label: "impossible", dur: 1.35, kind: "flip" },
  shuvit:     { label: "shuvit",     dur: 1.15, kind: "flip" },
  shuv360:    { label: "360 shuv",   dur: 1.35, kind: "flip" },
  hardflip:   { label: "hardflip",   dur: 1.4,  kind: "flip" },
  laserflip:  { label: "laser flip", dur: 1.5,  kind: "flip" },
  boneless:   { label: "boneless",   dur: 1.3,  kind: "air" },
  nocomply:   { label: "no comply",  dur: 1.3,  kind: "air" },
  grind:      { label: "50-50",      dur: 1.5,  kind: "grind" },
  boardslide: { label: "boardslide", dur: 1.5,  kind: "grind" },
  nosegrind:  { label: "nosegrind",  dur: 1.5,  kind: "grind" },
  tailslide:  { label: "tailslide",  dur: 1.5,  kind: "grind" },
  land:       { label: "land",       dur: 0.55, kind: "land" },
  bail:       { label: "bail",       dur: 2.4,  kind: "bail" },
  getup:      { label: "getup",      dur: 1.3,  kind: "recover" },
}

export const TRICK_NAMES = Object.keys(TRICKS)
export const DUR = Object.fromEntries(TRICK_NAMES.map((s) => [s, TRICKS[s].dur]))

/** Human-facing trick label ("kickflip" -> "kickflip", "treflip" -> "360 flip"). */
export const trickLabel = (state) => (TRICKS[state] ? TRICKS[state].label : String(state))

/**
 * Reel played when no agent event is active. It plays every trick once, in an
 * order that reads like a line: roll, manny, slide, flip, spin, grind, slam,
 * get up. stateAt() is the ambient counterpart of the agent-driven director.
 */
export const SHOW = [
  "cruise", "push", "manual", "powerslide",
  // each aerial settles into a short landing before the next pop
  "ollie", "land", "kickflip", "land", "heelflip", "land",
  "shuvit", "land", "shuv360", "land", "treflip", "land",
  "hardflip", "land", "laserflip", "land",
  "impossible", "land", "boneless", "land", "nocomply", "land",
  "grind", "land", "boardslide", "land", "nosegrind", "land", "tailslide", "land",
  "bail", "getup",
]
const SHOW_TOTAL = SHOW.reduce((a, s) => a + DUR[s], 0)

export function stateAt(t) {
  let tt = ((t % SHOW_TOTAL) + SHOW_TOTAL) % SHOW_TOTAL
  for (const s of SHOW) {
    if (tt < DUR[s]) return { state: s, lt: tt }
    tt -= DUR[s]
  }
  return { state: "cruise", lt: 0 }
}

/** Public pose snapshot used by the mesh renderer (same motion as the boxes). */
export function bodyPose(state, t) {
  return pose(state, t)
}

/**
 * Pose at a state boundary.
 *
 * Tricks used to cut to each other instantly: the board teleported up/down
 * between manual and cruise, the grind rail dropped 0.28 units into `land`,
 * arms swung entire quadrants between states. Every consumer (ambient reel or
 * director) knows the previous state, so blending lives here: for the first
 * `blendSec` of the new trick, mix the outgoing trick's final pose into the
 * incoming one. Rotation channels lerp along their existing sweep direction.
 *
 * Returns `{ pose, rail }`: `rail` fades the grind scene geometry in when
 * entering a rail trick and out when leaving one, so the rail does not pop.
 */
const MIX_KEYS = [
  "charY", "charX", "charRot", "crouch", "armNear", "armFar", "legSplit", "kickFoot",
  "boardY", "boardX", "boardRotX", "boardRotY", "boardRotZ", "boardFollow", "airborne",
]
// Angles blend along the shortest arc: a kickflip that finished its full spin
// must not un-spin through the landing just because the register wrapped 2pi.
const ANGLE_KEYS = new Set(["charRot", "armNear", "armFar", "boardRotX", "boardRotY", "boardRotZ"])
const wrapPi = (a) => {
  a = ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI
  return a
}
export function blendedPose(prevState, state, lt, blendSec = 0.14) {
  const cur = pose(state, lt)
  if (!prevState || prevState === state || !(lt < blendSec)) return { pose: cur, rail: 1 }
  const prev = pose(prevState, DUR[prevState])
  const k = ease(lt / blendSec)
  const mixed = { ...cur }
  for (const key of MIX_KEYS) {
    if (Number.isFinite(cur[key]) && Number.isFinite(prev[key])) {
      mixed[key] = ANGLE_KEYS.has(key)
        ? cur[key] + wrapPi(prev[key] - cur[key]) * (1 - k)
        : lerp(prev[key], cur[key], k)
    }
  }
  const prevGrind = TRICKS[prevState] && TRICKS[prevState].kind === "grind"
  const curGrind = TRICKS[state] && TRICKS[state].kind === "grind"
  let rail = 1
  if (prevGrind && !curGrind) rail = 1 - k
  else if (curGrind && !prevGrind) rail = k
  return { pose: mixed, rail }
}

const clamp01 = (u) => Math.max(0, Math.min(1, u))
const ease = (u) => { u = clamp01(u); return u * u * (3 - 2 * u) }
const lerp = (a, b, u) => a + (b - a) * u

/** 0..1 progress of a spin that starts at `from` and lasts `span` of the trick. */
const spin = (u, from = 0.24, span = 0.46) => ease((u - from) / span)

/**
 * Aerial arc: a small crouch dip, a sine hop to `peak`, then back to the deck.
 * Continuous at both ends so 12fps playback never pops.
 */
function jumpArc(u, { peak = 0.45, popAt = 0.28, landAt = 0.86, dip = 0.08 } = {}) {
  if (u < popAt) return -dip * ease(u / popAt)
  if (u >= landAt) return 0
  const k = (u - popAt) / (landAt - popAt)
  return peak * Math.sin(Math.PI * k) - dip * (1 - k)
}

/** Crouch before the pop, extend in the air, absorb the landing. */
const popCrouch = (u, landAt = 0.86) =>
  u < 0.2 ? ease(u / 0.2)
    : u < 0.36 ? 1 - ease((u - 0.2) / 0.16)
    : u > landAt ? ease((u - landAt) / (1 - landAt))
    : 0

/** Arm angles: 0 = straight up, pi = hanging down (dir = [sin(th), cos(th)]). */
const ARMS_REST = Math.PI * 0.98

/**
 * 0 = rolling on the deck, 1 = fully airborne. Aerial arm poses used to be
 * gated on a boolean (`charY > 0.1`), which snapped both arms between two
 * hard angles in a single frame at takeoff and again mid-descent before the
 * wheels touched. A continuous ramp over the first ~0.1 units of height
 * keeps the same peak poses without the pop.
 */
const airWeight = (P) => clamp01((P.charY - 0.04) / 0.2)

/**
 * Aerial arms: the near arm swings up-forward, the far arm trails back.
 * Sweeping from the hang angle keeps each arm in its own quadrant, so the
 * silhouette reads as one arm forward and one back instead of the old
 * identical parallel arms (which collapsed into a single arm in side view).
 */
function airArms(P, t, near, far, wob = 0.13, phase = 0) {
  const a = (P.airborne = airWeight(P))
  P.armNear = lerp(ARMS_REST, near, a) + wob * a * Math.sin(t * 7 + phase)
  P.armFar = lerp(-ARMS_REST, far, a) - wob * 0.8 * a * Math.sin(t * 8 + phase)
}

function rotM(rx, ry, rz) {
  const ca = Math.cos(rx), sa = Math.sin(rx)
  const cb = Math.cos(ry), sb = Math.sin(ry)
  const cc = Math.cos(rz), sc = Math.sin(rz)
  return [
    cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa,
    sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa,
    -sb, cb * sa, cb * ca,
  ]
}

function matMul(A, B) {
  const o = new Array(9)
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      o[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]
  return o
}

const apply = (m, p) => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2], m[3] * p[0] + m[4] * p[1] + m[5] * p[2], m[6] * p[0] + m[7] * p[1] + m[8] * p[2]]

/** box whose length axis points from a to b (rot only in the z-rot plane) */
function limb(a, b, thick, color) {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const len = Math.hypot(dx, dy) || 0.001
  const ang = Math.atan2(dx, -dy)
  return {
    color,
    center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    ext: [thick, len / 2, thick],
    M: rotM(0, 0, ang),
  }
}

function pose(state, t) {
  const P = {
    charY: 0, charX: 0, charRot: 0, crouch: 0,
    armNear: 0, armFar: 0, legSplit: 0, kickFoot: 0,
    boardFollow: 1, boardX: 0, boardY: 0,
    boardRotX: 0, boardRotZ: 0, boardRotY: 0,
    flash: 0, airborne: 0,
  }
  switch (state) {
    case "cruise": {
      const s = Math.sin(t * 5)
      P.charY = 0.02 * s - 0.02
      P.charRot = 0.05 * Math.sin(t * 5 + 2)
      // Relaxed swing: both arms hang near the body, one slightly forward,
      // the other slightly back. (The old value ~0 put both arms straight
      // over the shoulders like antennae.)
      P.armNear = ARMS_REST - 0.24 * s
      P.armFar = ARMS_REST + 0.24 * s
      break
    }
    case "push": {
      const u = t / DUR.push
      const kick = Math.sin(Math.PI * u)
      P.kickFoot = ease(kick)
      P.charRot = 0.1 * kick
      P.charY = 0.02 * Math.sin(u * 12) - 0.02
      P.boardRotZ = -0.06 * kick
      P.armNear = lerp(ARMS_REST, 0.9, kick)
      P.armFar = lerp(-ARMS_REST, -0.6, kick)
      P.legSplit = 0.12 * kick
      break
    }
    case "ollie": {
      const u = t / DUR.ollie
      P.crouch = u < 0.22 ? ease(u / 0.22) : u < 0.4 ? 1 - ease((u - 0.22) / 0.18) : u > 0.82 ? ease((u - 0.82) / 0.18) : 0
      P.charY = u < 0.3 ? -0.1 * P.crouch
        : u < 0.45 ? 0.55 * ease((u - 0.3) / 0.15)
        : u < 0.82 ? 0.55 - 0.08 * Math.sin(Math.PI * ((u - 0.45) / 0.37))
        : 0.55 * (1 - ease((u - 0.82) / 0.18))
      P.boardRotZ = u < 0.22 ? -0.22 * ease(u / 0.22)
        : u < 0.36 ? lerp(-0.22, 0.5, ease((u - 0.22) / 0.14))
        : u < 0.5 ? lerp(0.5, -0.12, ease((u - 0.36) / 0.14))
        : u < 0.62 ? lerp(-0.12, 0, ease((u - 0.5) / 0.12))
        : 0
      airArms(P, t, 0.85, -0.9, 0.2)
      break
    }
    case "kickflip": {
      const u = t / DUR.kickflip
      P.crouch = u < 0.2 ? ease(u / 0.2) : u < 0.38 ? 1 - ease((u - 0.2) / 0.18) : u > 0.86 ? ease((u - 0.86) / 0.14) : 0
      P.charY = u < 0.28 ? -0.1 * P.crouch
        : u < 0.42 ? 0.45 * ease((u - 0.28) / 0.14)
        : u < 0.86 ? 0.45
        : 0.45 * (1 - ease((u - 0.86) / 0.14))
      P.boardRotX = -Math.PI * 2 * ease((u - 0.24) / 0.44)
      P.boardRotZ = u < 0.3 ? lerp(0, 0.4, ease((u - 0.22) / 0.09)) : u < 0.5 ? lerp(0.4, 0, ease((u - 0.3) / 0.2)) : 0
      airArms(P, t, 0.75, -0.85, 0.15)
      break
    }
    case "shuvit": {
      const u = t / DUR.shuvit
      P.crouch = u < 0.2 ? ease(u / 0.2) : u < 0.38 ? 1 - ease((u - 0.2) / 0.18) : u > 0.84 ? ease((u - 0.84) / 0.16) : 0
      P.charY = u < 0.28 ? -0.1 * P.crouch
        : u < 0.42 ? 0.4 * ease((u - 0.28) / 0.14)
        : u < 0.84 ? 0.4
        : 0.4 * (1 - ease((u - 0.84) / 0.16))
      P.boardRotY = Math.PI * ease((u - 0.24) / 0.42)
      P.boardRotZ = u < 0.3 ? lerp(0, 0.35, ease((u - 0.22) / 0.09)) : u < 0.5 ? lerp(0.35, 0, ease((u - 0.3) / 0.2)) : 0
      airArms(P, t, 0.9, -0.75, 0)
      break
    }
    case "hardflip": {
      const u = t / DUR.hardflip
      P.charY = jumpArc(u, { peak: 0.46, landAt: 0.88 })
      P.crouch = popCrouch(u, 0.88)
      P.boardRotX = -Math.PI * 2 * spin(u) // kickflip rotation
      P.boardRotY = Math.PI * spin(u) // plus a frontside shuvit
      P.boardRotZ = u < 0.3 ? lerp(0, 0.42, ease((u - 0.22) / 0.08)) : u < 0.54 ? lerp(0.42, 0, ease((u - 0.3) / 0.24)) : 0
      airArms(P, t, 0.8, -0.8, 0.12)
      break
    }
    case "laserflip": {
      const u = t / DUR.laserflip
      P.charY = jumpArc(u, { peak: 0.5, landAt: 0.88 })
      P.crouch = popCrouch(u, 0.88)
      P.boardRotX = Math.PI * 2 * spin(u) // heelflip rotation
      P.boardRotY = Math.PI * 2 * spin(u) // plus a 360 shuvit
      P.boardRotZ = u < 0.32 ? lerp(0, -0.4, ease((u - 0.22) / 0.1)) : u < 0.56 ? lerp(-0.4, 0, ease((u - 0.32) / 0.24)) : 0
      airArms(P, t, 0.9, -0.9, 0.15)
      break
    }
    case "nosegrind": {
      const s = Math.sin(t * 9)
      P.charY = 0.24 + 0.008 * s
      P.crouch = 0.42
      P.charRot = -0.1
      P.boardRotZ = -0.3 // nose tipped down onto the rail
      P.armNear = 1.35
      P.armFar = -0.45 + 0.06 * s
      P.legSplit = 0.08
      break
    }
    case "tailslide": {
      const s = Math.sin(t * 7)
      P.charY = 0.26
      P.boardRotY = -Math.PI / 2 // tail leading across the rail
      P.boardRotZ = 0.05 * s
      P.crouch = 0.5
      P.charRot = 0.1
      P.armNear = 1.5 + 0.06 * s
      P.armFar = -1.45 - 0.06 * s
      break
    }
    case "manual": {
      const s = Math.sin(t * 6)
      P.boardRotZ = 0.5
      P.boardY = 0.24
      P.charY = 0.05 + 0.01 * s
      P.charRot = -0.14
      P.crouch = 0.12
      P.armNear = 1.15 + 0.06 * s
      P.armFar = -1.05 - 0.06 * s
      break
    }
    case "powerslide": {
      const u = t / DUR.powerslide
      P.boardRotY = ease(Math.min(1, u * 3))
      P.boardRotZ = -0.14
      P.charY = -0.02
      P.charRot = 0.16
      P.crouch = 0.5
      P.armNear = 1.3
      P.armFar = -1.2
      P.legSplit = 0.1
      break
    }
    case "grind": {
      const s = Math.sin(t * 9)
      P.charY = 0.28 + 0.008 * s
      P.crouch = 0.35
      P.charRot = 0.02 * s
      P.armNear = 1.15 + 0.08 * s
      P.armFar = -1.1 - 0.08 * s
      P.legSplit = 0.06
      P.boardRotZ = 0.02 * s
      break
    }
    case "boardslide": {
      const s = Math.sin(t * 8)
      P.charY = 0.26
      P.boardRotY = Math.PI / 2
      P.boardRotZ = 0.04 * s
      P.crouch = 0.45
      P.charRot = 0.06
      P.armNear = 1.5 + 0.06 * s
      P.armFar = -1.45 - 0.06 * s
      break
    }
    case "heelflip": {
      const u = t / DUR.heelflip
      P.charY = jumpArc(u)
      P.crouch = popCrouch(u)
      P.boardRotX = Math.PI * 2 * spin(u) // heel side; kickflip spins the other way
      P.boardRotZ = u < 0.3 ? lerp(0, -0.35, ease((u - 0.22) / 0.08)) : u < 0.5 ? lerp(-0.35, 0, ease((u - 0.3) / 0.2)) : 0
      airArms(P, t, 0.8, -0.9, 0.12)
      break
    }
    case "treflip": {
      const u = t / DUR.treflip
      P.charY = jumpArc(u, { peak: 0.52, landAt: 0.88 })
      P.crouch = popCrouch(u, 0.88)
      P.boardRotX = -Math.PI * 2 * spin(u)
      P.boardRotY = Math.PI * 2 * spin(u)
      P.boardRotZ = u < 0.32 ? lerp(0, 0.4, ease((u - 0.22) / 0.1)) : u < 0.55 ? lerp(0.4, 0, ease((u - 0.32) / 0.23)) : 0
      airArms(P, t, 0.85, -0.9, 0.15)
      break
    }
    case "impossible": {
      const u = t / DUR.impossible
      P.charY = jumpArc(u, { peak: 0.44, landAt: 0.87 })
      P.crouch = popCrouch(u, 0.87)
      P.boardRotZ = Math.PI * 2 * spin(u) // wraps end-over-end around the back foot
      P.boardY = 0.16 * Math.sin(Math.PI * Math.min(1, Math.max(0, (u - 0.24) / 0.5)))
      airArms(P, t, 0.7, -0.8, 0)
      break
    }
    case "shuv360": {
      const u = t / DUR.shuv360
      P.charY = jumpArc(u, { peak: 0.42, landAt: 0.88 })
      P.crouch = popCrouch(u, 0.88)
      P.boardRotY = Math.PI * 2 * spin(u)
      P.boardRotZ = u < 0.3 ? lerp(0, 0.25, ease((u - 0.22) / 0.08)) : u < 0.5 ? lerp(0.25, 0, ease((u - 0.3) / 0.2)) : 0
      airArms(P, t, 0.8, -0.8, 0)
      break
    }
    case "boneless": {
      const u = t / DUR.boneless
      const grab = Math.sin(Math.PI * Math.min(1, u / 0.75))
      P.charY = jumpArc(u, { peak: 0.3, popAt: 0.24, landAt: 0.82 })
      P.crouch = 0.75 * grab
      P.boardRotZ = 0.24 * grab
      P.boardY = 0.1 * grab
      P.armNear = 2.5 * grab
      P.armFar = -0.5 * grab
      P.airborne = airWeight(P)
      break
    }
    case "nocomply": {
      const u = t / DUR.nocomply
      P.charY = jumpArc(u, { peak: 0.28, popAt: 0.24, landAt: 0.84 })
      P.charX = 0.12 * Math.sin(Math.PI * Math.min(1, u / 0.8))
      P.kickFoot = u < 0.8 ? ease(u / 0.3) : 1 - ease((u - 0.8) / 0.2)
      P.boardRotY = Math.PI * 0.85 * spin(u, 0.25, 0.45)
      P.crouch = 0.35
      P.armNear = 1.2
      P.armFar = -1.0
      P.airborne = airWeight(P)
      break
    }
    case "land": {
      const u = t / DUR.land
      P.crouch = 1 - ease(Math.min(1, u * 1.5))
      P.charY = -0.06 * (1 - ease(u))
      // Absorb the impact with arms out, then fold them back down — each arm
      // sweeps through its own side so nothing passes through the "up" pose.
      P.armNear = lerp(0.9, ARMS_REST, ease(u))
      P.armFar = lerp(-0.9, -ARMS_REST, ease(u))
      break
    }
    case "bail": {
      const e = clamp01((t - 0.15) / 1.25)
      P.flash = t < 0.35 ? (0.35 - t) / 0.35 : 0
      if (e <= 0) {
        P.crouch = ease(t / 0.15)
        P.charRot = 0.25 * ease(t / 0.15)
        P.armNear = 0.6; P.armFar = -0.6
        break
      }
      P.charX = 0.3 * e
      P.charY = e < 1 ? 0.5 * Math.sin(Math.PI * Math.min(1, e * 1.02)) - 0.05 : -0.05
      P.charRot = -Math.min(1.57, 1.75 * e)
      P.armNear = 1.0 + 0.9 * Math.sin(t * 12)
      P.armFar = -0.8 - 0.8 * Math.sin(t * 10 + 2)
      P.legSplit = 0.35 * Math.sin(t * 9)
      P.boardFollow = 0
      P.boardX = 0.7 + 0.9 * e
      P.boardY = 0.55 * Math.sin(Math.PI * Math.min(1, e * 0.92))
      P.boardRotY = 5.5 * e
      P.boardRotX = -1.2 * e
      P.airborne = 1
      break
    }
    case "getup": {
      const u = t / DUR.getup
      const r = ease(Math.min(1, u / 0.7))
      P.charRot = -1.57 * (1 - r)
      P.charX = 0.3 * (1 - ease(Math.min(1, u / 0.8)))
      P.charY = -0.05 * (1 - r)
      P.crouch = 0.4 * (1 - r)
      P.armNear = 0.8 * (1 - r)
      P.armFar = -0.8 * (1 - r)
      P.boardX = 1.6 * (1 - ease(Math.min(1, u / 0.85)))
      P.boardY = 0.18 * (1 - ease(Math.min(1, u / 0.85)))
      break
    }
    default:
      P.charY = -0.02
  }
  return P
}

function buildBody(P, parts) {
  const rot = P.charRot
  const ca = Math.cos(rot), sa = Math.sin(rot)
  const piv = [P.charX, 0.15 + P.charY]
  const R = rotM(0, 0, rot)
  const bodyT = (p) => {
    const x0 = p[0] + P.charX, y0 = p[1] + P.charY
    const rx = x0 - piv[0], ry = y0 - piv[1]
    return [piv[0] + rx * ca - ry * sa, piv[1] + rx * sa + ry * ca, p[2]]
  }
  const mm = (m) => matMul(R, m)

  const drop = 0.13 * P.crouch
  const torsoY = 0.22 - drop
  const headY = 0.74 - drop
  const capY = 0.9 - drop
  const shY = 0.46 - drop
  const hipY = -0.16 - drop

  // torso / head / cap / brim
  parts.push({ ...part(COLORS.hoodie, bodyT([0, torsoY, 0]), [0.15, 0.32, 0.14]), M: mm(rotM(0, 0, 0)) })
  parts.push({ ...part(COLORS.skin, bodyT([0, headY, 0]), [0.15, 0.18, 0.14]), M: mm(rotM(0, 0, 0)) })
  parts.push({ ...part(COLORS.cap, bodyT([0, capY, 0]), [0.165, 0.07, 0.15]), M: mm(rotM(0, 0, 0)) })
  parts.push({ ...part(COLORS.cap, bodyT([0.14, capY - 0.05, 0]), [0.1, 0.028, 0.14]), M: mm(rotM(0, 0, -0.12)) })

  // legs (feet pinned; push swings the far/back foot)
  const stanceF = [0.2, -0.8, -0.04 - P.legSplit]
  const stanceB = [-0.3, -0.8, 0.05 + P.legSplit]
  const kick = P.kickFoot
  const footB = [lerp(stanceB[0], -0.62, kick), lerp(stanceB[1], -0.92, kick), lerp(stanceB[2], 0.14, kick)]
  const hipL = [0, hipY, -0.1]
  const hipR = [0, hipY, 0.1]
  parts.push({ ...limb(hipL, stanceF, 0.085, COLORS.pants), center: bodyT([(hipL[0] + stanceF[0]) / 2, (hipL[1] + stanceF[1]) / 2, (hipL[2] + stanceF[2]) / 2]), M: mm(limb(hipL, stanceF, 1, COLORS.pants).M) })
  parts.push({ ...limb(hipR, footB, 0.085, COLORS.pants), center: bodyT([(hipR[0] + footB[0]) / 2, (hipR[1] + footB[1]) / 2, (hipR[2] + footB[2]) / 2]), M: mm(limb(hipR, footB, 1, COLORS.pants).M) })
  // shoes
  parts.push({ ...part(COLORS.shoe, bodyT([stanceF[0] + 0.04, stanceF[1] + 0.04, stanceF[2]]), [0.13, 0.05, 0.09]), M: mm(rotM(0, 0, 0)) })
  parts.push({ ...part(COLORS.shoe, bodyT([footB[0] + 0.04, footB[1] + 0.04, footB[2]]), [0.13, 0.05, 0.09]), M: mm(rotM(0, 0, 0)) })

  // arms (angle param: dir = [sinθ, cosθ])
  const mkArm = (shoulder, angle) => {
    const dir = [Math.sin(angle), Math.cos(angle)]
    const end = [shoulder[0] + dir[0] * 0.45, shoulder[1] + dir[1] * 0.45, shoulder[2]]
    const arm = limb(shoulder, end, 0.07, COLORS.hoodie)
    return [
      { ...arm, center: bodyT(arm.center), M: mm(arm.M) },
      { ...part(COLORS.skin, bodyT(end), [0.05, 0.05, 0.05]), M: mm(rotM(0, 0, 0)) },
    ]
  }
  parts.push(...mkArm([0.02, shY, -0.16], P.armNear))
  parts.push(...mkArm([-0.02, shY, 0.16], P.armFar))
}

function part(color, center, ext, m) {
  return { color, center, ext, M: m || rotM(0, 0, 0) }
}

function buildBoard(P, parts) {
  const baseY = -0.85 + (P.boardFollow ? P.charY : 0) + P.boardY
  const R = matMul(matMul(rotM(P.boardRotX, 0, 0), rotM(0, P.boardRotY, 0)), rotM(0, 0, P.boardRotZ))
  const mm = (m) => matMul(R, m)
  const bt = (p) => {
    const r = apply(R, p)
    return [r[0] + P.boardX, r[1] + baseY, r[2]]
  }
  parts.push({ ...part(COLORS.deck, bt([0, 0, 0]), [0.55, 0.028, 0.13]), M: mm(rotM(0, 0, 0)) })
  parts.push({ ...part(COLORS.deck, bt([0.5, 0.045, 0]), [0.1, 0.03, 0.11]), M: mm(rotM(0, 0, 0.5)) })
  parts.push({ ...part(COLORS.deck, bt([-0.5, 0.045, 0]), [0.1, 0.03, 0.11]), M: mm(rotM(0, 0, -0.5)) })
  for (const sx of [-1, 1]) for (const sz of [-1, 1])
    parts.push({ ...part(COLORS.wheel, bt([0.34 * sx, -0.055, 0.095 * sz]), [0.045, 0.045, 0.045]), M: mm(rotM(0, 0, 0)) })
}

/** Grind rail: a thin bar just under the deck plus two posts. `s` fades it in
 * from the centre so it grows out of the deck instead of popping up. */
function buildRail(parts, s = 1) {
  const railY = -0.62
  parts.push({ ...part(COLORS.rail, [0, railY, 0], [1.45 * s, 0.02, 0.02]) })
  for (const sx of [-1, 1]) {
    parts.push({ ...part(COLORS.railPost, [sx * 1.3 * s, railY - 0.16, 0], [0.025, 0.16, 0.025]) })
  }
}

const FACES = [
  { ids: [1, 3, 7, 5], axis: "z", s: 1 },
  { ids: [0, 2, 6, 4], axis: "z", s: -1 },
  { ids: [2, 3, 7, 6], axis: "y", s: 1 },
  { ids: [0, 1, 5, 4], axis: "y", s: -1 },
  { ids: [4, 5, 7, 6], axis: "x", s: 1 },
  { ids: [0, 1, 3, 2], axis: "x", s: -1 },
]

export function renderSkater(w, h, state, lt, poseOverride = null, railScale = 1) {
  const P = poseOverride || pose(state, lt)
  const rgba = Buffer.alloc(w * h * 4)
  const zbuf = new Float32Array(w * h)
  const K1 = Math.min(w, h) * 1.25
  const cx = w / 2, cy = h / 2

  const parts = []
  buildBody(P, parts)
  buildBoard(P, parts)
  if (TRICKS[state] && TRICKS[state].kind === "grind" && railScale > 0.001) buildRail(parts, railScale)

  // ground shadow
  const airLift = Math.max(0, P.charY)
  const shR = ((K1 * 0.4) / K2) / (1 + airLift * 1.4)
  const shX = cx + (K1 / K2) * P.charX
  const shY = cy + (K1 / K2) * 0.95
  const shI = Math.ceil(shR)
  for (let dy = -shI; dy <= shI; dy++) {
    for (let dx = -shI; dx <= shI; dx++) {
      const d = (dx * dx + dy * dy) / (shR * shR)
      if (d > 1) continue
      const px = Math.round(shX + dx), py = Math.round(shY + dy)
      if (px < 0 || px >= w || py < 0 || py >= h) continue
      const o = (py * w + px) * 4
      if (rgba[o + 3] !== 0) continue
      rgba[o] = 48; rgba[o + 1] = 40; rgba[o + 2] = 56
      rgba[o + 3] = Math.round(110 * (1 - d))
    }
  }

  for (const p of parts) {
    const m = p.M
    const ax = [m[0], m[3], m[6]], ay = [m[1], m[4], m[7]], az = [m[2], m[5], m[8]]
    const hx = p.ext[0], hy = p.ext[1], hz = p.ext[2]
    const corners = []
    for (let i = 0; i < 8; i++) {
      const sx = (i & 4) ? hx : -hx, sy = (i & 2) ? hy : -hy, sz = (i & 1) ? hz : -hz
      const wx = p.center[0] + ax[0] * sx + ay[0] * sy + az[0] * sz
      const wy = p.center[1] + ax[1] * sx + ay[1] * sy + az[1] * sz
      const wz = p.center[2] + ax[2] * sx + ay[2] * sy + az[2] * sz
      const ooz = 1 / (wz + K2)
      corners.push([cx + K1 * ooz * wx, cy - K1 * ooz * wy, ooz])
    }
    for (const f of FACES) {
      const n = f.axis === "x" ? ax : f.axis === "y" ? ay : az
      let L = (n[0] * f.s) * LIGHT[0] + (n[1] * f.s) * LIGHT[1] + (n[2] * f.s) * LIGHT[2]
      L = L < 0 ? -L * 0.35 + 0.05 : Math.max(0.05, L)
      const shade = 0.35 + 0.75 * Math.min(1, L)
      let [r, g, b] = p.color
      if (P.flash > 0) { r = lerp(r, 255, P.flash * 0.7); g = lerp(g, 70, P.flash * 0.7); b = lerp(b, 60, P.flash * 0.7) }
      const rr = Math.min(255, Math.round(r * shade)), gg = Math.min(255, Math.round(g * shade)), bb = Math.min(255, Math.round(b * shade))
      const [i0, i1, i2, i3] = f.ids
      rasterTri(w, h, rgba, zbuf, corners[i0], corners[i1], corners[i2], rr, gg, bb)
      rasterTri(w, h, rgba, zbuf, corners[i0], corners[i2], corners[i3], rr, gg, bb)
    }
  }
  return rgba
}

function rasterTri(w, h, rgba, zbuf, A, B, C, r, g, b) {
  const ax = A[0], ay = A[1], bx = B[0], by = B[1], cxx = C[0], cyy = C[1]
  const den = (by - cyy) * (ax - cxx) + (cxx - bx) * (ay - cyy)
  if (Math.abs(den) < 0.0001) return
  const minx = Math.max(0, Math.floor(Math.min(ax, bx, cxx)))
  const maxx = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cxx)))
  const miny = Math.max(0, Math.floor(Math.min(ay, by, cyy)))
  const maxy = Math.min(h - 1, Math.ceil(Math.max(ay, by, cyy)))
  for (let py = miny; py <= maxy; py++) {
    for (let px = minx; px <= maxx; px++) {
      const fx = px + 0.5, fy = py + 0.5
      const w1 = ((by - cyy) * (fx - cxx) + (cxx - bx) * (fy - cyy)) / den
      const w2 = ((cyy - ay) * (fx - cxx) + (ax - cxx) * (fy - cyy)) / den
      if (w1 < -0.001 || w2 < -0.001 || w1 + w2 > 1.001) continue
      const ooz = w1 * A[2] + w2 * B[2] + (1 - w1 - w2) * C[2]
      const idx = py * w + px
      if (ooz <= zbuf[idx]) continue
      zbuf[idx] = ooz
      const o = idx * 4
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = 255
    }
  }
}
