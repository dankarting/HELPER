// Where the task journal (src/task-journal.js) is kept: SQLite (node:sqlite, built into the Node the server runs),
// in data/tasks.db, one row per task. Before this the journal lived inside state.json, so every step of every task
// rewrote the whole state file, and a crash between two writes could lose the step that mattered. A row per task is
// written on its own, and the database survives a restart, so a task cut by a restart can be read back and resumed.
// Without node:sqlite (an older Node), the journal stays in state.json as before: same API, nothing else changes.
// TASK_STORE=json forces that.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DATA_DIR } from './config.js'
import { state, save } from './store.js'

export const DB_FILE = path.join(DATA_DIR, 'tasks.db')
const require = createRequire(import.meta.url)

let db = null
let tried = false
function open() {
  if (tried) return db
  tried = true
  if (String(process.env.TASK_STORE || '').toLowerCase() === 'json') return null
  try {
    const { DatabaseSync } = require('node:sqlite')
    db = new DatabaseSync(DB_FILE)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;')
    db.exec('CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL)')
    db.exec('CREATE INDEX IF NOT EXISTS tasks_status ON tasks (status, updated)')
  } catch (e) {
    console.log(`[task-store] SQLite not available (${e.message}); the journal stays in state.json`)
    db = null
  }
  return db
}

export const storeKind = () => (open() ? 'sqlite' : 'json')

// All tasks, oldest first, at most `limit`. Tasks that were in state.json (before SQLite) move into the database once.
export function loadTasks(limit = 60) {
  const d = open()
  if (!d) return (state.journal ??= { tasks: [] }).tasks
  const old = state.journal?.tasks
  if (old?.length) {
    for (const t of old) putTask(t)
    delete state.journal
    save()
  }
  // A restored backup brings tasks.json (exportTasks): taken in once, the newer row of each id wins.
  const restored = path.join(DATA_DIR, 'tasks.json')
  if (fs.existsSync(restored)) {
    try {
      const have = new Map(d.prepare('SELECT id, updated FROM tasks').all().map((r) => [r.id, r.updated]))
      for (const t of JSON.parse(fs.readFileSync(restored, 'utf8'))) if (t?.id && (t.updated || 0) > (have.get(t.id) || 0)) putTask(t)
      fs.renameSync(restored, `${restored}.imported`)
    } catch (e) {
      console.log(`[task-store] tasks.json not read: ${e.message}`)
    }
  }
  const rows = d.prepare('SELECT body FROM tasks ORDER BY updated DESC LIMIT ?').all(limit)
  return rows.map((r) => JSON.parse(r.body)).reverse()
}

// For the Drive backup (src/backup.js): every task as JSON, read straight from the database.
export function exportTasks() {
  // No journal yet: nothing to add, and the backup does not create an empty database.
  if (!db && !fs.existsSync(DB_FILE)) return null
  const d = open()
  if (!d) return null
  const rows = d.prepare('SELECT body FROM tasks ORDER BY updated').all()
  return rows.length ? JSON.stringify(rows.map((r) => JSON.parse(r.body))) : null
}

export function putTask(t) {
  const d = open()
  if (!d) return save()
  d.prepare('INSERT INTO tasks (id, status, updated, body) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated = excluded.updated, body = excluded.body').run(t.id, t.status, t.updated || Date.now(), JSON.stringify(t))
}

export function dropTask(id) {
  const d = open()
  if (!d) return save()
  d.prepare('DELETE FROM tasks WHERE id = ?').run(id)
}

// Keeps the newest `keep` finished tasks; a running one is never dropped.
export function pruneTasks(keep = 60) {
  const d = open()
  if (!d) return
  d.prepare("DELETE FROM tasks WHERE status != 'running' AND id NOT IN (SELECT id FROM tasks ORDER BY updated DESC LIMIT ?)").run(keep)
}

// For the self-test: a fresh store on another file.
export function _reopen() {
  try {
    db?.close()
  } catch {}
  db = null
  tried = false
}
