import { throws } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { format } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acquireLock, archiveState, chatDir, loadState, saveState } from '../src/state.ts'

const name = 'state.json'
const history = [{ name: 'Tor', text: 'สวัสดี 👋\nบรรทัดสอง' }, { name: 'Tony', text: 'ครับ' }]
const state = { history, seen: { Tony: 0, Steve: 2 }, sessions: { Tony: 'one', Steve: 'two' } }
const empty = { history: [], seen: {}, sessions: {} }
const previous = JSON.stringify(empty)
let root: string
let file: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'samkler-state-'))
  file = join(root, name)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  syncBuiltinESMExports()
  rmSync(root, { recursive: true, force: true })
})

it('S5 hashes the resolved folder, ignoring trailing separators and Windows case', () => {
  const folder = resolve(root, 'My Chat')
  const normalized = process.platform === 'win32' ? folder.toLowerCase() : folder
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  const expected = join(root, '.samkler', 'chats', hash)
  expect(chatDir(folder, root)).toBe(expected)
  expect(chatDir(relative(process.cwd(), folder) + '/sub/../', root)).toBe(expected)
  expect(chatDir(folder + '/', root)).toBe(expected)
  expect(chatDir(folder.toUpperCase(), root) === expected).toBe(process.platform === 'win32')
  expect(chatDir(join(folder, 'other'), root)).not.toBe(expected)
})

it('S6 P5a missing file or parent returns empty state without creating anything', () => {
  expect(loadState(file)).toEqual(empty)
  expect(loadState(join(root, 'missing', name))).toEqual(empty)
  expect(readdirSync(root)).toEqual([])
})

it.each([
  '{', 'null', '{}', '[]',
  ...[undefined, {}, [null], [{ name: 1, text: 'x' }], [{ name: 'Tor', text: false }],
    [history[0], { name: 'Tony' }]].map(history => JSON.stringify({ ...state, history })),
  ...[undefined, null, [], ...[-1, 3, 0.5, '1', null].map(Tony => ({ Steve: 1, Tony }))]
    .map(seen => JSON.stringify({ ...state, seen })),
  ...[undefined, null, [], { Tony: 'ok', Steve: 1 }, { Steve: null }]
    .map(sessions => JSON.stringify({ ...state, sessions })),
])('S6 P5b moves invalid state %# aside intact', raw => {
  writeFileSync(file, raw)
  const original = statSync(file, { bigint: true }).ino
  expect(loadState(file)).toEqual(empty)
  const files = readdirSync(root)
  expect(files).toHaveLength(1)
  expect(files[0]).not.toBe(name)
  expect(files[0].startsWith(name)).toBe(true)
  const backup = join(root, files[0])
  expect(statSync(backup, { bigint: true }).ino).toBe(original)
  expect(readFileSync(backup, 'utf8')).toBe(raw)
})

it('S6 P5c two corrupt files at the same instant keep distinct backups', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  for (const raw of ['bad1', 'bad2']) {
    writeFileSync(file, raw)
    expect(loadState(file)).toEqual(empty)
  }
  const files = readdirSync(root)
  expect(files).not.toContain(name)
  expect(files.map(f => readFileSync(join(root, f), 'utf8')).sort()).toEqual(['bad1', 'bad2'])
})

it('S6 P5d keeps malformed JSON and parser excerpts out of logs', () => {
  const logs: string[] = []
  for (const method of ['log', 'warn', 'error', 'info', 'debug'] as const)
    vi.spyOn(console, method).mockImplementation((...args) => { logs.push(format(...args)) })
  writeFileSync(file, '[{"name":"Tor","text":PRIVATE_CHAT}]')
  expect(loadState(file)).toEqual(empty)
  expect(logs.join('\n')).not.toContain('PRIVATE')
})

it('S6 P5e propagates access errors without moving or resetting state', () => {
  const raw = JSON.stringify(state)
  writeFileSync(file, raw)
  const denied = Object.assign(Error('access denied'), { code: 'EACCES' })
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw denied })
  syncBuiltinESMExports()
  throws(() => loadState(file), error => error === denied)
  expect(readFileSync(file, 'utf8')).toBe(raw)
})

it('S6 P6a creates parents and round-trips Unicode, newlines and replacement state', () => {
  const dir = join(root, 'a', 'b')
  const path = join(dir, name)
  for (const data of [state, empty]) {
    saveState(path, data)
    expect(loadState(path)).toEqual(data)
    expect(readdirSync(dir)).toEqual([name])
  }
})

