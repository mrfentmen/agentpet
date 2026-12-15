/**
 * Minimal Kitty Graphics Protocol emitter.
 *
 * Protocol facts (https://sw.kovidgoyal.net/kitty/graphics-protocol/):
 *   f=24  -> 24-bit RGB,  3 bytes/px
 *   f=32  -> 32-bit RGBA, 4 bytes/px   (the default)
 *   f=100 -> PNG (self-describing; dimensions come from the file)
 *   Chunked transmissions: base64 payload split into chunks <= 4096 bytes,
 *   every chunk except the last flagged m=1, the last one m=0.
 *
 *   a=t (transmit) only STORES the image; a=T transmits AND displays it at the
 *   cursor. Using a=t is why every earlier probe showed text but no pixels:
 *   kitty accepted and stored the frames, then never painted them. a=t is only
 *   correct together with U=1 Unicode placeholders.
 *
 * Story of the original bugs (kept here so they stay dead):
 *   1. sendRawFrame(rgba) historically transmitted 4-byte RGBA buffers under
 *      f=24. kitty then read the stream as an oversized RGB stream -> garbage
 *      frames. Raw path now uses f=32 and asserts rgba.length === w*h*4.
 *   2. The demo loop called sendRemoteFrame() without w/h, so the control
 *      line carried s=undefined,v=undefined. Asserts now refuse that.
 * - Animation: each frame transmits under a fresh image id (double buffer),
 *   displays it at cursor home with C=1 (no cursor drift), then deletes the
 *   previous id -> no blank gap between frames.
 * - ACK-unfriendly setups: quiet mode (q=2 in selftests, q=1 elsewhere) —
 *   fire-and-forget like kitty-motion; do not depend on responses.
 * - Automatically wraps APC output in tmux passthrough when $TMUX is set.
 */

import { Buffer } from "node:buffer"

const CHUNK_SIZE = 4096

function tmuxWrap(seq) {
  if (!process.env.TMUX) return seq
  return "\x1bPtmux;" + seq.replace(/\x1b/g, "\x1b\x1b") + "\x1b\\"
}

export function write(str) {
  return new Promise((resolve) => {
    process.stdout.write(str, () => resolve())
  })
}

/** base64 payload -> chunked APC escapes with the given first-chunk control. */
async function chunkBase64(b64, control) {
  let offset = 0
  let first = true
  while (offset < b64.length) {
    const part = b64.slice(offset, offset + CHUNK_SIZE)
    const isLast = offset + CHUNK_SIZE >= b64.length
    const params = first ? `${control},m=${isLast ? 0 : 1}` : `m=${isLast ? 0 : 1}`
    await write(tmuxWrap(`\x1b_G${params};${part}\x1b\\`))
    offset += CHUNK_SIZE
    first = false
  }
}

/**
 * Delete an image by id (raw animation ids + explicit ids both use this).
 */
export function clearImage(id = 1) {
  return write(tmuxWrap(`\x1b_Ga=d,d=i,i=${id},q=1\x1b\\`))
}

let nextRawId = 0
let displayedRawId = null

/**
 * Move the raw-frame id counter to a fresh range so two processes can share a
 * terminal without their double-buffer ids colliding. Resets the previous-id
 * tracking: images from the old range are not ours to delete.
 */
export function setIdBase(base) {
  if (!Number.isInteger(base) || base < 0) {
    throw new RangeError(`setIdBase: non-negative integer required, got ${base}`)
  }
  nextRawId = base
  displayedRawId = null
}

/**
 * Transmit + display one raw RGBA frame (f=32, 4 bytes/px).
 *
 * Anchoring: kitty moves the cursor after placing an image unless C=1; the
 * cursor-home prefix + C=1 keeps every frame pinned to the same cell instead
 * of drifting down-right off screen.
 */
export function sendRawFrame(rgba, w, h, opts = {}) {
  return transmit(rgba, w, h, "f=32", w * h * 4, "f=32 RGBA", opts)
}

/**
 * Transmit + display one raw RGB frame (f=24, 3 bytes/px, no alpha).
 * Diagnostic/fallback path (the kitty-motion format).
 */
export function sendRgbFrame(rgb, w, h, opts = {}) {
  return transmit(rgb, w, h, "f=24", w * h * 3, "f=24 RGB", opts)
}

function transmit(data, w, h, fmt, need, what, opts = {}) {
  const { q = 1, home = true } = opts
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
    throw new RangeError(`transmit/${fmt}: integer width/height required, got w=${w} h=${h}`)
  }
  if (!Number.isInteger(need)) throw new Error(`transmit/${fmt}: internal byte count not concrete`)
  if (data.length !== need) {
    throw new RangeError(`transmit/${fmt}: payload is ${data.length} bytes, expected ${need} (${what})`)
  }
  const id = ++nextRawId
  const prev = displayedRawId
  displayedRawId = id
  return (async () => {
    if (home && prev === null) await write("\x1b[H") // anchor once; C=1 keeps it put for later frames
    await chunkBase64(data.toString("base64"), `a=T,${fmt},s=${w},v=${h},i=${id},q=${q},C=1`)
    if (prev !== null) await clearImage(prev)
  })()
}

/**
 * Transmit + display one PNG frame (f=100). Used by the ACK-based selftest.
 * Re-sending the same id per spec deletes the previous image and rebuilds
 * the placement, so the same id works as a crude refresh path here.
 */
export function sendFrame(png, { id = 1, q = 1, home = true } = {}) {
  return (async () => {
    if (home) await write("\x1b[H")
    await chunkBase64(png.toString("base64"), `a=T,f=100,i=${id},q=${q},C=1`)
  })()
}

/** Delete whichever raw-animation frame is currently displayed (cleanup). */
export function clearDisplayed() {
  if (displayedRawId === null) return Promise.resolve()
  return clearImage(displayedRawId)
}

export function hideCursor() {
  return write("\x1b[?25l")
}

export function showCursor() {
  return write("\x1b[?25h")
}
