import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { createRun, createCodex, killChildren } from '../src/cli.ts'

const { spawn, spawnSync } = vi.hoisted(() => ({ spawn: vi.fn(), spawnSync: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn, spawnSync }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  spawn.mockReset()
  spawnSync.mockReset()
})

function fakeChild(pid: number) {
  return Object.assign(new EventEmitter(), {
    pid, stdin: new PassThrough(), stdout: new PassThrough(),
    stderr: new PassThrough(), kill: vi.fn(),
  })
}

function setup() {
  vi.stubEnv('CLAUDECODE', '1')
  const timer = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  const child = fakeChild(123)
  spawn.mockReturnValue(child)
  const stop = new AbortController()
  const run = createRun('workspace')
  return { child, stop, timer, run }
}

it('C3 G5 R10 keeps prompt on stdin and CLAUDECODE out of every child on stop', async () => {
  const { child, stop, run } = setup()
  const prompt = 'Tor: private text'
  const work = createCodex('persona', run)(prompt, stop.signal)
  expect(child.stdin.read().toString()).toContain(prompt)
  expect(JSON.stringify(spawn.mock.calls[0].slice(0, -1)).includes(prompt)).toBe(false)
  stop.abort()
  await expect(work).rejects.toBe(stop.signal.reason)
  child.emit('close', null)
  if (process.platform === 'win32') expect(spawn.mock.calls[1]?.[0]).toBe('taskkill')
  else expect(child.kill).toHaveBeenCalledOnce()
  for (const call of spawn.mock.calls) {
    const env = call.at(-1).env ?? process.env
    expect.soft('CLAUDECODE' in env, call[0] + ' inherits CLAUDECODE').toBe(false)
  }
})

it.each(['stop', 'timeout'])('R10 no kill after close on %s', async source => {
  const { child, stop, timer, run } = setup()
  const work = run('claude', [], 'input', stop.signal)
  child.emit('close', 0)
  await work
  ;(source === 'stop' ? stop : timer).abort()
  expect(spawn.mock.calls.length).toBe(1)
  expect(child.kill).not.toHaveBeenCalled()
})

it('R10 already aborted work never spawns', async () => {
  const { stop, run, child } = setup()
  stop.abort()
  const work = run('codex', [], 'input', stop.signal)
  child.emit('close', 0)
  await expect(work).rejects.toBe(stop.signal.reason)
  expect(spawn).not.toHaveBeenCalled()
})

it('S10 rejects a nonzero exit with the complete stderr string', async () => {
  const { run, child, stop } = setup()
  const work = run('claude', [], 'input', stop.signal)
  child.stdout.write('unrelated')
  child.stderr.write('error: No conversation ')
  child.stderr.end('found with session ID: หาย\n')
  child.emit('close', 1)
  await expect(work).rejects.toMatchObject({ stderr: 'error: No conversation found with session ID: หาย\n' })
})

it.each(['win32', 'darwin'])('S10 synchronously kills only open children on %s', async platform => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }))
  const { run, stop } = setup()
  const children = [101, 102, 103].map(fakeChild)
  for (const child of children) spawn.mockReturnValueOnce(child)
  const work = ['claude', 'codex', 'codex'].map(cmd => run(cmd, [], 'input', stop.signal))
  children[1].emit('close', 0)
  await work[1]
  try {
    killChildren()
    expect(spawn).toHaveBeenCalledTimes(3)
    if (platform === 'win32') {
      expect(spawnSync.mock.calls.map(call => call.slice(0, 2))).toEqual(expect.arrayContaining(
        ['101', '103'].map(pid => ['taskkill', ['/pid', pid, '/t', '/f']]),
      ))
      expect(spawnSync).toHaveBeenCalledTimes(2)
      for (const child of children) expect(child.kill).not.toHaveBeenCalled()
    } else {
      expect(spawnSync).not.toHaveBeenCalled()
      expect(children.map(child => child.kill.mock.calls.length)).toEqual([1, 0, 1])
    }
  } finally {
    children[0].emit('close', 0)
    children[2].emit('close', 0)
    await Promise.allSettled(work)
  }
})

it('G5 S10 keeps CLAUDECODE out of synchronous taskkill on Windows', async () => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  const { run, child, stop } = setup()
  const work = run('codex', [], 'input', stop.signal)
  try {
    killChildren()
    expect(spawnSync).toHaveBeenCalledOnce()
    const env = spawnSync.mock.calls[0].at(-1)?.env ?? process.env
    expect('CLAUDECODE' in env).toBe(false)
  } finally {
    child.emit('close', 0)
    await work
  }
})

it('C5 rejects a JSON array even when its element is a UUID', async () => {
  const output = [
    { type: 'thread.started', thread_id: ['12345678-1234-4123-8123-123456789abc'] },
    { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } },
    { type: 'turn.completed' },
  ].map(event => JSON.stringify(event)).join('\n')
  await expect(createCodex('persona', async () => output)('hello', new AbortController().signal)).rejects.toThrow()
})
