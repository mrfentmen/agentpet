import { readFileSync, writeFileSync } from "node:fs"
import { execSync } from "node:child_process"

const proto = (n) => `/Users/test/agentpet`
const pngPath = "/var/folders/r0/mc2kkvz94f32cfbmq91kj7p40000gn/T/opencode/donut-test.png"
const png = readFileSync(pngPath)
const b64 = png.toString("base64")
const out = process.argv[2]
writeFileSync(out, "boot\n")

process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.setEncoding("binary")

let acc = ""
let sent = false
const chunks = []
for (let i = 0; i < b64.length; i += 4096) {
  const part = b64.slice(i, i + 4096)
  const isLast = i + 4096 >= b64.length
  const params = i === 0 ? `q=2,f=100,i=9,a=T,m=${isLast ? 0 : 1}` : `m=${isLast ? 0 : 1}`
  chunks.push("\x1b_G" + params + ";" + part + "\x1b\\")
}

writeFileSync(out + ".2", "prepared\n")
let idx = 0
const timer = setInterval(() => {
  if (idx < chunks.length) {
    process.stdout.write(chunks[idx++])
  } else {
    clearInterval(timer)
    setTimeout(() => {
      const bytes = Buffer.from(acc, "binary")
      const verdict = {
        sentChunks: chunks.length,
        receivedBytes: bytes.length,
        hex: bytes.subarray(0, 300).toString("hex"),
        ascii: JSON.stringify(acc).slice(0, 400),
      }
      writeFileSync(out, JSON.stringify(verdict, null, 2) + "\nprobed\n")
      process.exit(0)
    }, 2500)
  }
}, 120)

process.stdin.on("data", (d) => {
  acc += d
})
