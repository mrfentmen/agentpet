/**
 * Minimal Kitty Graphics Protocol emitter.
 *
 * - Transmits RGBA PNGs (f=100) to the terminal with chunked base64 payloads
 *   that respect kitty's 4096-byte chunk limit.
 * - Each animation step = delete image id + retransmit full frame (the
 *   kitty-motion-recommended approach for local terminals; deltas pay a disk
 *   round-trip cost that doesn't exist locally).
 * - Automatically wraps ALL output in tmux passthrough when $TMUX is set.
 * - Cursor hygiene helpers.
 */

const CHUNK_SIZE = 4096

function tmuxWrap(seq) {
  if (!process.env.TMUX) return seq
  return "\x1bPtmux;" + seq.replace(/\x1b/g, "\x1b\x1b") + "\x1b\\"
}

function write(str) {
  return new Promise((resolve) => {
    process.stdout.write(str, () => resolve())
  })
}

function chunkBase64(b64, cb) {
  let offset = 0
  let first = true
  return new Promise(async (resolve) => {
    while (offset < b64.length) {
      const part = b64.slice(offset, offset + CHUNK_SIZE)
      const isLast = offset + CHUNK_SIZE >= b64.length
      const params = first ? `${cb.first},m=${isLast ? 0 : 1}` : `m=${isLast ? 0 : 1}`
      await write(tmuxWrap(`\x1b_G${params};${part}\x1b\\`))
      offset += CHUNK_SIZE
      first = false
    }
    resolve()
  })
}

/**
 * Delete an image by id so the next frame replaces it cleanly.
 */
export function clearImage(id = 1) {
  return write(tmuxWrap(`\x1b_Ga=d,d=i,i=${id},q=1\x1b\\`))
}

/**
 * Transmit + display one PNG frame.
 */
export function sendFrame(png, { id = 1, q = 1 } = {}) {
  const b64 = png.toString("base64")
  return chunkBase64(b64, { first: `a=t,f=100,i=${id},q=${q}` })
}

export function hideCursor() {
  return write("\x1b[?25l")
}

export function showCursor() {
  return write("\x1b[?25h")
}

/**
 * Reset an image id counter thread for run cleanup.
 */
export function cleanup(id = 1) {
  return Promise.all([clearImage(id), showCursor()]).then(() => {})
}
