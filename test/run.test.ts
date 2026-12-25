import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { createRun, createCodex } from '../src/cli.ts'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  spawn.mockReset()
})

function setup() {
  vi.stubEnv('CLAUDE_BOT_TOKEN', 'fake-a')
  vi.stubEnv('CODEX_BOT_TOKEN', 'fake-b')
  const timer = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  const child = Object.assign(new EventEmitter(), {
    pid: 123, stdin: new PassThrough(), stdout: new PassThrough(),
    stderr: new PassThrough(), kill: vi.fn(),
  })
  spawn.mockReturnValue(child)
  const stop = new AbortController()
  const run = createRun('workspace')
  return { child, stop, timer, run }
}

it('C3 C6 R10 keeps prompt on stdin and tokens out of every child on stop', async () => {
  const { child, stop, run } = setup()
  const prompt = 'Tor: private text'
  const work = createCodex('persona', run)(prompt, stop.signal)
  expect(child.stdin.read().toString()).toContain(prompt)
  expect(JSON.stringify(spawn.mock.calls[0].slice(0, -1)).includes(prompt)).toBe(false)
  stop.abort()
  await expect(work).rejects.toBe(stop.signal.reason)
  if (process.platform === 'win32') expect(spawn.mock.calls[1]?.[0]).toBe('taskkill')
  else expect(child.kill).toHaveBeenCalledOnce()
  for (const call of spawn.mock.calls) {
    const env = call.at(-1).env ?? process.env
    for (const key of ['CLAUDE_BOT_TOKEN', 'CODEX_BOT_TOKEN']) {
      expect.soft(key in env, call[0] + ' inherits ' + key).toBe(false)
    }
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

it('C5 rejects a JSON array even when its element is a UUID', async () => {
  const output = [
    { type: 'thread.started', thread_id: ['12345678-1234-4123-8123-123456789abc'] },
    { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } },
    { type: 'turn.completed' },
  ].map(event => JSON.stringify(event)).join('\n')
  await expect(createCodex('persona', async () => output)('hello', new AbortController().signal)).rejects.toThrow()
})