it.each([false, true])('S6 P6b renames a complete sibling atomically (existing file: %s)', existing => {
  if (existing) writeFileSync(file, previous)
  const rename = fs.renameSync
  const commits: unknown[] = []
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    const original = existsSync(file) ? readFileSync(file, 'utf8') : null
    commits.push([dirname(String(from)), to, original, JSON.parse(readFileSync(from, 'utf8'))])
    rename(from, to)
  })
  // Keep named node:fs imports in sync with the spy on the default export.
  syncBuiltinESMExports()
  try {
    saveState(file, state)
    expect(commits).toEqual([[root, file, existing ? previous : null, state]])
    expect(readdirSync(root)).toEqual([name])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(state)
  } finally {
    spy.mockRestore()
    syncBuiltinESMExports()
  }
})

it('S6 P6c preserves the previous state and removes the temp file when rename fails', () => {
  writeFileSync(file, previous)
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Error('rename failed') })
  syncBuiltinESMExports()
  try {
    expect(() => saveState(file, state)).toThrow('rename failed')
    expect(readFileSync(file, 'utf8')).toBe(previous)
    expect(readdirSync(root)).toEqual([name])
  } finally {
    spy.mockRestore()
    syncBuiltinESMExports()
  }
})

it('S6 P6d removes a partial write and rethrows the original write error', () => {
  writeFileSync(file, previous)
  const write = fs.writeFileSync
  const failure = Error('disk full')
  vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(path => {
    write(path, '[{"name":')
    throw failure
  })
  syncBuiltinESMExports()
  throws(() => saveState(file, state), error => error === failure)
  expect(readFileSync(file, 'utf8')).toBe(previous)
  expect(readdirSync(root)).toEqual([name])
})

it('S6 P6e rethrows the original rename error even when temp cleanup fails', () => {
  writeFileSync(file, previous)
  const failure = Error('rename failed')
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw failure })
  const cleanup = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => { throw Error('cleanup failed') })
  syncBuiltinESMExports()
  throws(() => saveState(file, state), error => error === failure)
  expect(cleanup).toHaveBeenCalledOnce()
  expect(readFileSync(file, 'utf8')).toBe(previous)
})

it('S7 archives by renaming to a sibling with the original prefix', () => {
  const raw = JSON.stringify(state)
  writeFileSync(file, raw)
  const original = statSync(file, { bigint: true }).ino
  archiveState(file)
  const files = readdirSync(root)
  expect(files).toHaveLength(1)
  expect(files[0]).not.toBe(name)
  expect(files[0].startsWith(name)).toBe(true)
  const backup = join(root, files[0])
  expect(statSync(backup, { bigint: true }).ino).toBe(original)
  expect(readFileSync(backup, 'utf8')).toBe(raw)
})

it('S7 missing state needs no archive', () => {
  archiveState(file)
  expect(readdirSync(root)).toEqual([])
})

it('S8 creates the directory and an exclusive PID lock, refuses a live owner and releases twice', () => {
  const dir = join(root, 'new', 'chat')
  const open = vi.spyOn(fs, 'openSync')
  const write = vi.spyOn(fs, 'writeFileSync')
  syncBuiltinESMExports()
  const release = acquireLock(dir)
  const files = readdirSync(dir)
  expect(files).toHaveLength(1)
  const path = join(dir, files[0])
  const flags = [
    ...open.mock.calls.filter(([p]) => p === path).map(([, flag]) => flag),
    ...write.mock.calls.filter(([p]) => p === path).map(([, , opts]) => typeof opts === 'object' && opts?.flag),
  ]
  expect(flags.some(f => typeof f === 'number' ? f & fs.constants.O_EXCL : f && f.includes('x'))).toBe(true)
  const raw = readFileSync(path, 'utf8')
  expect(raw).toContain(String(process.pid))
  expect(() => acquireLock(dir)).toThrow('เปิดอยู่แล้ว')
  expect(readFileSync(path, 'utf8')).toBe(raw)
  release()
  expect(readdirSync(dir)).toEqual([])
  release()
  expect(readdirSync(dir)).toEqual([])
})

it('S8 a new lock is exclusive even before its PID is written', () => {
  const open = fs.openSync
  vi.spyOn(fs, 'openSync').mockImplementationOnce((...args) => {
    const fd = open(...args)
    expect.soft(() => acquireLock(root)).toThrow('เปิดอยู่แล้ว')
    return fd
  })
  syncBuiltinESMExports()
  const release = acquireLock(root)
  release()
})

