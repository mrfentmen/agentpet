#!/usr/bin/env node
/** Minimal MCP stdio server for tests. Newline-delimited JSON-RPC only. */

import { createInterface } from "node:readline"

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n")

rl.on("line", (line) => {
  const text = line.trim()
  if (!text) return
  let msg
  try { msg = JSON.parse(text) } catch { return }
  if (msg.id === undefined) return // notification

  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: {
      protocolVersion: "2025-06-18",
      capabilities: { resources: {}, tools: {} },
      serverInfo: { name: "mock-mcp", version: "1.0.0" },
    } })
  } else if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "echo text" }] } })
  } else if (msg.method === "resources/list") {
    const cursor = msg.params && msg.params.cursor
    if (!cursor) {
      send({ jsonrpc: "2.0", id: msg.id, result: {
        resources: [{ uri: "mem://one", name: "one", mimeType: "text/plain" }],
        nextCursor: "page2",
      } })
    } else {
      send({ jsonrpc: "2.0", id: msg.id, result: {
        resources: [
          { uri: "mem://two", name: "two", mimeType: "application/octet-stream" },
          { uri: "mem://three", name: "three", mimeType: "application/octet-stream" },
        ],
      } })
    }
  } else if (msg.method === "resources/read") {
    const uri = msg.params && msg.params.uri
    if (uri === "mem://two") {
      send({ jsonrpc: "2.0", id: msg.id, result: {
        contents: [{ uri, mimeType: "application/octet-stream", blob: Buffer.from("blob-bytes").toString("base64") }],
      } })
    } else {
      send({ jsonrpc: "2.0", id: msg.id, result: {
        contents: [{ uri, mimeType: "text/plain", text: `hello ${uri}` }],
      } })
    }
  } else if (msg.method === "tools/call") {
    send({ jsonrpc: "2.0", id: msg.id, result: {
      content: [{ type: "text", text: `called ${msg.params && msg.params.name}` }],
    } })
  } else {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unknown ${msg.method}` } })
  }
})
