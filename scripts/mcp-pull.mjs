#!/usr/bin/env node
/**
 * Opt-in MCP resource puller.
 *
 * This never fetches from a public asset site on its own: it connects to an MCP
 * server you name and writes only resources that server returns. Use it with
 * assets you own or are licensed to use, and keep the output in the ignored
 * assets/models/ directory.
 *
 *   node scripts/mcp-pull.mjs --url http://127.0.0.1:8787/mcp
 *   node scripts/mcp-pull.mjs --command "node my-asset-server.mjs" --match skater
 *   node scripts/mcp-pull.mjs --url ... --dry-run
 *
 * Without --url/--command it falls back to AGENTPET_MCP_URL and
 * AGENTPET_MCP_COMMAND, the same variables `pet mcp list` reads.
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { McpClient, resourceBytes, resourceText } from "../src/mcp/client.mjs"

const argv = process.argv.slice(2)
const flags = {}
for (let i = 0; i < argv.length; i++) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(argv[i])
  if (!m) continue
  if (m[2] !== undefined) flags[m[1]] = m[2]
  else if (["url", "command", "match", "out"].includes(m[1]) && i + 1 < argv.length) flags[m[1]] = argv[++i]
  else flags[m[1]] = true
}

function usage() {
  console.error("usage: node scripts/mcp-pull.mjs --url URL | --command \"CMD\" [--match TEXT] [--out DIR] [--dry-run]")
}

const url = flags.url || process.env.AGENTPET_MCP_URL
const commandLine = String(flags.command || process.env.AGENTPET_MCP_COMMAND || "").trim()

if (flags.help || (!url && !commandLine)) {
  usage()
  process.exit(2)
}

const parts = commandLine ? commandLine.split(/\s+/).filter(Boolean) : []
const outDir = resolve(flags.out || "assets/models")
const match = flags.match ? String(flags.match).toLowerCase() : null

function safeName(resource) {
  const uri = String(resource.uri || "")
  const raw = basename(uri.split("?")[0]) || resource.name || "resource"
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "")
  return cleaned || `resource-${Date.now()}`
}

let client
try {
  client = await McpClient.connect({
    url,
    command: parts[0],
    args: parts.slice(1),
    timeoutMs: 20_000,
  })
  const resources = await client.listResources()
  const selected = resources.filter((r) => {
    if (!match) return true
    return [r.uri, r.name, r.mimeType, r.description].filter(Boolean).join(" ").toLowerCase().includes(match)
  })
  if (selected.length === 0) {
    console.log(`mcp-pull: 0 resources matched${match ? ` "${match}"` : ""}`)
    process.exit(0)
  }
  if (!flags["dry-run"]) mkdirSync(outDir, { recursive: true })

  let written = 0
  let skipped = 0
  for (const resource of selected) {
    const name = safeName(resource)
    const target = join(outDir, name)
    process.stdout.write(`${flags["dry-run"] ? "would pull" : "pull"} ${resource.uri} -> ${target}\n`)
    if (flags["dry-run"]) continue
    try {
      const contents = await client.readResource(resource.uri)
      const bytes = resourceBytes(contents)
      if (bytes && bytes.length) {
        writeFileSync(target, bytes)
        written++
        continue
      }
      const text = resourceText(contents)
      if (text && (!resource.mimeType || String(resource.mimeType).startsWith("text/"))) {
        writeFileSync(target, text)
        written++
        continue
      }
      console.log(`  skipped: no binary body (${resource.mimeType || "unknown type"})`)
      skipped++
    } catch (e) {
      console.error(`  failed: ${e.message}`)
      skipped++
    }
  }
  console.log(`mcp-pull: ${written} written, ${skipped} skipped, ${selected.length} selected`)
  process.exit(skipped > 0 ? 1 : 0)
} catch (e) {
  console.error(`mcp-pull: ${e.message}`)
  process.exit(1)
} finally {
  if (client) await client.close().catch(() => {})
}
