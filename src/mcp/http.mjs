/**
 * MCP Streamable HTTP transport.
 *
 * One POST per JSON-RPC message. Servers answer either with a plain JSON body
 * or with a text/event-stream carrying JSON-RPC messages; both are accepted.
 * Session state lives in the `Mcp-Session-Id` response header and is echoed on
 * every later request. No SDK, no dependencies.
 */

const MAX_ERROR_BODY = 300

function shortBody(text) {
  const s = String(text || "").replace(/\s+/g, " ").trim()
  return s.length > MAX_ERROR_BODY ? `${s.slice(0, MAX_ERROR_BODY)}…` : s
}

function parseJson(text) {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Split an SSE body into JSON-RPC messages (data: lines, blank-line events). */
export function parseSseMessages(text) {
  const out = []
  let data = []
  const flush = () => {
    if (data.length === 0) return
    const payload = data.join("\n")
    data = []
    if (payload === "[DONE]") return
    const msg = parseJson(payload)
    if (msg) out.push(msg)
  }
  for (const line of String(text || "").split(/\r?\n/)) {
    if (line === "") {
      flush()
      continue
    }
    if (line.startsWith(":")) continue
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
  }
  flush()
  return out
}

/** Parse one SSE event block into JSON-RPC messages. */
function parseSseEvent(block) {
  const data = []
  for (const line of String(block).split(/\r?\n/)) {
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
  }
  if (data.length === 0) return []
  const payload = data.join("\n")
  if (payload === "[DONE]") return []
  const msg = parseJson(payload)
  return msg ? [msg] : []
}

/**
 * Read an SSE body until the response with `id` arrives, then cancel the
 * stream. Real MCP servers keep the event stream open; reading `res.text()`
 * would wait forever for a connection the server has no reason to close.
 */
async function readSseResult(res, id) {
  if (!res.body) {
    const msgs = parseSseMessages(await res.text())
    return msgs.find((m) => m.id === id) || msgs[msgs.length - 1] || null
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let last = null
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n")
      let split
      while ((split = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        for (const msg of parseSseEvent(block)) {
          if (msg.id === id) return msg
          last = msg
        }
      }
    }
    for (const msg of parseSseEvent(buffer)) {
      if (msg.id === id) return msg
      last = msg
    }
    return last
  } finally {
    try { await reader.cancel() } catch {}
  }
}

export class HttpTransport {
  #url
  #headers
  #timeoutMs
  #nextId = 1
  #controller = null
  #closed = false

  constructor({ url, headers = {}, timeoutMs = 15000 } = {}) {
    if (!url) throw new Error("McpHttp: url is required")
    this.#url = url
    this.#headers = { ...headers }
    this.#timeoutMs = timeoutMs
    this.sessionId = null
  }

  #headersFor() {
    const h = { ...this.#headers }
    h["content-type"] = "application/json"
    h["accept"] = "application/json, text/event-stream"
    if (this.sessionId) h["mcp-session-id"] = this.sessionId
    return h
  }

  #captureSession(res) {
    const id = res.headers.get("mcp-session-id")
    if (id) this.sessionId = id
  }

  #abortController(timeoutMs) {
    const controller = new AbortController()
    this.#controller = controller
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error("timeout"))
    }, Math.max(1, Number(timeoutMs) || this.#timeoutMs))
    return {
      controller,
      done: () => {
        clearTimeout(timer)
        if (this.#controller === controller) this.#controller = null
      },
      timedOut: () => timedOut,
    }
  }

  async request(method, params, { timeoutMs } = {}) {
    if (this.#closed) throw new Error("MCP HTTP transport is closed")
    const id = this.#nextId++
    const body = { jsonrpc: "2.0", id, method }
    if (params !== undefined) body.params = params
    const gate = this.#abortController(timeoutMs)
    try {
      const res = await fetch(this.#url, {
        method: "POST",
        headers: this.#headersFor(),
        body: JSON.stringify(body),
        signal: gate.controller.signal,
      })
      this.#captureSession(res)
      if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${shortBody(await res.text())}`)

      const type = String(res.headers.get("content-type") || "").toLowerCase()
      let msg
      if (type.includes("text/event-stream")) {
        msg = await readSseResult(res, id)
      } else {
        msg = parseJson(await res.text())
      }

      if (!msg) throw new Error(`MCP HTTP ${method}: empty response`)
      if (msg.error) {
        const detail = msg.error.message || JSON.stringify(msg.error)
        throw new Error(`MCP ${method}: ${detail}`)
      }
      return msg.result
    } catch (e) {
      if (this.#closed) throw new Error("MCP HTTP transport is closed")
      if (gate.timedOut()) throw new Error(`MCP HTTP ${method} timed out`)
      throw e
    } finally {
      gate.done()
    }
  }

  async notify(method, params) {
    if (this.#closed) throw new Error("MCP HTTP transport is closed")
    const body = { jsonrpc: "2.0", method }
    if (params !== undefined) body.params = params
    const gate = this.#abortController()
    try {
      const res = await fetch(this.#url, {
        method: "POST",
        headers: this.#headersFor(),
        body: JSON.stringify(body),
        signal: gate.controller.signal,
      })
      this.#captureSession(res)
      if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${shortBody(await res.text())}`)
      await res.text() // drain so the socket can be reused
    } catch (e) {
      if (this.#closed) throw new Error("MCP HTTP transport is closed")
      if (gate.timedOut()) throw new Error(`MCP HTTP ${method} timed out`)
      throw e
    } finally {
      gate.done()
    }
  }

  async close() {
    this.#closed = true
    if (this.#controller) this.#controller.abort(new Error("MCP HTTP transport closed"))
    this.#controller = null
  }
}
