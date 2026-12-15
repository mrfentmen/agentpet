/**
 * Box-filter downsampling for supersampled frames.
 *
 * The pet renderer is a software rasterizer with hard pixel edges and no MSAA.
 * Rendering at 2x and averaging 2x2 blocks is the cheapest way to get a smooth
 * silhouette; colours are averaged in premultiplied alpha so edges against the
 * transparent background do not pick up a dark fringe.
 */

export function downsample(src, width, height, factor = 2) {
  const f = Math.max(1, Math.floor(factor))
  if (f === 1) return { rgba: src, width, height }
  const W = Math.floor(width / f)
  const H = Math.floor(height / f)
  const out = Buffer.alloc(W * H * 4)
  const taps = f * f
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let dy = 0; dy < f; dy++) {
        const row = (y * f + dy) * width
        for (let dx = 0; dx < f; dx++) {
          const o = (row + x * f + dx) * 4
          const alpha = src[o + 3] / 255
          r += src[o] * alpha
          g += src[o + 1] * alpha
          b += src[o + 2] * alpha
          a += alpha
        }
      }
      const o = (y * W + x) * 4
      if (a > 0) {
        out[o] = Math.round(r / a)
        out[o + 1] = Math.round(g / a)
        out[o + 2] = Math.round(b / a)
      }
      out[o + 3] = Math.round((a / taps) * 255)
    }
  }
  return { rgba: out, width: W, height: H }
}
