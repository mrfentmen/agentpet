#!/usr/bin/env node
/**
 * MCP transport tests. The stdio server is a fixture; the HTTP server lives in
 * this file. No network access and no real asset server is involved.
 */

import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { McpClient, resourceBytes, resourceText } from "../src/mcp/client.mjs"
import { parseSseMessages } from "../src/mcp/http.mjs"

let checks = 0
const ok = (name) => { checks++; console.log(`PASS ${name}`) }
const here = fileURLToPath(new URL(".", import.meta.url))

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = ""
    req.setEncoding("utf8")
    req.on("data", (d) => { body += d })
    req.on("end", () => resolve(body))
    req.on("error", reject)
  })
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))
}

function runAsync(command, args, extraEnv = null) {
  return new Promise((resolve) => {
    const env = extraEnv ? { ...process.env, ...extraEnv } : process.env
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env })
    let stdout = "", stderr = ""
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (d) => { stdout += d })
    child.stderr.on("data", (d) => { stderr += d })
    child.on("error", (e) => resolve({ status: null, signal: null, error: e, stdout, stderr }))
    child.on("close", (status, signal) => resolve({ status, signal, stdout, stderr }))
  })
}

// ---- stdio ---------------------------------------------------------------
{
  const client = await McpClient.connect({
    command: process.execPath,
    args: [join(here, "fixtures", "mcp-stdio-server.mjs")],
    timeoutMs: 5000,
  })
  assert.equal(client.server.serverInfo.name, "mock-mcp")
  const tools = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name), ["echo"])
  const resources = await client.listResources()
  assert.equal(resources.length, 3, "pagination must follow nextCursor")
  assert.deepEqual(resources.map((r) => r.uri), ["mem://one", "mem://two", "mem://three"])
  const text = await client.readResource("mem://one")
  assert.equal(resourceText(text), "hello mem://one")
  const blob = await client.readResource("mem://two")
  assert.equal(resourceBytes(blob).toString(), "blob-bytes")
  const called = await client.callTool("echo", { value: "hi" })
  assert.equal(called.content[0].text, "called echo")
  await client.close()
  ok("stdio MCP: initialize, tools, paginated resources, read, call, close")

  const cli = await runAsync(process.execPath, [
    join(here, "..", "pet.mjs"), "mcp", "list", "--command",
    `${process.execPath} ${join(here, "fixtures", "mcp-stdio-server.mjs")}`,
  ])
  assert.equal(cli.status, 0, cli.stderr || cli.stdout)
  assert.match(cli.stdout, /mock-mcp/)
  assert.match(cli.stdout, /echo/)
  assert.match(cli.stdout, /mem:\/\/one/)
  ok("pet mcp list prints server, tools and paginated resources")
}

// ---- streamable HTTP -----------------------------------------------------
{
  const seen = []
  const server = createServer(async (req, res) => {
    const body = await readBody(req)
    let msg
    try { msg = JSON.parse(body) } catch {
      res.writeHead(400); res.end("bad json"); return
    }
    if (msg.id === undefined) {
      res.writeHead(202); res.end(); return
    }
    if (req.url === "/sse" && msg.method === "resources/list") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "mcp-session-id": "sess-sse",
      })
      res.flushHeaders()
      res.write(": keepalive\n\n")
      res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { resources: [{ uri: "mem://sse", name: "sse" }] } })}\n\n`)
      const timer = setTimeout(() => { try { res.end() } catch {} }, 3000)
      res.on("close", () => clearTimeout(timer))
      return
    }
    seen.push({ method: msg.method, session: req.headers["mcp-session-id"] || null })
    let result
    if (msg.method === "initialize") {
      res.setHeader("mcp-session-id", "sess-1")
      result = { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "http-mock", version: "1" } }
    } else if (msg.method === "tools/list") {
      result = { tools: [{ name: "fetch" }] }
    } else if (msg.method === "resources/list") {
      result = { resources: [{ uri: "mem://http", name: "http" }] }
    } else if (msg.method === "resources/read") {
      result = { contents: [{ uri: msg.params.uri, mimeType: "text/plain", text: "http body" }] }
    } else {
      result = {}
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }))
  })
  const port = await listen(server)
  const client = await McpClient.connect({ url: `http://127.0.0.1:${port}/mcp`, timeoutMs: 5000 })
  assert.equal(client.server.serverInfo.name, "http-mock")
  assert.equal(client.transport.sessionId, "sess-1")
  const tools = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name), ["fetch"])
  const resources = await client.listResources()
  assert.equal(resources[0].uri, "mem://http")
  const read = await client.readResource("mem://http")
  assert.equal(resourceText(read), "http body")
  assert.equal(seen.find((s) => s.method === "resources/list").session, "sess-1")
  await client.close()
  ok("HTTP MCP: session id, tools, resources and read")

  const sse = await McpClient.connect({ url: `http://127.0.0.1:${port}/sse`, timeoutMs: 5000 })
  const t0 = performance.now()
  const sseResources = await sse.listResources()
  const elapsed = performance.now() - t0
  assert.equal(sseResources[0].uri, "mem://sse")
  assert.ok(elapsed < 1000, `SSE response should stop after the matching event, took ${elapsed.toFixed(0)}ms`)
  await sse.close()

  const pullDir = mkdtempSync(join(tmpdir(), "agentpet-pull-"))
  try {
    const pulled = await runAsync(process.execPath, [
      join(here, "..", "scripts", "mcp-pull.mjs"),
      "--url", `http://127.0.0.1:${port}/mcp`, "--match", "http", "--out", pullDir,
    ])
    assert.equal(pulled.status, 0, pulled.stderr || pulled.stdout || String(pulled.error))
    assert.equal(readFileSync(join(pullDir, "http"), "utf8"), "http body")

    // Same pull with no flags: the URL comes from the environment.
    const envPullDir = join(pullDir, "env")
    const envPulled = await runAsync(process.execPath, [
      join(here, "..", "scripts", "mcp-pull.mjs"), "--out", envPullDir,
    ], { AGENTPET_MCP_URL: `http://127.0.0.1:${port}/mcp` })
    assert.equal(envPulled.status, 0, envPulled.stderr || envPulled.stdout || String(envPulled.error))
    assert.equal(readFileSync(join(envPullDir, "http"), "utf8"), "http body")

    const noTarget = await runAsync(process.execPath, [
      join(here, "..", "scripts", "mcp-pull.mjs"), "--dry-run", "--out", envPullDir,
    ], { AGENTPET_MCP_URL: "", AGENTPET_MCP_COMMAND: "" })
    assert.equal(noTarget.status, 2)
    assert.match(noTarget.stderr, /usage:/)
  } finally {
    rmSync(pullDir, { recursive: true, force: true })
  }
  await new Promise((resolve) => server.close(resolve))
  ok("HTTP MCP: SSE stops at the event; mcp-pull writes a selected resource")
}

// ---- SSE parser ----------------------------------------------------------
{
  const text = [
    ": comment",
    "event: message",
    "data: {\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"ok\":true}}",
    "",
    "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}",
    "",
  ].join("\n")
  const msgs = parseSseMessages(text)
  assert.equal(msgs.length, 2)
  assert.equal(msgs[0].id, 7)
  assert.equal(msgs[1].method, "notifications/progress")
  ok("SSE parser handles comments, events and multiple data blocks")
}

console.log(`\nMCP PASS — ${checks} checks`)
