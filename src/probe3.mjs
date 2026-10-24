import { writeFileSync, readFileSync } from "node:fs"

/**
 * Display-proof probe:
 *  1. DSR cursor row (baseline)
 *  2. transmit donut PNG with explicit CELL sizing c=8,r=12, q=2
 *  3. read ACK bytes (if any)
 *  4. DSR again → if cursor advanced by ~12 rows, the image WAS displayed
 *  5. send an invalid graphics action (q=0) → does kitty ACK errors at all?
 *  6. HOLD the image on screen for 10s, then clean up (screenshot window)
 */

const OUT = process.argv[2]
const png = readFileSync("/var/folders/r0/mc2kkvz94f32cfbmq91kj7p40000gn/T/opencode/donut-test.png")
const b64 = png.toString("base64")
const CHUNK = 4096
const chunks = []
for (let i = 0; i < b64.length; i += CHUNK) {
  const part = b64.slice(i, i + CHUNK)
  const isLast = i + CHUNK >= b64.length
  const params = i === 0 ? `a=t,f=100,i=10,q=2,c=8,r=12,m=${isLast ? 0 : 1}` : `m=${isLast ? 0 : 1}`
  chunks.push(`\x1b_G${params};${part}\x1b\\`)
}

process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.setEncoding("binary")
let acc = ""
process.stdin.on("data", (d) => { acc += d })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const start = (label) => ({ label, from: Buffer.from(acc, "binary").length })
const done = (s) => {
  const b = Buffer.from(acc, "binary")
  return { label: s.label, bytes: b.length - s.from, text: JSON.stringify(b.slice(s.from, s.from + 130).toString("latin1")) }
}
const cursorRow = () => {
  const re = /\x1b\[(\d+);(\d+)R/g
  let m, last = null
  while ((m = re.exec(acc))) last = { row: +m[1], col: +m[2] }
  return last
}

const verdict = {}
async function main() {
  process.stdout.write("\x1b[6n")
  await sleep(700)
  verdict.row_before = cursorRow()

  const ack = start("png")
  for (const c of chunks) process.stdout.write(c)
  await sleep(1800)
  verdict.png_ack = done(ack)

  process.stdout.write("\x1b[6n")
  await sleep(700)
  verdict.row_after = cursorRow()
  verdict.row_delta = verdict.row_after && verdict.row_before ? verdict.row_after.row - verdict.row_before.row : null

  const err = start("error")
  process.stdout.write("\x1b_Ga=zz,q=0\x1b\\") // invalid action, default q → error response expected
  await sleep(1000)
  verdict.error_ack = done(err)

  await sleep(10000) // hold the image on screen for the screenshot rung
  process.stdout.write("\x1b_Ga=d,d=i,i=10,q=1\x1b\\")
  writeFileSync(OUT, JSON.stringify(verdict, null, 2))
  process.exit(0)
}
main().catch((e) => {
  writeFileSync(OUT, JSON.stringify({ boot: true, crash: String((e && e.stack) || e) }, null, 2))
  process.exit(1)
})
