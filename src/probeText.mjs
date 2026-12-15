import { readFileSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"

/**
 * Human-visible display probe. Prints labeled questions, runs kitty's OWN
 * image tool (icat) as a control, then OUR emitter. The window stays open
 * (--hold) so the human can report Y/N per question. Agent reads the notes file.
 */

const OUT = process.argv[2]
const PNG = "/var/folders/r0/mc2kkvz94f32cfbmq91kj7p40000gn/T/opencode/donut-test.png"
const out = (s) => process.stdout.write(s)
const notes = []

out("\r\n\x1b[2J\x1b[1;1H===== agentpet display probe — answer the Q's in chat =====\r\n\r\n")
out("\x1b[32mQ1 CAN YOU READ THIS LINE? (this tests plain text)\x1b[0m\r\n\r\n")
out("\r\n\r\nQ2: an image should appear right below this line — donut or checkered square\r\n")

const r = spawnSync("/Applications/kitty.app/Contents/MacOS/kitten", ["icat", PNG], { encoding: "utf8" })
notes.push({ icat: { status: r.status, error: String(r.error || ""), stderr: String(r.stderr || "").slice(0, 300) } })
out("\r\n\r\nQ3: a SECOND donut should appear below this line — same image but sent by OUR hand-rolled emitter\r\n")

try {
  const { sendFrame } = await import("/Users/test/agentpet/src/kitty.mjs")
  await sendFrame(readFileSync(PNG))
  notes.push({ ourFrame: "sent without exception" })
} catch (e) {
  notes.push({ ourFrame: "CRASH: " + String(e) })
  out("[OUR EMITTER CRASHED: " + String(e).slice(0, 120) + "]\r\n")
}

out("\r\n\x1b[36mQ4: FG color test — this line should be cyan\x1b[0m\r\n")
out("\r\nreport: Q1 text? Q2 icat image? Q3 our image? Q4 color? — then Cmd+W to close\r\n\r\n")

writeFileSync(OUT, JSON.stringify(notes, null, 2))
process.exit(0)
