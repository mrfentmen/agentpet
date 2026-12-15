/**
 * Generated box humanoid as OBJ. Used by the auto-rig and rig-transfer tests so
 * they never depend on a downloaded or licensed asset.
 */

/** Axis-aligned box as OBJ faces, appended to a shared vertex list. */
function box(lines, base, name, cx, cy, cz, sx, sy, sz) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2
  const corners = [
    [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
    [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
    [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz],
    [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
  ]
  lines.push(`o ${name}`)
  for (const [x, y, z] of corners) lines.push(`v ${x} ${y} ${z}`)
  // Counter-clockwise when seen from outside.
  const quads = [
    [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
    [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
  ]
  for (const q of quads) {
    lines.push(`f ${q.map((i) => i + base + 1).join(" ")}`)
  }
  return base + 8
}

/** T-posed humanoid, ~1.74 units tall, arm span ~1.9 units. */
export function personObj() {
  const lines = []
  let base = 0
  base = box(lines, base, "torso", 0, 1.15, 0, 0.5, 0.6, 0.26)
  base = box(lines, base, "head", 0, 1.63, 0, 0.24, 0.26, 0.24)
  base = box(lines, base, "armL", 0.62, 1.35, 0, 0.72, 0.16, 0.16)
  base = box(lines, base, "armR", -0.62, 1.35, 0, 0.72, 0.16, 0.16)
  base = box(lines, base, "legL", 0.14, 0.44, 0, 0.18, 0.88, 0.2)
  box(lines, base, "legR", -0.14, 0.44, 0, 0.18, 0.88, 0.2)
  return lines.join("\n") + "\n"
}
