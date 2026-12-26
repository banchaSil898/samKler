import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Incoming, RoomOptions } from '../src/room.ts'

const rl = Object.assign(new EventEmitter(), { prompt: vi.fn() })
const lifecycle = new EventEmitter()
const exit = vi.fn(() => { lifecycle.emit('exit') })
const release = vi.fn()
const acquireLock = vi.fn(() => release)
const killChildren = vi.fn()
const mkdirSync = vi.fn()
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
  readFileSync: () => JSON.stringify({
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

it('T2b-B4a Tony, Steve and /usage run in the launch folder on first call, resume and /new', async () => {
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
      expect(tony.args.slice(-2)).toEqual(['--resume', sessionId])
      expect(steve.args.slice(-3)).toEqual(['resume', sessionId, '-'])
    } else {
      expect(tony.args).not.toContain('--resume')
      expect(steve.args).not.toContain('resume')
    }
    calls.length = 0
  }
  expect.soft(mkdirSync.mock.calls.map(([path]) => path)).not.toContainEqual(expect.stringMatching(/^tmp\/samkler-workspace/))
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
