import { createHash, randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import type { Line } from './room.ts'

export type State = {
  history: Line[]
  seen: Record<string, number>
  sessions: Record<string, string>
}

const emptyState = (): State => ({ history: [], seen: {}, sessions: {} })

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isLine = (line: unknown): line is Line =>
  isRecord(line) && typeof line.name === 'string' && typeof line.text === 'string'

function isState(value: unknown): value is State {
  if (!isRecord(value) || !Array.isArray(value.history) || !value.history.every(isLine)) return false
  const length = value.history.length
  return isRecord(value.seen) && isRecord(value.sessions)
    && Object.values(value.seen).every(n => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= length)
    && Object.values(value.sessions).every(id => typeof id === 'string')
}

// One chat per folder, keyed by its path but stored outside it, since the folder may be a public repo.
export function chatDir(cwd: string, home: string) {
  let path = resolve(cwd)
  while (path.length > 1 && path.endsWith(sep) && !path.endsWith(':' + sep)) path = path.slice(0, -1)
  if (process.platform === 'win32') path = path.toLowerCase()
  return join(home, '.samkler', 'chats', createHash('sha256').update(path).digest('hex').slice(0, 16))
}

const sibling = (path: string, label: string) => `${path}.${label}-${Date.now()}-${randomUUID().slice(0, 8)}`

export function loadState(path: string): State {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState()
    throw error
  }
  try {
    const state: unknown = JSON.parse(raw)
    if (isState(state)) return state
  } catch {
    // Handled below with the other unreadable cases.
  }
  // Keep the broken file for inspection instead of overwriting it with an empty chat.
  const backup = sibling(path, 'bad')
  renameSync(path, backup)
  console.warn(`ไฟล์แชตอ่านไม่ได้ ย้ายไปไว้ที่ ${backup} แล้วเริ่มใหม่`)
  return emptyState()
}

// shortcut: rewrites the whole file per message and never trims it, move to SQLite if it gets big.
export function saveState(path: string, state: State) {
  mkdirSync(dirname(path), { recursive: true })
  // Write beside the target, then rename, so a crash never leaves half a file.
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(state))
    renameSync(temp, path)
  } catch (error) {
    // Windows refuses the rename while another program holds the file. Don't leave the chat lying around.
    try {
      rmSync(temp, { force: true })
    } catch {
      // Report why the save failed, not why the cleanup did.
    }
    throw error
  }
}

export function archiveState(path: string) {
  try {
    renameSync(path, sibling(path, 'old'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// Two windows on one folder would resume the same CLI sessions and overwrite each other's state.
export function acquireLock(dir: string) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'lock')
  const busy = new Error('samkler ของโฟลเดอร์นี้เปิดอยู่แล้วในอีกหน้าต่าง')
  const create = () => {
    try {
      writeFileSync(path, String(process.pid), { flag: 'wx' })
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
  }
  if (!create()) {
    // The inode tells a recreated lock apart from the stale one even when both are still empty.
    const staleFile = statSync(path, { bigint: true }).ino
    const stale = readFileSync(path, 'utf8')
    const owner = Number(stale.trim())
    if (Number.isInteger(owner) && owner > 0 && isRunning(owner)) throw busy
    // An empty lock is another window between creating the file and writing its pid, unless it was left by a crash.
    if (!stale.trim() && Date.now() - statSync(path).mtimeMs < 10_000) throw busy
    // shortcut: plain files have no compare-and-swap, so these re-checks narrow the takeover race without closing it, use an OS lock if it ever bites.
    if (readFileSync(path, 'utf8') !== stale || statSync(path, { bigint: true }).ino !== staleFile) throw busy
    const moved = sibling(path, 'stale')
    renameSync(path, moved)
    if (statSync(moved, { bigint: true }).ino !== staleFile || readFileSync(moved, 'utf8') !== stale) {
      // Someone else's live lock: put it back without overwriting a lock created meanwhile.
      try {
        linkSync(moved, path)
      } catch {
        // A newer lock already holds the folder.
      }
      rmSync(moved, { force: true })
      throw busy
    }
    rmSync(moved, { force: true })
    if (!create()) throw busy
  }
  let held = true
  return () => {
    if (held) rmSync(path, { force: true })
    held = false
  }
}
