import { writeFileSync } from "node:fs"

process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.setEncoding("binary")
let acc = ""
process.stdin.on("data", (d) => { acc += d })

process.stdout.write("\x1b[6n") // DSR
process.stdout.write("\x1b_Gf=24,s=1,v=1,i=8,q=2;AAAAAA==\x1b\\") // minimal 1x1 image
process.stdout.write("\x1b_Ga=zz,q=0\x1b\\") // invalid action → error response expected

setTimeout(() => {
  writeFileSync(process.argv[2], JSON.stringify({
    bytes: Buffer.from(acc, "binary").length,
    dump: JSON.stringify(Buffer.from(acc, "binary").toString("latin1").slice(0, 300)),
  }, null, 2))
  process.exit(0)
}, 2000)
