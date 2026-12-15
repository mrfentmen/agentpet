/**
 * Terminal-space roaming for the pet image.
 *
 * `pet skate` normally pins the image to one corner. In roam mode the image
 * placement moves every frame, so its position needs the same edge handling as
 * any other moving sprite: clamp inside the pane and reflect the velocity.
 * Kept pure so the bounce can be tested without a terminal.
 *
 * Defaults are tuned for the cell-quantized placement: at ~0.5-0.6 cells per
 * frame the rounded drift is a consistent small step instead of the 0.8/frame
 * stall-jump strobe the higher default produced.
 */

const positive = (name, value) => {
  if (!Number.isFinite(value) || value < 1) throw new RangeError(`roam: bad ${name} ${value}`)
  return Math.floor(value)
}

/**
 * @param {{cols:number, rows:number, spanCols:number, spanRows:number,
 *          vx?:number, vy?:number}} opts
 */
export function createRoam({ cols, rows, spanCols, spanRows, vx = 12, vy = 5 } = {}) {
  const maxCol = Math.max(1, positive("cols", cols) - positive("spanCols", spanCols))
  const maxRow = Math.max(1, positive("rows", rows) - positive("spanRows", spanRows))
  return {
    x: Math.max(1, Math.round(maxCol / 2)),
    y: Math.max(1, Math.round(maxRow / 2)),
    vx,
    vy,
    maxCol,
    maxRow,
  }
}

/** Advance the position and reflect at the edges. `dt` is in seconds. */
export function stepRoam(pos, dt) {
  const step = Math.max(0, Math.min(0.25, Number(dt) || 0))
  let x = pos.x + pos.vx * step
  let y = pos.y + pos.vy * step
  let vx = pos.vx
  let vy = pos.vy
  if (x <= 1 || x >= pos.maxCol) {
    x = Math.max(1, Math.min(pos.maxCol, x))
    vx = -vx
  }
  if (y <= 1 || y >= pos.maxRow) {
    y = Math.max(1, Math.min(pos.maxRow, y))
    vy = -vy
  }
  return { ...pos, x, y, vx, vy }
}
