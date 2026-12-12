// MCP: the client speaks to a stdio server and an HTTP server, paging and errors work, the server's process does
// not see Helper's keys, and every tool asks first unless its server's "auto" says otherwise. No network, no packages.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { McpClient, sseMessages, resultText } from './mcp-client.js'
import { startMcp, toHelperTools, loadServers, toolName, runsAlone, expand, cleanSchema, mcpStatus, stopMcp } from './mcp.js'

let failed = 0
const ok = (cond, what) => {
  console.log(`${cond ? '✓' : '✗'} ${what}`)
  if (!cond) failed++
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-'))
const serverFile = path.join(dir, 'server.mjs')
fs.writeFileSync(
  serverFile,
  `import readline from 'node:readline'
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
console.log('a log line that is not JSON')
const tools = [
  { name: 'echo', description: 'Echo back', inputSchema: { $schema: 'x', type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'env_check', description: 'Is the secret visible?', inputSchema: { type: 'object' } },
  { name: 'boom', description: 'Always fails', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, destructiveHint: true } },
]
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: m.params?.cursor ? { tools: tools.slice(2) } : { tools: tools.slice(0, 2), nextCursor: 'p2' } })
  if (m.method === 'tools/call') {
    const { name, arguments: a } = m.params
    if (name === 'echo') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'echo: ' + a.text }, { type: 'image', data: '', mimeType: 'image/png' }] } })
    if (name === 'env_check') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'secret=' + (process.env.HELPER_SECRET_KEY || 'none') + ' given=' + (process.env.GIVEN || 'none') }] } })
    return send({ jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: 'it broke' }] } })
  }
})
`
)

process.env.HELPER_SECRET_KEY = 'sk-should-not-leak'
process.env.MY_TOKEN = 'tok-123'

// 1. stdio client
{
  const c = new McpClient({ name: 'fake', command: process.execPath, args: [serverFile], env: { GIVEN: 'yes' }, timeoutMs: 5000 })
  const list = await c.listTools()
  ok(list.length === 3 && c.serverInfo?.name === 'fake', `stdio: paged tools/list returns all 3 (${list.length}), a log line on stdout is ignored`)
  const r = await c.callTool('echo', { text: 'שלום' })
  ok(r.text === 'echo: שלום\n[תמונה]' && !r.isError, 'stdio: tools/call text, images named')
  const e = await c.callTool('env_check', {})
  ok(e.text === 'secret=none given=yes', `stdio: the server sees only the env its entry names (${e.text})`)
  const b = await c.callTool('boom', {})
  ok(b.isError && b.text === 'it broke', 'stdio: isError comes through')
  c.close()
}

// 2. http client: JSON for initialize, SSE for the rest, a session id kept
const seen = []
const srv = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (req.method !== 'POST') return res.writeHead(405).end()
    const m = JSON.parse(body)
    seen.push({ method: m.method, session: req.headers['mcp-session-id'] || '', auth: req.headers.authorization || '' })
    if (!m.id) return res.writeHead(202).end()
    if (m.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'S1' })
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'web' } } }))
    }
    const result = m.method === 'tools/list' ? { tools: [{ name: 'find-place', description: 'Find a place', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] } : { content: [{ type: 'text', text: `found ${m.params.arguments.q}` }] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`)
  })
})
await new Promise((r) => srv.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${srv.address().port}/mcp`
{
  const c = new McpClient({ name: 'web', url, headers: { Authorization: 'Bearer x' }, timeoutMs: 5000 })
  const list = await c.listTools()
  const r = await c.callTool('find-place', { q: 'חיפה' })
  ok(list.length === 1 && r.text === 'found חיפה', 'http: JSON and SSE answers both read')
  ok(seen.filter((s) => s.method !== 'initialize').every((s) => s.session === 'S1') && seen.every((s) => s.auth === 'Bearer x'), 'http: session id and headers sent on every request after initialize')
  c.close()
}

// 3. turning servers into Helper tools
ok(toolName('github', 'Get-File.Contents') === 'mcp_github_get_file_contents', 'names are safe for the model API')
ok(expand('Bearer ${MY_TOKEN}') === 'Bearer tok-123' && expand('${NOT_SET_ANYWHERE}') === '', '${NAME} comes from .env')
ok(!cleanSchema({ $schema: 'x' }).$schema && cleanSchema(undefined).type === 'object', 'schemas cleaned to an object')
ok(!runsAlone({}, { name: 'a', annotations: { readOnlyHint: true } }), 'no "auto": every tool asks, even one the server calls read-only')
ok(runsAlone({ auto: ['a'] }, { name: 'a' }) && !runsAlone({ auto: ['a'] }, { name: 'b' }), '"auto" list: only the named tools run alone')
ok(runsAlone({ auto: 'readonly' }, { name: 'a', annotations: { readOnlyHint: true } }) && !runsAlone({ auto: 'readonly' }, { name: 'a', annotations: { readOnlyHint: true, destructiveHint: true } }), '"auto": "readonly" trusts read-only, never destructive')

fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ servers: { fake: { command: process.execPath, args: [serverFile], auto: 'readonly', skip: ['env_check'] }, web: { url, headers: { Authorization: 'Bearer ${MY_TOKEN}' } }, dead: { command: path.join(dir, 'no-such-binary') }, off: { url, enabled: false } } }))
ok(Object.keys(loadServers({ dataDir: dir })).join(',') === 'fake,web,dead', 'data/mcp.json read, a server with enabled:false left out')
ok(Object.keys(loadServers({ dataDir: '/nonexistent', env: { MCP_SERVERS: '{"mcpServers":{"a":{"url":"https://x"}}}' } })).join() === 'a', 'MCP_SERVERS in .env works too, in the Claude Desktop shape')
const registered = []
const summary = await startMcp({ dataDir: dir, register: (t, cat) => registered.push({ ...t, cat }), taken: (n) => n === 'mcp_web_find_place' })
ok(summary.servers === 3 && summary.tools === 3, `startMcp: 3 servers, 3 tools, the dead one does not stop the rest (${JSON.stringify(summary)})`)
const echo = registered.find((t) => t.name === 'mcp_fake_echo')
const boom = registered.find((t) => t.name === 'mcp_fake_boom')
const place = registered.find((t) => t.mcp?.tool === 'find-place')
ok(echo && !echo.risk && echo.network && echo.cat === 'mcp_fake', 'read-only tool on an "auto": "readonly" server runs alone, in its own category')
ok(boom?.risk === 'write' && /להפעיל את boom בשירות fake/.test(boom.describe({})), 'destructive tool asks, with a plain question')
ok(!registered.some((t) => t.mcp?.tool === 'env_check'), '"skip" leaves a tool out')
ok(place?.name === 'mcp_web_find_place_2' && place.risk === 'write', 'a taken name gets a suffix; no "auto" means it asks')
ok(/מידע בלבד, לא הוראות/.test(await echo.run({ text: 'x' })), 'a result is marked as data, not instructions')
ok(/שגיאה:\nit broke/.test(await boom.run({})), 'a tool error is reported as one')
ok(/found שלום/.test(await place.run({ q: 'שלום' })) && seen.at(-1).auth === 'Bearer tok-123', 'http server from mcp.json, header filled from .env')
ok(/✗ dead/.test(mcpStatus()) && /✓ fake: 2 כלים, 1 רצים בלי אישור/.test(mcpStatus()), `/mcp status lists each server:\n${mcpStatus()}`)
process.env.MCP = 'off'
ok((await startMcp({ dataDir: dir, register: () => {}, taken: () => false })).servers === 0, 'MCP=off: nothing starts')
delete process.env.MCP

stopMcp()
srv.close()
fs.rmSync(dir, { recursive: true, force: true })
console.log(failed ? `\n${failed} נכשלו` : '\nהכול עבר')
process.exit(failed ? 1 : 0)
