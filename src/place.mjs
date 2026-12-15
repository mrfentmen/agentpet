/**
 * Placement math for parking a pixel image in a terminal corner.
 *
 * Pure functions only: no I/O, no imports, no terminal state. The caller is
 * responsible for asking the terminal for its geometry (DSR `ESC[16t` for the
 * cell size, `ESC[14t` for the window size) and for moving the cursor with the
 * row/column returned here. All rows and columns are 1-based, like the cursor
 * addressing escape `ESC[{row};{col}H`.
 *
 * Units:
 *   cols / rows / margin / imageCols / imageRows -> terminal cells
 *   imgW / imgH / cellW / cellH / width / height -> pixels
 */

/** @param {number} v @returns {number} */
function positive(name, v) {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
    throw new RangeError(`place: ${name} must be a positive finite number, got ${v}`)
  }
  return v
}

/**
 * Extract the cell size from a kitty DSR reply.
 *
 * kitty answers `ESC[16t` with `ESC[6;<heightPx>;<widthPx>t`. If several
 * replies are present in `text` the last one wins (it describes the current
 * state after any resize).
 *
 * @param {string} text raw bytes/string captured from stdin
 * @returns {{width: number, height: number} | null} cell size in pixels
 */
export function parseCellSizePx(text) {
  if (typeof text !== "string" || text.length === 0) return null
  const re = /\x1b\[6;(\d+);(\d+)t/g
  let last = null
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    last = { height: Number(m[1]), width: Number(m[2]) }
  }
  return last
}

/**
 * Extract the text-area size from a kitty DSR reply.
 *
 * kitty answers `ESC[14t` with `ESC[4;<heightPx>;<widthPx>t`.
 *
 * @param {string} text raw bytes/string captured from stdin
 * @returns {{width: number, height: number} | null} window text area in pixels
 */
export function parseWindowSizePx(text) {
  if (typeof text !== "string" || text.length === 0) return null
  const re = /\x1b\[4;(\d+);(\d+)t/g
  let last = null
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    last = { height: Number(m[1]), width: Number(m[2]) }
  }
  return last
}

/**
 * Terminal cells needed to hold an image of the given pixel size.
 *
 * @param {number} imgW image width in pixels
 * @param {number} imgH image height in pixels
 * @param {number} cellW cell width in pixels
 * @param {number} cellH cell height in pixels
 * @returns {{cols: number, rows: number}} whole cells (ceil)
 */
export function cellSpan(imgW, imgH, cellW, cellH) {
  positive("imgW", imgW)
  positive("imgH", imgH)
  positive("cellW", cellW)
  positive("cellH", cellH)
  return {
    cols: Math.ceil(imgW / cellW),
    rows: Math.ceil(imgH / cellH),
  }
}

/**
 * Largest integer image size that still fits the available cell area,
 * preserving aspect ratio. Never returns a dimension below 1.
 *
 * @param {number} imgW natural image width in pixels
 * @param {number} imgH natural image height in pixels
 * @param {object} opts
 * @param {number} opts.cols usable terminal columns
 * @param {number} opts.rows usable terminal rows
 * @param {number} opts.cellW cell width in pixels
 * @param {number} opts.cellH cell height in pixels
 * @param {number} [opts.margin=0] padding in cells on every side
 * @param {number} [opts.maxPixelW=Infinity] optional pixel cap
 * @param {number} [opts.maxPixelH=Infinity] optional pixel cap
 * @returns {{width: number, height: number}} image size in pixels
 */
export function fitToCorner(imgW, imgH, opts) {
  const { cols, rows, cellW, cellH, margin = 0, maxPixelW = Infinity, maxPixelH = Infinity } = opts || {}
  positive("imgW", imgW)
  positive("imgH", imgH)
  positive("cols", cols)
  positive("rows", rows)
  positive("cellW", cellW)
  positive("cellH", cellH)
  if (!Number.isFinite(margin) || margin < 0) throw new RangeError(`place: bad margin ${margin}`)

  const availW = Math.max(0, (cols - 2 * margin) * cellW)
  const availH = Math.max(0, (rows - 2 * margin) * cellH)
  const capW = Number.isFinite(maxPixelW) ? Math.max(0, maxPixelW) : Infinity
  const capH = Number.isFinite(maxPixelH) ? Math.max(0, maxPixelH) : Infinity

  const scale = Math.min(1, availW / imgW, availH / imgH, capW / imgW, capH / imgH)
  if (!(scale > 0)) return { width: 1, height: 1 }
  return {
    width: Math.max(1, Math.floor(imgW * scale)),
    height: Math.max(1, Math.floor(imgH * scale)),
  }
}

/**
 * Cursor cell at which to anchor (top-left of) an image so it sits in the
 * requested corner. The caller emits `ESC[{row};{col}H` before transmitting
 * with `C=1`.
 *
 * `fits` is false when the image needs more cells than the usable area; the
 * cursor is still clamped inside the grid so a partial image never scrolls the
 * terminal by being addressed off-screen.
 *
 * @param {object} opts
 * @param {number} opts.cols terminal columns
 * @param {number} opts.rows terminal rows
 * @param {number} opts.cellW cell width in pixels
 * @param {number} opts.cellH cell height in pixels
 * @param {number} opts.imgW image width in pixels
 * @param {number} opts.imgH image height in pixels
 * @param {number} [opts.margin=0] padding in cells on every side
 * @param {'top-left'|'top-right'|'bottom-left'|'bottom-right'} [opts.corner='bottom-right']
 * @returns {{row: number, col: number, imageCols: number, imageRows: number, fits: boolean}}
 *          1-based cursor cell plus the image's cell footprint
 */
export function cornerCursor(opts) {
  const {
    cols, rows, cellW, cellH, imgW, imgH,
    margin = 0,
    corner = "bottom-right",
  } = opts || {}
  positive("cols", cols)
  positive("rows", rows)
  positive("cellW", cellW)
  positive("cellH", cellH)
  positive("imgW", imgW)
  positive("imgH", imgH)
  if (!Number.isFinite(margin) || margin < 0) throw new RangeError(`place: bad margin ${margin}`)
  const corners = ["top-left", "top-right", "bottom-left", "bottom-right"]
  if (!corners.includes(corner)) throw new RangeError(`place: unknown corner ${corner}`)

  const span = cellSpan(imgW, imgH, cellW, cellH)
  const usableCols = Math.max(0, Math.floor(cols - 2 * margin))
  const usableRows = Math.max(0, Math.floor(rows - 2 * margin))
  const fits = span.cols <= usableCols && span.rows <= usableRows

  const minRow = 1 + margin
  const minCol = 1 + margin
  const topRow = minRow
  const bottomRow = minRow + usableRows - span.rows
  const leftCol = minCol
  const rightCol = minCol + usableCols - span.cols

  const wantRow = corner.startsWith("bottom") ? bottomRow : topRow
  const wantCol = corner.endsWith("right") ? rightCol : leftCol

  const clamp = (v, hi) => Math.max(1, Math.min(hi, Math.floor(v)))
  return {
    row: clamp(wantRow, rows),
    col: clamp(wantCol, cols),
    imageCols: span.cols,
    imageRows: span.rows,
    fits,
  }
}
