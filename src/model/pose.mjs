/**
 * Procedural skeleton pose for the mesh renderer.
 *
 * The trick state machine in skater.mjs already produces a compact body pose
 * (root motion, crouch, arm angles, leg split, board spin). This module maps
 * that pose onto semantic bones found by rig.mjs. It is deliberately a layer
 * over the existing animation instead of a second trick system: a clip and a
 * procedural frame must describe the same motion.
 *
 * Local bone axes differ between rigs. Defaults assume the common game-rig
 * layout: arms along X (so Z lifts/lowers them), legs along -Y and spine along
 * Y (so X is forward/back flexion). A rig JSON can override `axes`.
 */

import { bodyPose } from "../skater.mjs"
import {
  quatFromAxisAngle, quatFromEuler, quatMultiply, quatNormalize,
} from "./mat4.mjs"

const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }

function rot(axis, angle) {
  return quatFromAxisAngle(AXIS[axis] || AXIS.x, angle)
}

/**
 * @param {import("./types.mjs").ModelNode[]} nodes
 * @param {ReturnType<import("./rig.mjs").matchBones>} rig
 * @param {string} state
 * @param {number} lt local trick time in seconds
 * @returns {Map<number, {rotation?: number[], translation?: number[]}>}
 */
export function proceduralTransforms(nodes, rig, state, lt, poseOverride = null) {
  const P = poseOverride || bodyPose(state, lt)
  const unit = Number(rig.motionScale) || 1
  const out = new Map()

  const set = (key, delta, translation) => {
    const index = rig.bones[key]
    if (index === undefined) return
    const node = nodes[index]
    const entry = out.get(index) || {}
    if (delta) entry.rotation = quatNormalize(quatMultiply(node.rotation, delta))
    if (translation) {
      entry.translation = [
        node.translation[0] + translation[0],
        node.translation[1] + translation[1],
        node.translation[2] + translation[2],
      ]
    }
    out.set(index, entry)
  }

  // Root translation + lean.
  set("hips", rot("z", P.charRot), [P.charX * unit, P.charY * unit, 0])

  // Spine compresses and leans into the crouch; the head counter-rotates so
  // the skater keeps looking forward.
  set("spine", rot(rig.axes.spine, -0.38 * P.crouch))
  set("chest", rot(rig.axes.chest, -0.22 * P.crouch))
  set("neck", rot("x", 0.12 * P.crouch))
  set("head", rot("x", 0.18 * P.crouch))

  // Arms: the pose angle is 2D (0 = straight up, pi = hanging down) while a
  // humanoid bone rests along X, so the raw angle would fold a T-posed arm
  // through the torso. `sin(angle)` is the sideways lift (signed, zero when
  // the arm hangs), so the raise never crosses the body whatever value the
  // box-skater emissive produced. Raising is +Z on the left arm and -Z on the
  // right. Cap it at ~26 degrees: auto-rigged sleeves stretch badly past
  // ~30 degrees from the A-pose, and a big raise reads as a stiff T-pose in
  // the silhouette.
  const raise = (v) => Math.min(0.45, Math.abs(Math.sin(v)) * 0.45)
  set("upperArmL", quatMultiply(rot(rig.axes.upperArmL, raise(P.armNear)), rot("y", -0.35)))
  set("upperArmR", quatMultiply(rot(rig.axes.upperArmR, -raise(P.armFar)), rot("y", 0.35)))
  const bend = 0.25 + 0.3 * P.crouch
  set("forearmL", rot(rig.axes.forearmL, bend))
  set("forearmR", rot(rig.axes.forearmR, -bend))
  set("handL", rot(rig.axes.handL, -0.08))
  set("handR", rot(rig.axes.handR, 0.08))

  // Legs: crouch bends knees, push swings the back foot, kick flings it forward.
  const split = P.legSplit * 0.6
  set("thighL", rot(rig.axes.thighL, 0.25 * split))
  set("thighR", rot(rig.axes.thighR, -0.25 * split - 0.65 * P.kickFoot))
  set("shinL", rot(rig.axes.shinL, 0.55 * P.crouch))
  set("shinR", rot(rig.axes.shinR, 0.55 * P.crouch + 0.45 * P.kickFoot))
  set("footL", rot(rig.axes.footL, -0.3 * P.crouch))
  set("footR", rot(rig.axes.footR, -0.3 * P.crouch))

  if (rig.bones.board !== undefined) {
    // The board is not a humanoid bone: preserve all three authored axes.
    const boardDelta = quatFromEuler(P.boardRotX, P.boardRotY, P.boardRotZ)
    set("board", boardDelta, [P.boardX * unit, P.boardY * unit, 0])
  }

  return out
}

/** A rigid root transform for unrigged meshes (static OBJ, no skeleton). */
export function rigidTransform(state, lt, poseOverride = null) {
  const P = poseOverride || bodyPose(state, lt)
  return {
    rotation: quatFromEuler(0, 0, P.charRot),
    translation: [P.charX, P.charY, 0],
    board: {
      rotation: quatFromEuler(P.boardRotX, P.boardRotY, P.boardRotZ),
      translation: [P.boardX, P.boardY, 0],
    },
    airborne: P.charY > 0.08,
  }
}
