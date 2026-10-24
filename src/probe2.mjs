import { writeFileSync, readFileSync } from "node:fs"

/**
 * Definitive kitty response probe:
 *  1. DSR cursor query      → does ANYTHING respond over stdin?
 *  2. 1x1 raw gfx transmit  → does a minimal single-chunk graphics command ACK (q=2)?
 *  3. chunked PNG transmit  → does the real animation-sized command ACK?
 *  4. DSR again             → did displaying the image advance the cursor (proof of display)?
 */

const OUT = process.argv[2]

const png = readFileSync("/var/folders/r0/mc2kkvz94f32cfbmq91kj7p40000gn/T/opencode/donut-test.png")
const b64 = png.toString("base64")
const CHUNK = 4096
const chunks = []
for (let i = 0; i < b64.length; i += CHUNK) {
  const part = b64.slice(i, i + CHUNK)
  const isLast = i + CHUNK >= b64.length
  const params = i === 0 ? `a=t,f=100,i=9,q=2,m=${isLast ? 0 : 1}` : `m=${isLast ? 0 : 1}`
  chunks.push(`\x1b_G${params};${part}\x1b\\`)
}
const minimal1x1 = "\x1b_Gf=24,s=1,v=1,i=8,q=2;AAAAAA==\x1b\\"

process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.setEncoding("binary")
let acc = ""
process.stdin.on("data", (d) => { acc += d })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const buf = () => Buffer.from(acc, "binary")
const len = () => buf().length
const cursorRow = () => {
  const re = /\x1b\[(\d+);(\d+)R/g
  let m, last = null
  while ((m = re.exec(acc))) last = { row: +m[1], col: +m[2], at: m.index }
  return last
}

const verdict = {}
async function main() {
  process.stdout.write("\x1b[6n") // DSR baseline
  await sleep(800)
  verdict.dsr_bytes = len()
  verdict.dsr_cursor = cursorRow()

  process.stdout.write(minimal1x1)
  await sleep(1500)
  verdict.minimal_bytes = len()

  const c0 = len()
  for (const c of chunks) process.stdout.write(c)
  await sleep(2000)
  verdict.png_chunks = chunks.length
  verdict.png_ack_tail = JSON.stringify(buf().slice(c0).toString("latin1").slice(0, 220))

  process.stdout.write("\n\x1b[6n")
  await sleep(800)
  verdict.dsr_after_cursor = cursorRow()

  verdict.raw_tail = JSON.stringify(buf().slice(-260).toString("latin1"))
  writeFileSync(OUT, JSON.stringify(verdict, null, 2))
  process.exit(0)
}
main().catch((e) => {
  writeFileSync(OUT, JSON.stringify({ boot: true, crash: String((e && e.stack) || e) }, null, 2))
  process.exit(1)
})
