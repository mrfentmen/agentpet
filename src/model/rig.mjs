/**
 * Semantic rig mapping.
 *
 * Every skater export names its bones differently (`mixamorig:LeftArm`,
 * `L_UpperArm`, `Bip01 L UpperArm`, `upper_arm.L`). Procedural tricks only need
 * a handful of semantic joints, so this module scores node names against alias
 * lists and lets a JSON file override any match. Guessing is explicit,
 * inspectable and cheap; silent auto-rigging would be none of those.
 */

import { readFile } from "node:fs/promises"

const ALIASES = {
  hips: ["hips", "hip", "pelvis", "root", "rootm", "bip01pelvis", "bip001pelvis", "skateroot"],
  spine: ["spine", "spine1", "spine01", "abdomen", "torso", "lowerback"],
  chest: ["chest", "spine2", "spine02", "upperchest", "ribcage"],
  neck: ["neck"],
  head: ["head", "skull"],
  upperArmL: ["leftarm", "larm", "leftupperarm", "upperarml", "upperarm_l", "arm_l", "shoulder_l", "clavicle_l", "leftshoulder"],
  upperArmR: ["rightarm", "rarm", "rightupperarm", "upperarmr", "upperarm_r", "arm_r", "shoulder_r", "clavicle_r", "rightshoulder"],
  forearmL: ["leftforearm", "lforearm", "forearml", "forearm_l", "lowerarml", "lowerarm_l", "leftlowerarm"],
  forearmR: ["rightforearm", "rforearm", "forearmr", "forearm_r", "lowerarmr", "lowerarm_r", "rightlowerarm"],
  handL: ["lefthand", "lhand", "handl", "hand_l", "leftwrist", "wrist_l"],
  handR: ["righthand", "rhand", "handr", "hand_r", "rightwrist", "wrist_r"],
  thighL: ["leftupleg", "lupleg", "thighl", "thigh_l", "leftthigh", "upperlegl", "upperleg_l", "leftupperleg"],
  thighR: ["rightupleg", "rupleg", "thighr", "thigh_r", "rightthigh", "upperlegr", "upperleg_r", "rightupperleg"],
  shinL: ["leftleg", "lleg", "shinl", "shin_l", "leftshin", "calf_l", "leftcalf", "lowerlegl", "lowerleg_l"],
  shinR: ["rightleg", "rleg", "shinr", "shin_r", "rightshin", "calf_r", "rightcalf", "lowerlegr", "lowerleg_r"],
  footL: ["leftfoot", "lfoot", "footl", "foot_l", "lefttoe", "toe_l"],
  footR: ["rightfoot", "rfoot", "footr", "foot_r", "righttoe", "toe_r"],
  board: ["deck", "board", "skateboard", "skate", "deckmesh", "boardmesh"],
}

export const RIG_KEYS = Object.keys(ALIASES)

const DEFAULT_AXES = Object.fromEntries(RIG_KEYS.map((key) => [key, "x"]))
DEFAULT_AXES.board = "z"
DEFAULT_AXES.hips = "z"
// Arms rest along X in a T-pose, so Z is the lift/lower axis. Legs and spine
// point along Y, where X is forward/back flexion.
for (const key of ["upperArmL", "upperArmR", "forearmL", "forearmR", "handL", "handR"]) {
  DEFAULT_AXES[key] = "z"
}

function normalize(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/mixamorig/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

function sideOf(name) {
  const n = normalize(name)
  if (/(^|_)left($|_)/.test(n) || /^left/.test(n) || /(^|_)l($|_)/.test(n)) return "L"
  if (/(^|_)right($|_)/.test(n) || /^right/.test(n) || /(^|_)r($|_)/.test(n)) return "R"
  // arm_l / leg_R style suffixes and the very common armL / legR style.
  if (/_l$/.test(n)) return "L"
  if (/_r$/.test(n)) return "R"
  if (n.length > 3 && n.endsWith("l")) return "L"
  if (n.length > 3 && n.endsWith("r")) return "R"
  return null
}

function scoreAlias(name, alias) {
  const n = normalize(name)
  const a = normalize(alias)
  if (!n || !a) return 0
  if (n === a) return 100
  if (n.split("_").includes(a)) return 80
  if (n.includes(a)) return 60 + Math.min(a.length, 20)
  return 0
}

/**
 * @param {import("./types.mjs").ModelNode[]} nodes
 * @param {{bones?: Record<string,string|number>, axes?: Record<string,string>, motionScale?: number}} [override]
 */
export function matchBones(nodes, override = {}) {
  const requested = override.bones || override
  const bones = {}
  const matched = {}
  const used = new Set()

  for (const key of RIG_KEYS) {
    const want = requested[key]
    if (typeof want === "number" && nodes[want]) {
      bones[key] = want
      matched[key] = nodes[want].name
      used.add(want)
      continue
    }
    if (typeof want === "string" && want) {
      const i = nodes.findIndex((n) => n.name === want)
      if (i >= 0) {
        bones[key] = i
        matched[key] = nodes[i].name
        used.add(i)
      }
    }
  }

  for (const key of RIG_KEYS) {
    if (bones[key] !== undefined) continue
    const wantedSide = key.endsWith("L") ? "L" : key.endsWith("R") ? "R" : null
    let best = null
    let bestScore = 0
    for (let i = 0; i < nodes.length; i++) {
      if (used.has(i)) continue
      if (wantedSide && sideOf(nodes[i].name) !== wantedSide) continue
      let score = 0
      for (const alias of ALIASES[key]) score = Math.max(score, scoreAlias(nodes[i].name, alias))
      if (score > bestScore) {
        best = i
        bestScore = score
      }
    }
    if (best !== null && bestScore > 0) {
      bones[key] = best
      matched[key] = nodes[best].name
      used.add(best)
    }
  }

  return {
    bones,
    matched,
    axes: { ...DEFAULT_AXES, ...(override.axes || {}) },
    motionScale: Number(override.motionScale) || 1,
  }
}

/**
 * Read a rig override JSON. Accepts either the flat map
 * `{ "hips": "Root_M", ... }` or `{ "bones": {...}, "axes": {...} }`.
 */
export async function loadRig(path) {
  const data = JSON.parse(await readFile(path, "utf8"))
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`rig ${path}: expected a JSON object`)
  }
  const bones = data.bones && typeof data.bones === "object" ? data.bones : data
  const out = { bones: {}, axes: {}, motionScale: data.motionScale }
  for (const key of RIG_KEYS) {
    if (typeof bones[key] === "string" || typeof bones[key] === "number") out.bones[key] = bones[key]
  }
  if (data.axes && typeof data.axes === "object") {
    for (const [key, axis] of Object.entries(data.axes)) {
      if (RIG_KEYS.includes(key) && ["x", "y", "z"].includes(String(axis).toLowerCase())) {
        out.axes[key] = String(axis).toLowerCase()
      }
    }
  }
  return out
}

/** Human-readable one-liner for `pet model info`. */
export function describeRig(rig) {
  const keys = RIG_KEYS.filter((key) => rig.bones[key] !== undefined)
  return keys.map((key) => `${key}=${rig.matched[key] || rig.bones[key]}`).join(" ")
}
