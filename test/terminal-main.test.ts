import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Incoming, RoomOptions } from '../src/room.ts'

const rl = Object.assign(new EventEmitter(), { prompt: vi.fn() })
const lifecycle = new EventEmitter()
const exit = vi.fn(() => { lifecycle.emit('exit') })
const release = vi.fn()
const acquireLock = vi.fn(() => release)
const killChildren = vi.fn()
const mkdirSync = vi.fn()
let settingsDisk: string | undefined
const readdir = vi.fn(async () => [])
const folder = 'project/chat & code'
const createRun = vi.fn()
const saveState = vi.fn()
const archiveState = vi.fn()
const receive = vi.fn<(message: Incoming) => Promise<void>>().mockResolvedValue(undefined)
const createRoom = vi.fn((_options: RoomOptions) => ({ receive }))
const empty = { history: [], seen: {}, sessions: {} }
const sessionId = '12345678-1234-4abc-8123-123456789abc'
const loadState = vi.fn().mockReturnValue(empty)

vi.mock('node:os', () => ({ homedir: () => 'home', tmpdir: () => 'tmp' }))
vi.mock('node:path', () => ({ join: (...parts: string[]) => parts.join('/') }))
vi.mock('node:util', () => ({ styleText: (_color: string, text: string) => text }))
vi.mock('node:fs', () => ({
  mkdirSync, readdirSync: () => [],
  writeFileSync: (path: string, data: string) => {
    if (path === 'chat/settings.json') settingsDisk = data
  },
  readFileSync: (path: string) => path === 'chat/settings.json' ? settingsDisk : JSON.stringify({
    claude: { name: 'Tony', aliases: ['Tony', 'T'], persona: 'Tony role' },
    codex: { name: 'Steve', aliases: ['Steve', 'S'], persona: 'Steve role' }, everyone: ['All'], maxReplies: 2,
  }),
}))
vi.mock('node:readline', () => ({ createInterface: () => rl, clearLine: vi.fn(), cursorTo: vi.fn() }))
vi.mock('../src/terminal.ts', () => ({ createLineJoiner: (send: unknown) => send }))
vi.mock('../src/cli.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/cli.ts')>(), createRun, killChildren,
}))
vi.mock('../src/room.ts', () => ({ createRoom }))
vi.mock('node:fs/promises', () => ({ readdir, readFile: vi.fn(), stat: vi.fn() }))
vi.mock('../src/state.ts', () => ({
  chatDir: () => 'chat', acquireLock, loadState, saveState, archiveState,
}))

