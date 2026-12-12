// A small MCP client (Model Context Protocol), with no packages: Helper can plug in ready-made MCP servers the way
// Claude does (GitHub, Notion, Zapier, databases, maps...). Two ways to reach a server:
//  - stdio: Helper starts the server as a child process and talks JSON-RPC over its stdin/stdout, one JSON per line;
//  - http ("Streamable HTTP"): POST JSON-RPC to the server's URL; the answer is JSON or a short SSE stream.
// Only what Helper needs: initialize, tools/list (with paging) and tools/call. No sampling, no resources, no prompts.
// src/mcp.js decides which servers run and turns their tools into Helper tools.
import { spawn } from 'node:child_process'

export const PROTOCOL = '2025-06-18'
const CLIENT = { name: 'helper', version: '1.0' }

export class McpClient {
  // { name, command, args, env, cwd } for stdio, or { name, url, headers } for http. timeoutMs per request.
  constructor(opts) {
    this.opts = { timeoutMs: 60000, ...opts }
    this.name = opts.name
    this.nextId = 1
    this.pending = new Map()
    this.sessionId = ''
    this.proc = null
    this.ready = null
    this.serverInfo = null
  }

  get kind() {
    return this.opts.url ? 'http' : 'stdio'
  }

  connect() {
    this.ready ??= this.#connect().catch((e) => {
      this.ready = null
      this.close()
      throw e
    })
    return this.ready
  }

  async #connect() {
    if (this.kind === 'stdio') this.#startProcess()
    const init = await this.#request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT })
    this.serverInfo = init?.serverInfo || null
    await this.#notify('notifications/initialized')
    return init
  }

  async listTools() {
    await this.connect()
    const all = []
    let cursor
    for (let page = 0; page < 20; page++) {
      const res = await this.#request('tools/list', cursor ? { cursor } : {})
      all.push(...(res?.tools || []))
      cursor = res?.nextCursor
      if (!cursor) break
    }
    return all
  }

  // Returns { text, isError }. Text parts are joined; anything else is named, not dropped silently.
  async callTool(name, args = {}) {
    await this.connect()
    const res = await this.#request('tools/call', { name, arguments: args })
    return { text: resultText(res), isError: res?.isError === true }
  }

  close() {
    for (const p of this.pending.values()) p.reject(new Error(`MCP ${this.name}: החיבור נסגר`))
    this.pending.clear()
    if (this.proc) {
      try {
        this.proc.kill()
      } catch {}
      this.proc = null
    }
    if (this.kind === 'http' && this.sessionId) {
      // Polite end of the session; a server that does not support it answers 405, which is fine.
      fetch(this.opts.url, { method: 'DELETE', headers: { ...this.opts.headers, 'Mcp-Session-Id': this.sessionId } }).catch(() => {})
    }
    this.sessionId = ''
    this.ready = null
  }

  // ── stdio ────────────────────────────────────────────────────────────────────

  #startProcess() {
    const { command, args = [], env = {}, cwd } = this.opts
    // The server gets only what it needs to run plus what its own entry names. Helper's keys stay with Helper.
    const base = Object.fromEntries(['PATH', 'HOME', 'LANG', 'TZ', 'NODE_PATH', 'SYSTEMROOT', 'APPDATA', 'TEMP', 'TMP'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]))
    const proc = spawn(command, args, { env: { ...base, ...env }, cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' })
    this.proc = proc
    let buf = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (line) this.#onMessage(line)
      }
    })
    let err = ''
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (c) => {
      err = (err + c).slice(-2000)
    })
    const fail = (why) => {
      for (const p of this.pending.values()) p.reject(new Error(`MCP ${this.name}: ${why}${err ? ` (${err.trim().split('\n').at(-1).slice(0, 200)})` : ''}`))
      this.pending.clear()
      this.proc = null
      this.ready = null
    }
    proc.on('error', (e) => fail(`לא הצלחתי להפעיל את ${command}: ${e.message}`))
    proc.on('exit', (code) => fail(`השרת נסגר (קוד ${code})`))
  }

  #onMessage(line) {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return // a log line on stdout: not ours
    }
    for (const m of Array.isArray(msg) ? msg : [msg]) this.#handle(m)
  }

  #handle(m) {
    if (m && m.id !== undefined && this.pending.has(m.id) && (m.result !== undefined || m.error)) {
      const p = this.pending.get(m.id)
      this.pending.delete(m.id)
      if (m.error) p.reject(new Error(`MCP ${this.name}: ${m.error.message || 'שגיאה'}`))
      else p.resolve(m.result)
      return
    }
    // A request from the server (ping, roots/list...): answer ping, refuse the rest, so it does not hang waiting.
    if (m && m.method && m.id !== undefined) {
      const reply = m.method === 'ping' ? { jsonrpc: '2.0', id: m.id, result: {} } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported' } }
      if (this.kind === 'stdio') this.proc?.stdin.write(`${JSON.stringify(reply)}\n`)
    }
  }

  // ── both ─────────────────────────────────────────────────────────────────────

  async #request(method, params) {
    const id = this.nextId++
    const body = { jsonrpc: '2.0', id, method, params }
    if (this.kind === 'http') return this.#post(body, id)
    if (!this.proc) throw new Error(`MCP ${this.name}: השרת לא רץ`)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP ${this.name}: אין תשובה ל-${method} אחרי ${Math.round(this.opts.timeoutMs / 1000)} שניות`))
      }, this.opts.timeoutMs)
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      })
      this.proc.stdin.write(`${JSON.stringify(body)}\n`)
    })
  }

  async #notify(method, params) {
    const body = { jsonrpc: '2.0', method, ...(params ? { params } : {}) }
    if (this.kind === 'http') return this.#post(body, null)
    this.proc?.stdin.write(`${JSON.stringify(body)}\n`)
  }

  async #post(body, id) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL,
      ...this.opts.headers,
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
    }
    const res = await fetch(this.opts.url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.opts.timeoutMs) })
    const sid = res.headers.get('mcp-session-id')
    if (sid) this.sessionId = sid
    if (id === null) return null // a notification: 202 and no body
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 200)
      if (res.status === 404 && this.sessionId) this.sessionId = '' // the server dropped the session: reconnect next time
      throw new Error(`MCP ${this.name}: HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (צריך מפתח או התחברות לשרת הזה)' : ''}${text ? `: ${text}` : ''}`)
    }
    const type = res.headers.get('content-type') || ''
    const raw = await res.text()
    const messages = type.includes('text/event-stream') ? sseMessages(raw) : [JSON.parse(raw)]
    for (const m of messages.flat()) {
      if (m?.id === id) {
        if (m.error) throw new Error(`MCP ${this.name}: ${m.error.message || 'שגיאה'}`)
        return m.result
      }
    }
    throw new Error(`MCP ${this.name}: לא הגיעה תשובה`)
  }
}

// The data lines of an SSE stream, each parsed as JSON.
export function sseMessages(raw) {
  const out = []
  for (const event of String(raw).split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n')
    if (!data) continue
    try {
      out.push(JSON.parse(data))
    } catch {}
  }
  return out
}

export function resultText(res) {
  const parts = (res?.content || []).map((c) => {
    if (c.type === 'text') return c.text
    if (c.type === 'resource') return c.resource?.text ?? `[קובץ: ${c.resource?.uri || ''}]`
    if (c.type === 'resource_link') return `[קישור: ${c.name || ''} ${c.uri || ''}]`
    if (c.type === 'image') return '[תמונה]'
    if (c.type === 'audio') return '[קובץ קול]'
    return `[${c.type}]`
  })
  if (!parts.length && res?.structuredContent) parts.push(JSON.stringify(res.structuredContent))
  return parts.join('\n').trim()
}
