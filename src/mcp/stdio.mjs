/**
 * MCP stdio transport — newline-delimited JSON-RPC 2.0 over a child process.
 *
 * MCP's stdio transport is deliberately boring: one JSON object per line on
 * stdin/stdout. A server is allowed to log to stdout, so non-JSON lines are
 * ignored unless they are a response to one of our ids. stderr is kept as a
 * bounded tail so a failed initialize can explain itself without flooding the
 * caller.
 */

import { spawn } from "node:child_process"

const MAX_STDERR = 8 * 1024

export class StdioTransport {
  constructor({ command, args = [], env = process.env, cwd = process.cwd(), timeoutMs = 15000 } = {}) {
    if (!command) throw new Error("StdioTransport: command is required")
    this.command = command
    this.args = args
    this.cwd = cwd
    this.timeoutMs = timeoutMs
    this._nextId = 0
    this._pending = new Map()
    this._stderr = ""
    this._closed = false
    this._child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    })
    this._stdout = ""
    this._child.stdout.setEncoding("utf8")
    this._child.stderr.setEncoding("utf8")
    this._child.stdout.on("data", (chunk) => this._onStdout(chunk))
    this._child.stderr.on("data", (chunk) => {
      this._stderr = (this._stderr + chunk).slice(-MAX_STDERR)
    })
    this._child.on("error", (err) => this._failAll(err))
    this._child.on("exit", (code, signal) => {
      if (!this._closed) {
        this._failAll(new Error(`MCP stdio server exited (code ${code ?? "null"}, signal ${signal ?? "none"})${this._stderr ? `: ${this._stderr.trim().slice(-500)}` : ""}`))
      }
    })
  }

  get stderr() {
    return this._stderr
  }

  _onStdout(chunk) {
    this._stdout += chunk
    let nl
    while ((nl = this._stdout.indexOf("\n")) >= 0) {
      const line = this._stdout.slice(0, nl).trim()
      this._stdout = this._stdout.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue // server log line, not protocol
      }
      if (!msg || typeof msg.id !== "number") continue
      const pending = this._pending.get(msg.id)
      if (!pending) continue
      this._pending.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.error) {
        const err = new Error(msg.error.message || "MCP request failed")
        err.code = msg.error.code
        err.data = msg.error.data
        pending.reject(err)
      } else {
        pending.resolve(msg.result)
      }
    }
    // A pathological line with no newline must not grow forever.
    if (this._stdout.length > 1_000_000) this._stdout = ""
  }

  _failAll(err) {
    for (const [, pending] of this._pending) {
      clearTimeout(pending.timer)
      pending.reject(err)
    }
    this._pending.clear()
  }

  _send(msg) {
    if (this._closed) return Promise.reject(new Error("MCP stdio transport is closed"))
    if (!this._child.stdin.writable) return Promise.reject(new Error("MCP stdio server stdin is closed"))
    return new Promise((resolve, reject) => {
      this._child.stdin.write(JSON.stringify(msg) + "\n", "utf8", (err) => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  async request(method, params, { timeoutMs } = {}) {
    if (this._closed) throw new Error("MCP stdio transport is closed")
    const id = ++this._nextId
    const wait = Number.isFinite(timeoutMs) ? timeoutMs : this.timeoutMs
    const msg = { jsonrpc: "2.0", id, method }
    if (params !== undefined) msg.params = params
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this._pending.has(id)) return
        this._pending.delete(id)
        reject(new Error(`MCP request timed out after ${wait}ms: ${method}`))
      }, wait)
      this._pending.set(id, { resolve, reject, timer })
    })
    try {
      await this._send(msg)
    } catch (err) {
      const pending = this._pending.get(id)
      if (pending) clearTimeout(pending.timer)
      this._pending.delete(id)
      throw err
    }
    return promise
  }

  async notify(method, params) {
    const msg = { jsonrpc: "2.0", method }
    if (params !== undefined) msg.params = params
    await this._send(msg)
  }

  async close() {
    if (this._closed) return
    this._closed = true
    this._failAll(new Error("MCP stdio transport closed"))
    try { this._child.stdin.end() } catch {}
    if (!this._child.killed) {
      try { this._child.kill() } catch {}
    }
  }
}
