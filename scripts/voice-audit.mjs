// Counts how often Helper's real replies fall into the robotic buckets of src/voice-quality.js, over the
// conversation history kept in data/state.json. Prints numbers only: no message text, names or groups ever leave
// this script, so its output is safe to paste into a report. Read-only; it never writes to the data folder.
//   node scripts/voice-audit.mjs [path/to/state.json ...]
// With several files (for example backups from different days), the counts are added up; duplicate messages are
// counted once.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { auditHistory, BUCKETS } from '../src/voice-quality.js'

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const files = process.argv.slice(2).length ? process.argv.slice(2) : [path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'state.json')]

const seen = new Set()
const history = []
for (const f of files) {
  let s
  try {
    s = JSON.parse(fs.readFileSync(f, 'utf8'))
  } catch (e) {
    console.log(`skip ${path.basename(f)}: ${e.code || 'not readable'}`)
    continue
  }
  for (const m of s.history || []) {
    const id = crypto.createHash('sha256').update(`${m.role}\0${JSON.stringify(m.content)}`).digest('hex')
    // A repeated user message still sets the request for the reply after it; a repeated reply is counted once.
    if (m.role === 'assistant' && seen.has(id)) continue
    seen.add(id)
    history.push(m)
  }
}

const { replies, flagged, counts } = auditHistory(history)
console.log(`replies checked: ${replies}, with at least one robotic sign: ${flagged}${replies ? ` (${Math.round((flagged / replies) * 100)}%)` : ''}`)
for (const [k, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(4)}  ${k.padEnd(13)} ${BUCKETS[k]}`)