beforeEach(() => {
  settingsDisk = undefined
  vi.resetModules()
  vi.clearAllMocks()
  createRun.mockReset()
  vi.stubGlobal('process', Object.create(process, {
    env: { value: {} }, cwd: { value: () => folder },
    on: { value: lifecycle.on.bind(lifecycle) }, once: { value: lifecycle.once.bind(lifecycle) },
    exit: { value: exit }, stdout: { value: { write: vi.fn() } }, stdin: { value: {} },
  }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rl.removeAllListeners()
  lifecycle.removeAllListeners()
})

function recordRuns() {
  const calls: { command: string; cwd: string; args: string[]; input: string }[] = []
  createRun.mockImplementation((cwd: string) => async (command: string, args: string[], input: string) => {
    calls.push({ command, cwd, args, input })
    if (command === 'claude') return JSON.stringify({ session_id: sessionId, result: 'ok' })
    return [
      { type: 'thread.started', thread_id: sessionId },
      { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } },
      { type: 'turn.completed' },
    ].map(event => JSON.stringify(event)).join('\n')
  })
  return calls
}

it('T3-B1w T2b-B4a Tony, Steve and /usage run in the launch folder on first call, resume and /new', async () => {
  const calls = recordRuns()
  await import('../src/main.ts')
  for (const phase of ['initial', 'resume', '/new']) {
    if (phase === '/new') {
      rl.emit('line', phase)
      expect(createRoom).toHaveBeenCalledTimes(2)
    }
    const { agents, usage } = createRoom.mock.calls.at(-1)![0]
    for (const name of ['Tony', 'Steve']) {
      await agents.find(agent => agent.name === name)!.ask('hello', new AbortController().signal)
    }
    await usage()
    expect(readdir).toHaveBeenLastCalledWith('home/.codex/sessions', { recursive: true })
    expect.soft(calls.map(({ command, cwd, input }) => [command, cwd, input]), phase).toEqual([
      ['claude', folder, 'hello'], ['codex', folder, 'Steve role\n\nhello'], ['claude', folder, '/usage'],
    ])
    const [tony, steve] = calls
    expect(tony.args[tony.args.indexOf('--system-prompt') + 1]).toBe('Tony role')
    if (phase === 'resume') {
      expect(tony.args).toContain('--resume')
      expect(tony.args[tony.args.indexOf('--resume') + 1]).toBe(sessionId)
      expect(steve.args.slice(-3)).toEqual(['resume', sessionId, '-'])
    } else {
      expect(tony.args).not.toContain('--resume')
      expect(steve.args).not.toContain('resume')
    }
    calls.length = 0
  }
  expect.soft(mkdirSync.mock.calls.map(([path]) => path)).not.toContainEqual(expect.stringMatching(/^tmp\/samkler-workspace/))
})

it('T3-chat calls both CLIs directly without Git steps and treats /work as plain text', async () => {
  const calls = recordRuns()
  const room = await vi.importActual<typeof import('../src/room.ts')>('../src/room.ts')
  await import('../src/main.ts')
  const chat = room.createRoom(createRoom.mock.calls[0][0])
  for (const text of ['All edit hello.ts', '/work Tony edit again']) {
    receive.mockImplementationOnce(chat.receive)
    rl.emit('line', text)
    expect(receive).toHaveBeenLastCalledWith({ text })
    await receive.mock.results.at(-1)!.value
  }
  expect(calls.map(({ command, input }) => [command, input])).toEqual([
    ['claude', 'Tor: All edit hello.ts'],
    ['codex', 'Steve role\n\nTor: All edit hello.ts\nTony: ok'],
  ])
  expect(saveState.mock.calls.at(-1)![1].history.at(-1)).toEqual({ name: 'Tor', text: '/work Tony edit again' })
})

it('T2-A4 sets the Windows search guard before creating any runner', async () => {
  const guards: (string | undefined)[] = []
  createRun.mockImplementation(() => {
    guards.push(process.env.NoDefaultCurrentDirectoryInExePath)
    return vi.fn()
  })
  await import('../src/main.ts')
  expect(guards.length).toBeGreaterThan(0)
  for (const guard of guards) expect.soft(guard).toBe('1')
  expect(process.env.NoDefaultCurrentDirectoryInExePath).toBe('1')
})

it('T2b-B4b M1 S8 releases the lock if runner setup fails after acquisition', async () => {
  createRun.mockImplementationOnce(() => { throw Error('runner setup failed') })
  await expect(import('../src/main.ts')).rejects.toThrow('runner setup failed')
  expect(acquireLock).toHaveBeenCalledBefore(createRun)
  lifecycle.emit('exit')
  expect(acquireLock).toHaveBeenCalledExactlyOnceWith('chat')
  expect(release).toHaveBeenCalledOnce()
})

it('G7 passes only text to receive and no IDs to createRoom', async () => {
  await import('../src/main.ts')
  rl.emit('line', 'Tony next')
  expect.soft(receive.mock.calls).toStrictEqual([[{ text: 'Tony next' }]])
  const [options] = createRoom.mock.calls[0]
  expect.soft(options).not.toHaveProperty('ownerId')
  expect.soft(options).not.toHaveProperty('chatId')
  for (const agent of options.agents) expect.soft(agent).not.toHaveProperty('botId')
})

it('S4 P3 replays history when the restored session cannot be resumed', async () => {
  const room = await vi.importActual<typeof import('../src/room.ts')>('../src/room.ts')
  const run = vi.fn().mockResolvedValue(JSON.stringify({ session_id: sessionId, result: 'ok' }))
  createRun.mockReturnValue(run)
  loadState.mockReturnValueOnce({
    history: [{ name: 'Tor', text: 'before' }], seen: { Tony: 1, Steve: 1 },
    sessions: { Tony: 'invalid', Steve: sessionId },
  })
  await import('../src/main.ts')
  const chat = room.createRoom(createRoom.mock.calls[0][0])
  receive.mockImplementationOnce(chat.receive)
  rl.emit('line', 'Tony next')
  await receive.mock.results[0].value
  expect(run.mock.calls[0][1]).not.toContain('--resume')
  expect(run.mock.calls[0][2]).toBe('Tor: before\nTor: Tony next')
  expect(saveState.mock.calls[0][1].sessions).toEqual({ Steve: sessionId })
  expect(saveState.mock.calls[0][1].seen).toEqual({ Steve: 1 })
})

it.each(['SIGINT', '/new'])('T3-B6a4 %s saves cancellation in the busy chat before returning', async event => {
  const room = await vi.importActual<typeof import('../src/room.ts')>('../src/room.ts')
  const start = (options: RoomOptions) => ({ receive: vi.fn(room.createRoom(options).receive) })
  createRoom.mockImplementationOnce(start)
  if (event === '/new') createRoom.mockImplementationOnce(start)
  const slow = Promise.withResolvers<string>()
  const reply = JSON.stringify({ session_id: sessionId, result: 'ok' })
  const run = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(reply)
  createRun.mockReturnValue(run)
  await import('../src/main.ts')
  rl.emit('line', 'Tony edit')
  await setImmediate()
  expect(run).toHaveBeenCalledOnce()
  saveState.mockClear()
  if (event === '/new') rl.emit('line', event)
  else rl.emit(event)
  const saved = structuredClone(saveState.mock.calls[0]?.[1])
  slow.resolve(reply)
  await setImmediate()
  expect(run.mock.calls[0][3].aborted).toBe(true)
  expect(exit).not.toHaveBeenCalled()
  expect.soft(saved?.history).toEqual([
    { name: 'Tor', text: 'Tony edit' },
    { name: 'Tor', text: '/stop ยกเลิกคำสั่งก่อนหน้า ไม่ต้องทำต่อ' },
  ])
  if (event === '/new') {
    expect.soft(saveState).toHaveBeenCalledBefore(archiveState)
    expect(createRoom.mock.calls[1][0].history).toEqual([])
    rl.emit('line', 'Tony fresh')
    await setImmediate()
    expect(run.mock.calls[1][2]).toBe('Tor: Tony fresh')
  } else {
    expect(archiveState).not.toHaveBeenCalled()
  }
})

it('T3-B6a10 S4 P3 replays when SIGINT follows a missing session before the adapter reports SessionGone', async () => {
  const room = await vi.importActual<typeof import('../src/room.ts')>('../src/room.ts')
  createRoom.mockImplementationOnce(options => ({ receive: vi.fn(room.createRoom(options).receive) }))
  const missing = Promise.withResolvers<string>()
  const reply = JSON.stringify({ session_id: sessionId, result: 'ok' })
  const run = vi.fn().mockResolvedValueOnce(reply).mockReturnValueOnce(missing.promise).mockResolvedValue(reply)
  createRun.mockReturnValue(run)
  await import('../src/main.ts')
  rl.emit('line', 'Tony first')
  await setImmediate()
  rl.emit('line', 'Tony edit')
  await setImmediate()
  const args = run.mock.calls[1][1]
  expect(args[args.indexOf('--resume') + 1]).toBe(sessionId)
  expect(run.mock.calls[1][2]).toBe('Tor: Tony edit')
  missing.reject(Object.assign(Error('missing'), { stderr: 'No conversation found with session ID' }))
  rl.emit('SIGINT')
  await setImmediate()
  expect(run).toHaveBeenCalledTimes(2)
  rl.emit('line', 'Tony next')
  await setImmediate()
  expect(run).toHaveBeenCalledTimes(3)
  expect(run.mock.calls[2][1]).not.toContain('--resume')
  expect(run.mock.calls[2][2]).toBe([
    'Tor: Tony first', 'Tony: ok', 'Tor: Tony edit',
    'Tor: /stop ยกเลิกคำสั่งก่อนหน้า ไม่ต้องทำต่อ', 'Tor: Tony next',
  ].join('\n'))
})

it('M2 S4 S7 filters seen and blocks late saves after /new', async () => {
  loadState.mockReturnValueOnce({ ...empty, seen: { Tony: 0, Steve: 0 }, sessions: { Tony: sessionId } })
  await import('../src/main.ts')
  const [old] = createRoom.mock.calls[0]
  expect(old.seen).toEqual({ Tony: 0 })
  old.save!([], old.seen!)
  expect(saveState).toHaveBeenCalledWith('chat/state.json', { ...empty, seen: { Tony: 0 }, sessions: { Tony: sessionId } })
  rl.emit('line', 'Tony wait')
  rl.emit('line', '/new')
  expect(receive.mock.calls.map(([m]) => m.text)).toEqual(['Tony wait', '/stop'])
  expect(archiveState).toHaveBeenCalledWith('chat/state.json')
  saveState.mockClear()
  createRoom.mock.calls[1][0].save!([], {})
  old.save!([{ name: 'Tony', text: 'late' }], {})
  expect(saveState).toHaveBeenCalledExactlyOnceWith('chat/state.json', empty)
})

it.each(['SIGINT', 'close', '/exit'])('M3 S8 S10 cleans up on idle %s', async event => {
  await import('../src/main.ts')
  if (event === '/exit') rl.emit('line', event)
  else rl.emit(event)
  expect(exit).toHaveBeenCalledWith(0)
  expect(killChildren).toHaveBeenCalled()
  expect(release).toHaveBeenCalled()
})

it('M4 R10 R11 Ctrl+C stops pending work and errors log no chat or stderr', async () => {
  const failure = Object.assign(Error('PRIVATE_CHAT'), { stderr: 'PRIVATE_STDERR' })
  receive.mockRejectedValueOnce(failure)
  await import('../src/main.ts')
  rl.emit('line', 'Tony PRIVATE_CHAT')
  rl.emit('SIGINT')
  expect(receive.mock.calls.map(([m]) => m.text)).toEqual(['Tony PRIVATE_CHAT', '/stop'])
  expect(exit).not.toHaveBeenCalled()
  await Promise.resolve()
  expect(console.error).toHaveBeenCalledExactlyOnceWith('Error')
  expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('PRIVATE')
})

it('T6-M4/M7-disk preserves malformed JSON on query and refusal', async () => {
  settingsDisk = '{"Steve":'
  await import('../src/main.ts')
  for (const command of ['/model', '/effort S invalid']) {
    settingsDisk = '{"Steve":'
    rl.emit('line', command)
    expect.soft(settingsDisk, command).toBe('{"Steve":')
  }
})

it('T6-M8-write warns on write failure and keeps the next call usable', async () => {
  const calls = recordRuns()
  const saveSettings = vi.fn(() => { throw Error('EACCES private-path') })
  vi.doMock('../src/settings.ts', async original => ({
    ...await original<typeof import('../src/settings.ts')>(), loadSettings: () => ({}), saveSettings,
  }))
  try {
    await import('../src/main.ts')
    rl.emit('line', '/model S GPT-X')
    expect(saveSettings).toHaveBeenCalledOnce()
    expect(console.error).toHaveBeenCalledWith('บันทึกการตั้งค่าไม่สำเร็จ')
    expect(receive).not.toHaveBeenCalled()
    await createRoom.mock.calls[0][0].agents.find(a => a.name === 'Steve')!.ask('hello', new AbortController().signal)
    expect(calls[0].args).toContain('GPT-X')
  } finally {
    vi.doUnmock('../src/settings.ts')
  }
})

it('T6-M8-help advertises both commands on startup', async () => {
  await import('../src/main.ts')
  expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/(?=.*\/model\b)(?=.*\/effort\b)/))
})

