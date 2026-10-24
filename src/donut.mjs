/**
 * Spinning torus renderer — donut.c math adapted for a pixel canvas:
 * - Proper projection scale so the torus fits the frame at any resolution
 * - Splat-based surface fill (the char-grid sampling density leaves holes at
 *   pixel resolutions, so each sample paints a small depth-tested disc)
 * - z-buffer + fake key light, sunset color ramp, transparent background
 */

const R1 = 1 // tube radius
const R2 = 2 // ring radius
const K2 = 4 // camera distance
const LIGHT = [0.2, -0.6, -0.8] // key light direction (len ~1.0)

export function renderDonut(w, h, angleA, angleB) {
  const rgba = Buffer.alloc(w * h * 4) // zeros = transparent background
  const ca = Math.cos(angleA)
  const sa = Math.sin(angleA)
  const cb = Math.cos(angleB)
  const sb = Math.sin(angleB)
  const zbuf = new Float32Array(w * h)

  // projection scale: torus half-extent (R2+R1) lands at 42% of the frame
  const K1 = (Math.min(w, h) * 0.42 * (K2 + (R2 + R1))) / (R2 + R1)
  const cx = w / 2
  const cy = h / 2
  const splatR = Math.max(1.1, Math.min(w, h) / 90)

  for (let tj = 0.0; tj < 6.283; tj += 0.05) {
    const ct = Math.cos(tj)
    const st = Math.sin(tj)
    for (let pi = 0.0; pi < 6.283; pi += 0.035) {
      const cp = Math.cos(pi)
      const sp = Math.sin(pi)

      const circx = R2 + R1 * cp
      const circy = R1 * sp

      const x = circx * (ct * cb + st * sa * sb) - circy * ca * sb
      const y = circx * (st * ca - ct * sa * cb) + circy * sa
      const z = K2 + circx * (ct * sb - st * sa * cb) + circy * ca * cb

      const ooz = 1 / z
      const px0 = cx + K1 * ooz * x
      const py0 = cy - K1 * ooz * y

      // same rotation applied to the surface normal (cp, sp, 0)
      const nx = cp * (ct * cb + st * sa * sb) - sp * ca * sb
      const ny = cp * (st * ca - ct * sa * cb) + sp * sa
      const nz = cp * (ct * sb - st * sa * cb) + sp * ca * cb

      let L = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]
      if (L <= 0.05) continue // unlit faces stay transparent
      L = Math.min(1, L)

      // sunset ramp colors lit with intensity L
      const r = Math.min(255, Math.round(300 * (0.25 + 0.85 * L)))
      const g = Math.round(255 * (0.06 + 0.62 * L * L))
      const b = Math.round(255 * (0.05 + 0.12 * L * L * L))

      const R = Math.ceil(splatR)
      const rr = splatR * splatR
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          if (dx * dx + dy * dy > rr) continue
          const px = px0 + dx | 0
          const py = py0 + dy | 0
          if (px < 0 || px >= w || py < 0 || py >= h) continue
          const idx = py * w + px
          if (ooz <= zbuf[idx]) continue
          zbuf[idx] = ooz
          const o = idx * 4
          rgba[o] = r
          rgba[o + 1] = g
          rgba[o + 2] = b
          rgba[o + 3] = 255
        }
      }
    }
  }

  return rgba
}