it('S8 keeps an empty lock busy until exactly 10 seconds', () => {
  const path = join(root, 'lock')
  writeFileSync(path, '')
  fs.utimesSync(path, 1, 1)
  const created = statSync(path).mtimeMs
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(created + 9999)
  expect(() => acquireLock(root)).toThrow('เปิดอยู่แล้ว')
  expect(readFileSync(path, 'utf8')).toBe('')
  expect(statSync(path).mtimeMs).toBe(created)
  vi.setSystemTime(created + 10_000)
  const release = acquireLock(root)
  expect(readFileSync(path, 'utf8')).toBe(String(process.pid))
  release()
  expect(readdirSync(root)).toEqual([])
})

it.each([false, true])('S8 restores a moved live lock without replacing a newer one (newer: %s)', newer => {
  const path = join(root, 'lock')
  writeFileSync(path, 'broken')
  const rename = fs.renameSync
  let owner: bigint | undefined
  vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
    acquireLock(root)
    owner = statSync(path, { bigint: true }).ino
    rename(from, to)
    if (newer) writeFileSync(path, '123', { flag: 'wx' })
  })
  syncBuiltinESMExports()
  expect(() => acquireLock(root)).toThrow('เปิดอยู่แล้ว')
  expect(owner).toBeDefined()
  expect(readFileSync(path, 'utf8')).toBe(newer ? '123' : String(process.pid))
  if (!newer) expect(statSync(path, { bigint: true }).ino).toBe(owner)
  expect(readdirSync(root)).toEqual(['lock'])
})

it('S8 two openers cannot both replace an expired empty lock before the winner writes its PID', () => {
  const path = join(root, 'lock')
  writeFileSync(path, '')
  fs.utimesSync(path, 1, 1)
  const rename = fs.renameSync
  let fd: number | undefined
  vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
    // Window B reclaims the expired lock and pauses between exclusive open and PID write.
    const moved = join(root, 'lock.stale-B')
    rename(path, moved)
    rmSync(moved)
    fd = fs.openSync(path, 'wx')
    expect(statSync(path).mtimeMs).toBeGreaterThan(Date.now() - 10_000)
    rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    expect.soft(() => acquireLock(root)).toThrow('เปิดอยู่แล้ว')
    if (fd === undefined) throw Error('Window B did not open the lock')
    writeFileSync(fd, '123')
    expect.soft(statSync(path, { bigint: true }).ino).toBe(fs.fstatSync(fd, { bigint: true }).ino)
    expect(readFileSync(path, 'utf8')).toBe('123')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
})

it.each([false, true])('S8 only one opener can take over a stale lock (third window: %s)', third => {
  const release = acquireLock(root)
  const path = join(root, readdirSync(root)[0])
  release()
  writeFileSync(path, '2147483647')
  const read = fs.readFileSync
  let winner: (() => void) | undefined
  // A second window completes its acquisition while the first still holds the stale read.
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
    const stale = read(path, 'utf8')
    winner = acquireLock(root)
    if (third) {
      // Another window starts while the loser has moved the winner's lock aside.
      const rename = fs.renameSync
      vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
        rename(from, to)
        expect.soft(() => acquireLock(root)).toThrow('เปิดอยู่แล้ว')
      })
      syncBuiltinESMExports()
    }
    return stale
  })
  syncBuiltinESMExports()
  try {
    expect.soft(() => acquireLock(root)).toThrow('เปิดอยู่แล้ว')
    expect(winner).toBeDefined()
    expect(read(path, 'utf8')).toContain(String(process.pid))
  } finally {
    winner?.()
  }
})

it.each(['stale', 'corrupt'])('S8 replaces a %s lock with the current PID', kind => {
  const stale = 2147483647
  throws(() => process.kill(stale, 0), { code: 'ESRCH' })
  const release = acquireLock(root)
  const path = join(root, readdirSync(root)[0])
  const raw = readFileSync(path, 'utf8')
  release()
  writeFileSync(path, kind === 'stale' ? raw.replace(String(process.pid), String(stale)) : 'broken')
  const unlock = acquireLock(root)
  expect(readFileSync(path, 'utf8')).toContain(String(process.pid))
  expect(() => acquireLock(root)).toThrow('เปิดอยู่แล้ว')
  unlock()
  expect(readdirSync(root)).toEqual([])
})
