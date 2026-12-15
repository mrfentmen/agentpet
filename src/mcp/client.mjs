/**
 * Minimal MCP client used by `pet mcp list` and scripts/mcp-pull.mjs.
 *
 * It speaks JSON-RPC 2.0, initializes once, then exposes the four calls the
 * asset workflow needs: tools/list, resources/list, resources/read and
 * tools/call. The transports are independent so the same client works against
 * a local stdio server and a hosted HTTP endpoint.
 */

import { StdioTransport } from "./stdio.mjs"
import { HttpTransport } from "./http.mjs"

export class McpClient {
  constructor(transport, { name = "agentpet", version = "0.1.0" } = {}) {
    this.transport = transport
    this.name = name
    this.version = version
    this.server = null
    this.initialized = false
  }

  static async connect(opts = {}) {
    let transport
    if (opts.url) transport = new HttpTransport(opts)
    else if (opts.command) transport = new StdioTransport(opts)
    else throw new Error("MCP: pass either { url } or { command }")
    const client = new McpClient(transport)
    await client.initialize()
    return client
  }

  async initialize() {
    const result = await this.transport.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: this.name, version: this.version },
    })
    this.server = result || null
    await this.transport.notify("notifications/initialized")
    this.initialized = true
    return result
  }

  async listTools() {
    const result = await this.transport.request("tools/list", {})
    return result && Array.isArray(result.tools) ? result.tools : []
  }

  async listResources() {
    const all = []
    let cursor
    for (let i = 0; i < 100; i++) {
      const params = cursor ? { cursor } : {}
      const result = await this.transport.request("resources/list", params)
      for (const r of (result && result.resources) || []) all.push(r)
      cursor = result && result.nextCursor
      if (!cursor) break
    }
    return all
  }

  async readResource(uri) {
    const result = await this.transport.request("resources/read", { uri })
    return result && Array.isArray(result.contents) ? result.contents : []
  }

  async callTool(name, args = {}) {
    const result = await this.transport.request("tools/call", { name, arguments: args })
    return result
  }

  async close() {
    await this.transport.close()
  }
}

/** Pick a textual body from a resources/read result. */
export function resourceText(contents) {
  for (const item of contents || []) {
    if (typeof item.text === "string") return item.text
  }
  for (const item of contents || []) {
    if (typeof item.blob === "string") return Buffer.from(item.blob, "base64").toString("utf8")
  }
  return ""
}

/** Decode a binary resource body (blob) or a data URI text body. */
export function resourceBytes(contents) {
  for (const item of contents || []) {
    if (typeof item.blob === "string") return Buffer.from(item.blob, "base64")
    if (typeof item.text === "string" && item.text.startsWith("data:")) {
      const m = /^data:[^,]*;base64,(.*)$/s.exec(item.text)
      if (m) return Buffer.from(m[1], "base64")
    }
  }
  return null
}
