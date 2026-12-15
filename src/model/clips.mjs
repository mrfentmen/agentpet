/**
 * glTF animation clip lookup + sampling.
 *
 * Times are seconds, values are flat arrays. LINEAR translation/scale lerp;
 * rotation slerps; STEP holds the previous key. CUBICSPLINE is reduced to its
 * middle (value) keyframe: tangents are ignored, which is visually close for
 * baked character clips and keeps the sampler small.
 */

import { quatNormalize } from "./mat4.mjs"

export function findClip(model, name) {
  if (!name) return null
  const wanted = String(name).toLowerCase()
  return model.animations.find((c) => c.name.toLowerCase() === wanted)
    || model.animations.find((c) => c.name.toLowerCase().includes(wanted))
    || null
}

export function clipDuration(clip) {
  let max = 0
  for (const ch of clip.channels) {
    const t = ch.times.length ? ch.times[ch.times.length - 1] : 0
    if (t > max) max = t
  }
  return max
}

function keyframeValue(ch, index) {
  const size = ch.itemSize
  const stride = ch.interpolation === "CUBICSPLINE" ? size * 3 : size
  const base = index * stride + (ch.interpolation === "CUBICSPLINE" ? size : 0)
  const out = new Array(size)
  for (let i = 0; i < size; i++) out[i] = ch.values[base + i]
  return out
}

function lerp(a, b, u) {
  return a + (b - a) * u
}

function slerp(a, b, u) {
  let ax = a[0], ay = a[1], az = a[2], aw = a[3]
  let bx = b[0], by = b[1], bz = b[2], bw = b[3]
  let dot = ax * bx + ay * by + az * bz + aw * bw
  if (dot < 0) {
    bx = -bx; by = -by; bz = -bz; bw = -bw; dot = -dot
  }
  if (dot > 0.9995) return quatNormalize([lerp(ax, bx, u), lerp(ay, by, u), lerp(az, bz, u), lerp(aw, bw, u)])
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)))
  const sin = Math.sin(theta)
  const w1 = Math.sin((1 - u) * theta) / sin
  const w2 = Math.sin(u * theta) / sin
  return quatNormalize([ax * w1 + bx * w2, ay * w1 + by * w2, az * w1 + bz * w2, aw * w1 + bw * w2])
}

/** Sample one channel at seconds `t`. Returns null when it has no keys. */
export function sampleChannel(ch, t) {
  const n = ch.times.length
  if (n === 0) return null
  if (n === 1 || t <= ch.times[0]) return keyframeValue(ch, 0)
  if (t >= ch.times[n - 1]) return keyframeValue(ch, n - 1)

  let lo = 0
  let hi = n - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (ch.times[mid] <= t) lo = mid
    else hi = mid
  }
  const a = keyframeValue(ch, lo)
  const b = keyframeValue(ch, hi)
  if (ch.interpolation === "STEP") return a
  const span = ch.times[hi] - ch.times[lo]
  const u = span > 0 ? (t - ch.times[lo]) / span : 0
  if (ch.path === "rotation") return slerp(a, b, u)
  return a.map((v, i) => lerp(v, b[i], u))
}

/**
 * Sample a clip into per-node transform overrides:
 * Map<nodeIndex, {translation?, rotation?, scale?}>.
 */
export function sampleClip(clip, t) {
  const out = new Map()
  for (const ch of clip.channels) {
    const value = sampleChannel(ch, t)
    if (!value) continue
    const entry = out.get(ch.node) || {}
    entry[ch.path] = value
    out.set(ch.node, entry)
  }
  return out
}