it('T6-M8-chat loads settings, handles commands outside history and retains changes across /new', async () => {
  const calls = recordRuns()
  const loadSettings = vi.fn(() => ({ Tony: { model: 'Opus' } }))
  const saveSettings = vi.fn()
  vi.doMock('../src/settings.ts', async original => ({
    ...await original<typeof import('../src/settings.ts')>(), loadSettings, saveSettings,
  }))
  try {
    const room = await vi.importActual<typeof import('../src/room.ts')>('../src/room.ts')
    const start = (options: RoomOptions) => ({ receive: vi.fn(room.createRoom(options).receive) })
    createRoom.mockImplementationOnce(start).mockImplementationOnce(start)
    await import('../src/main.ts')
    expect.soft(loadSettings).toHaveBeenCalledWith('chat/settings.json')
    for (const command of ['/model', '/model @S GPT-X', '/effort T max']) {
      rl.emit('line', command)
      await setImmediate()
    }
    expect.soft(calls).toHaveLength(0)
    expect.soft(saveState.mock.calls.flatMap(([, state]) => state.history)).toEqual([])
    expect.soft(saveSettings).toHaveBeenLastCalledWith('chat/settings.json', {
      Tony: { model: 'Opus', effort: 'max' }, Steve: { model: 'GPT-X' },
    })
    expect.soft(process.stdout.write).toHaveBeenCalledWith(expect.stringContaining('Steve: model GPT-X'))
    for (const fresh of [false, true]) {
      if (fresh) rl.emit('line', '/new')
      calls.length = 0
      rl.emit('line', 'All hello')
      await setImmediate()
      expect(calls.map(c => c.command)).toEqual(['claude', 'codex'])
      expect.soft(calls[0].args).toEqual(expect.arrayContaining(['--model', 'Opus', '--effort', 'max']))
      expect.soft(calls[1].args).toContain('GPT-X')
      expect.soft(calls[0].input).toBe('Tor: All hello')
      expect.soft(JSON.stringify(saveState.mock.calls.at(-1)![1])).not.toMatch(/Opus|GPT-X|settings|\/model|\/effort/)
    }
  } finally {
    vi.doUnmock('../src/settings.ts')
  }
})
