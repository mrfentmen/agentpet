/**
 * Pure placement for the one-line trick label.
 *
 * The label sits just outside the image: above it for bottom corners, below it
 * for top corners. It must never wrap (a wrapped line scrolls the pane and
 * drags a corner-parked pet with it), so the text is clipped to the cells that
 * actually remain on that row.
 */

/**
 * @param {object} opts
 * @param {{row:number,col:number}} opts.at 1-based image anchor
 * @param {number} opts.imageRows image height in cells
 * @param {'top-left'|'top-right'|'bottom-left'|'bottom-right'} opts.corner
 * @param {number} opts.rows terminal rows
 * @param {number} opts.cols terminal columns
 * @param {number} [opts.maxLen=24] hard cap regardless of terminal width
 * @returns {{row:number,col:number,maxLen:number}}
 */
export function labelCell({ at, imageRows, corner, rows, cols, maxLen = 24 }) {
  const above = String(corner).startsWith("bottom")
  const wanted = above ? at.row - 1 : at.row + imageRows
  const row = Math.max(1, Math.min(rows, wanted))
  const col = Math.max(1, Math.min(cols, at.col))
  const room = Math.max(0, Math.min(maxLen, cols - col + 1))
  return { row, col, maxLen: room }
}

/** Clip a label to `maxLen` characters; zero width yields an empty label. */
export function fitLabel(text, maxLen) {
  const n = Math.max(0, Math.floor(maxLen))
  return n === 0 ? "" : String(text).slice(0, n)
}
