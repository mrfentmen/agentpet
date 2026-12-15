/**
 * kitty-motion transmit variant — deliberately independent of src/kitty.mjs.
 *
 * This mirrors the byte style used by opencode/kitty-motion's encoder:
 *   - a=T (transmit AND display; a=t only stores the image)
 *   - 24-bit RGB payload (f=24, exactly w*h*3 bytes, no alpha)
 *   - an explicit cursor move to the target cell before the first chunk
 *   - C=1 so kitty does not move the cursor after placing the image
 *   - q=2 by default (ask kitty for a response; callers may ignore it)
 *   - monotonic image ids from 10000 so they never collide with the main
 *     emitter's ids
 *   - the previous frame's id is deleted only after the new frame's final
 *     chunk has been written (double buffering without a blank gap)
 *
 * Kept as a separate module so it can be A/B tested against src/kitty.mjs in a
 * live window without touching the production emitter.
 */

import { Buffer } from "node:buffer"

const CHUNK_SIZE = 4096
const BASE_ID = 10000

let nextId = BASE_ID
let prevId = null

function tmuxWrap(seq) {
  if (!process.env.TMUX) return seq
  return "\x1bPtmux;" + seq.replace(/\x1b/g, "\x1b\x1b") + "\x1b\\"
}

function write(str) {
  return new Promise((resolve) => {
    process.stdout.write(str, () => resolve())
  })
}

/** Reset the id counter and previous-id tracking (tests only). */
export function resetVariant() {
  nextId = BASE_ID
  prevId = null
}

/** Cursor move prefix for 1-based cell coordinates. */
export function moveCursor(row, col) {
  return `\x1b[${row};${col}H`
}

/** Delete one image id (q=2 asks for a response, like kitty-motion). */
export function deleteImage(id, q = 2) {
  return write(tmuxWrap(`\x1b_Ga=d,d=i,i=${id},q=${q}\x1b\\`))
}

/**
 * Transmit + display one RGB24 frame at the given cell.
 *
 * @param {Buffer} rgb   w*h*3 bytes
 * @param {number} w
 * @param {number} h
 * @param {{row?: number, col?: number, q?: number, id?: number}} [opts]
 * @returns {Promise<void>}
 */
export async function transmitRgb24(rgb, w, h, opts = {}) {
  const { row = 1, col = 1, q = 2 } = opts
  if (!Buffer.isBuffer(rgb)) throw new TypeError("transmitRgb24: payload must be a Buffer")
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
    throw new RangeError(`transmitRgb24: integer width/height required, got w=${w} h=${h}`)
  }
  if (rgb.length !== w * h * 3) {
    throw new RangeError(`transmitRgb24: payload is ${rgb.length} bytes, expected ${w * h * 3} (f=24 RGB)`)
  }

  const id = Number.isInteger(opts.id) && opts.id > 0 ? opts.id : nextId++
  const prev = prevId
  prevId = id

  await write(moveCursor(row, col))

  const b64 = rgb.toString("base64")
  let offset = 0
  let first = true
  while (offset < b64.length) {
    const part = b64.slice(offset, offset + CHUNK_SIZE)
    const isLast = offset + CHUNK_SIZE >= b64.length
    const m = isLast ? 0 : 1
    const control = first
      ? `a=T,f=24,s=${w},v=${h},i=${id},q=${q},C=1,m=${m}`
      : `m=${m}`
    await write(tmuxWrap(`\x1b_G${control};${part}\x1b\\`))
    offset += CHUNK_SIZE
    first = false
  }

  if (prev !== null && prev !== id) await deleteImage(prev, q)
}
