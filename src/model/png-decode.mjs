/**
 * Minimal dependency-free PNG decoder for model textures.
 *
 * Supports non-interlaced PNGs with the five standard scanline filters:
 * gray 1/2/4/8-bit, RGB/gray-alpha/RGBA 8-bit, and indexed palettes at
 * 1/2/4/8-bit with an optional tRNS alpha table. 16-bit samples and Adam7
 * interlace are rejected explicitly instead of being decoded wrong. CRC is not
 * verified: zlib already detects payload corruption and the extra pass would
 * cost more than it protects here.
 */

import { inflateSync } from "node:zlib"

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }
const SUB_BYTE = { 1: true, 2: true, 4: true, 8: false }

export function isPng(buffer) {
  if (!buffer || buffer.length < 8) return false
  for (let i = 0; i < 8; i++) if (buffer[i] !== SIG[i]) return false
  return true
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

function unfilter(raw, width, height, bpp, stride = width * bpp) {
  const out = new Uint8Array(stride * height)
  let pos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]
    if (filter > 4) throw new Error(`PNG: unsupported filter ${filter} on row ${y}`)
    const row = y * stride
    const prev = row - stride
    for (let x = 0; x < stride; x++) {
      const cur = raw[pos++]
      const left = x >= bpp ? out[row + x - bpp] : 0
      const up = y > 0 ? out[prev + x] : 0
      const upLeft = y > 0 && x >= bpp ? out[prev + x - bpp] : 0
      let v
      switch (filter) {
        case 0: v = cur; break
        case 1: v = cur + left; break
        case 2: v = cur + up; break
        case 3: v = cur + ((left + up) >> 1); break
        default: v = cur + paeth(left, up, upLeft); break
      }
      out[row + x] = v & 255
    }
  }
  return out
}

/** Extract a sub-byte sample (1/2/4 bits per pixel) from a scanline. */
function sampleAt(row, x, depth) {
  const bit = x * depth
  const byte = row[bit >> 3]
  return (byte >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
}

/**
 * @param {Buffer|Uint8Array} buffer
 * @returns {{width:number,height:number,rgba:Uint8Array}}
 */
export function decodePng(buffer) {
  if (!isPng(buffer)) throw new Error("PNG: bad signature (not a PNG file)")
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  let off = 8
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0
  let trns = null
  let plte = null
  const idat = []
  let sawIhdr = false

  while (off + 8 <= b.length) {
    const len = b.readUInt32BE(off)
    const type = b.toString("latin1", off + 4, off + 8)
    const dataStart = off + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > b.length) throw new Error(`PNG: truncated ${type} chunk`)
    const data = b.subarray(dataStart, dataEnd)
    off = dataEnd + 4 // skip CRC

    if (type === "IHDR") {
      if (len !== 13) throw new Error(`PNG: IHDR is ${len} bytes, expected 13`)
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]
      colorType = data[9]
      const compression = data[10], filterMethod = data[11]
      interlace = data[12]
      sawIhdr = true
      if (compression !== 0) throw new Error(`PNG: compression method ${compression} unsupported`)
      if (filterMethod !== 0) throw new Error(`PNG: filter method ${filterMethod} unsupported`)
    } else if (type === "PLTE") {
      plte = data
    } else if (type === "tRNS") {
      trns = data
    } else if (type === "IDAT") {
      idat.push(data)
    } else if (type === "IEND") {
      break
    }
  }

  if (!sawIhdr) throw new Error("PNG: missing IHDR")
  if (width < 1 || height < 1) throw new Error(`PNG: invalid size ${width}x${height}`)
  if (width > 16384 || height > 16384) throw new Error(`PNG: size ${width}x${height} is too large`)
  const lowBit = colorType === 0 || colorType === 3
  if (!lowBit && depth !== 8) {
    throw new Error(`PNG: bit depth ${depth} unsupported for color type ${colorType} (need 8)`)
  }
  if (lowBit && !(depth in SUB_BYTE)) throw new Error(`PNG: bit depth ${depth} unsupported (need 1, 2, 4 or 8)`)
  if (colorType === 3 && !plte) throw new Error("PNG: palette image is missing PLTE")
  if (colorType === 3 && plte.length % 3 !== 0) throw new Error("PNG: PLTE is not a whole number of colours")
  if (!(colorType in CHANNELS) && colorType !== 3) {
    throw new Error(`PNG: color type ${colorType} unsupported (need 0, 2, 3, 4 or 6)`)
  }
  if (interlace !== 0) throw new Error(`PNG: interlace method ${interlace} unsupported (need 0)`)
  if (idat.length === 0) throw new Error("PNG: missing IDAT")

  // Indexed and low-bit gray rows are packed bits, so the filter byte width is
  // one and the row length is the packed byte count.
  const channels = colorType === 3 ? 1 : CHANNELS[colorType]
  const bitsPerPixel = channels * depth
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
  const stride = Math.ceil((width * bitsPerPixel) / 8)
  const raw = inflateSync(Buffer.concat(idat))
  const need = (stride + 1) * height
  if (raw.length < need) throw new Error(`PNG: inflated ${raw.length} bytes, need ${need}`)
  const px = unfilter(raw, width, height, bpp, stride)
  const rgba = new Uint8Array(width * height * 4)

  const keyGray = colorType === 0 && trns && trns.length >= 2 ? trns[1] : -1
  const keyRgb = colorType === 2 && trns && trns.length >= 6
    ? [trns[1], trns[3], trns[5]] : null

  if (colorType === 3) {
    const colors = plte.length / 3
    for (let y = 0; y < height; y++) {
      const row = px.subarray(y * stride, (y + 1) * stride)
      for (let x = 0; x < width; x++) {
        const index = depth === 8 ? row[x] : sampleAt(row, x, depth)
        if (index >= colors) throw new Error(`PNG: palette index ${index} outside ${colors} colours`)
        const s = index * 3, d = (y * width + x) * 4
        rgba[d] = plte[s]; rgba[d + 1] = plte[s + 1]; rgba[d + 2] = plte[s + 2]
        rgba[d + 3] = trns && index < trns.length ? trns[index] : 255
      }
    }
    return { width, height, rgba }
  }

  if (colorType === 0 && depth < 8) {
    const max = (1 << depth) - 1
    for (let y = 0; y < height; y++) {
      const row = px.subarray(y * stride, (y + 1) * stride)
      for (let x = 0; x < width; x++) {
        const sample = sampleAt(row, x, depth)
        const g = Math.round((sample * 255) / max)
        const d = (y * width + x) * 4
        rgba[d] = rgba[d + 1] = rgba[d + 2] = g
        rgba[d + 3] = sample === keyGray ? 0 : 255
      }
    }
    return { width, height, rgba }
  }

  for (let i = 0, s = 0, d = 0; i < width * height; i++, s += bpp, d += 4) {
    if (colorType === 0) {
      const g = px[s]
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g
      rgba[d + 3] = g === keyGray ? 0 : 255
    } else if (colorType === 2) {
      const r = px[s], g = px[s + 1], bl = px[s + 2]
      rgba[d] = r; rgba[d + 1] = g; rgba[d + 2] = bl
      rgba[d + 3] = keyRgb && r === keyRgb[0] && g === keyRgb[1] && bl === keyRgb[2] ? 0 : 255
    } else if (colorType === 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = px[s]
      rgba[d + 3] = px[s + 1]
    } else {
      rgba[d] = px[s]; rgba[d + 1] = px[s + 1]; rgba[d + 2] = px[s + 2]; rgba[d + 3] = px[s + 3]
    }
  }
  return { width, height, rgba }
}
