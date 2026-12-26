import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { createRun, createClaude, createCodex, killChildren } from '../src/cli.ts'

const { spawn, spawnSync } = vi.hoisted(() => ({ spawn: vi.fn(), spawnSync: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn, spawnSync }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  spawn.mockReset()
  spawnSync.mockReset()
})

function fakeChild(pid: number) {
  return Object.assign(new EventEmitter(), {
    pid, stdin: new PassThrough(), stdout: new PassThrough(),
    stderr: new PassThrough(), kill: vi.fn(),
  })
}

function setup(platform: string = process.platform) {
  vi.stubGlobal('process', Object.create(process, {
    platform: { value: platform },
    env: { value: { CLAUDECODE: '1', NoDefaultCurrentDirectoryInExePath: '1' } },
  }))
  const timer = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  const child = fakeChild(123)
  spawn.mockReturnValue(child)
  const stop = new AbortController()
  const run = createRun('workspace')
  return { child, stop, timer, run }
}

it('T6-M3-shell drops unsafe settings before constructing the Windows resume command', async () => {
  const session = '12345678-1234-4abc-8123-123456789abc'
  for (const value of ['a&b', 'a|b', 'a%PATH%', 'a!x!', 'a^b', 'a"b', 'a>b', 'a\nb']) {
    const { child, stop, run } = setup('win32')
    const work = createCodex('persona', run, { session }, { model: value, effort: value })('hello', stop.signal)
    const [command, options] = spawn.mock.calls.at(-1)!
    stop.abort()
    child.emit('close', null)
    await expect(work).rejects.toBe(stop.signal.reason)
    expect(options.shell).toBe(true)
    expect(command).not.toContain(value)
    expect(command.endsWith(` -C . resume ${session} -`)).toBe(true)
  }
})

it('T2-A1 T2-A4 starts Claude without a shell and preserves the Windows guard on stop', async () => {
  const { child, stop } = setup('win32')
  const folder = 'C:\\project & chat'
  const ask = createClaude('persona', createRun(folder))
  const work = ask('private prompt', stop.signal)
  stop.abort()
  child.emit('close', null)
  await expect(work).rejects.toBe(stop.signal.reason)
  const [command, args, options] = spawn.mock.calls[0]
  expect(command).toBe('claude')
  expect(args).toContain('Read(**/.env*)')
  expect(options.cwd).toBe(folder)
  expect(options.shell).toBeFalsy()
  expect(spawn.mock.calls[1][0]).toBe('taskkill')
  for (const call of spawn.mock.calls) expect(call.at(-1).env.NoDefaultCurrentDirectoryInExePath).toBe('1')
})

it.each([undefined, '12345678-1234-4abc-8123-123456789abc'])(
  'T2b-B1w keeps the launch folder out of the Windows shell command with session %s', async session => {
    const { child, stop } = setup('win32')
    const folder = 'C:\\project & chat'
    const work = createCodex('persona', createRun(folder), { session })('hello', stop.signal)
    stop.abort()
    child.emit('close', null)
    await expect(work).rejects.toBe(stop.signal.reason)
    const [command, options] = spawn.mock.calls[0]
    expect(options.cwd).toBe(folder)
    expect(command).not.toContain(folder)
    expect(command).toContain(' -C . ')
  },
)

it('T2-A4 C3 G5 R10 keeps prompt on stdin and CLAUDECODE out of every child on stop', async () => {
  const { child, stop, run } = setup()
  const prompt = 'Tor: private text'
  const work = createCodex('persona', run)(prompt, stop.signal)
  expect(spawn.mock.calls[0].at(-1).cwd).toBe('workspace')
  expect(child.stdin.read().toString()).toContain(prompt)
  expect(JSON.stringify(spawn.mock.calls[0].slice(0, -1)).includes(prompt)).toBe(false)
  stop.abort()
  await expect(work).rejects.toBe(stop.signal.reason)
  child.emit('close', null)
  if (process.platform === 'win32') expect(spawn.mock.calls[1]?.[0]).toBe('taskkill')
  else expect(child.kill).toHaveBeenCalledOnce()
  for (const call of spawn.mock.calls) {
    const env = call.at(-1).env ?? process.env
    expect.soft(env.NoDefaultCurrentDirectoryInExePath).toBe('1')
    expect.soft('CLAUDECODE' in env, call[0] + ' inherits CLAUDECODE').toBe(false)
  }
})

it.each(['claude', 'codex'])('T3-B3a times out a pending %s call at 3600000 ms', async command => {
  const { child, stop, timer, run } = setup()
  const work = run(command, [], 'input', stop.signal)
  timer.abort(new DOMException('Timed out', 'TimeoutError'))
  child.emit('close', null)
  await expect(work).rejects.toBe(timer.signal.reason)
  if (process.platform === 'win32') expect(spawn.mock.calls[1]?.[0]).toBe('taskkill')
  else expect(child.kill).toHaveBeenCalledOnce()
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(3_600_000)
})

function multiRun(platform: string) {
  const { run, stop, timer } = setup(platform)
  // Only the first CLI gets the timer controlled by this test.
  vi.mocked(AbortSignal.timeout).mockReturnValueOnce(timer.signal).mockImplementation(() => new AbortController().signal)
  const children: ReturnType<typeof fakeChild>[] = []
  spawn.mockImplementation((command: string) => {
    if (command === 'taskkill') {
      const killer = fakeChild(999)
      queueMicrotask(() => killer.emit('close', 0))
      return killer
    }
    const child = fakeChild(100 + children.length)
    children.push(child)
    return child
  })
  return { run, stop, timer, children }
}

// Allow promise continuations to run, but never supply close to make an abort settle.
async function rejectedBeforeClose(work: Promise<string>, reason: unknown) {
  await expect(Promise.race([work, setImmediate('still pending')])).rejects.toBe(reason)
}

it.each([
  ['win32', 'stop'], ['win32', 'timeout'], ['darwin', 'stop'], ['darwin', 'timeout'],
])('T3-B4a %s waits for CLI close after %s, even after exit', async (platform, source) => {
  const { run, stop, timer, children } = multiRun(platform)
  const work = run('codex', [], 'first', stop.signal)
  const abort = source === 'stop' ? stop : timer
  abort.abort(source === 'stop' ? Error('stop') : new DOMException('Timed out', 'TimeoutError'))
  await rejectedBeforeClose(work, abort.signal.reason)
  if (platform === 'win32') expect(spawn.mock.calls[1].slice(0, 2)).toEqual(['taskkill', ['/pid', '100', '/t', '/f']])
  else expect(children[0].kill).toHaveBeenCalledOnce()

  const next = run('claude', [], 'next', new AbortController().signal)
  children[0].emit('exit', null)
  await setImmediate()
  expect.soft(children.length, 'before CLI close').toBe(1)
  children[0].emit('close', null)
  await setImmediate()
  expect(children).toHaveLength(2)
  expect(children[1].stdin.read().toString()).toBe('next')
  children[1].stdout.write('answer')
  children[1].emit('close', 0)
  await expect(next).resolves.toBe('answer')
})

it.each([
  { platform: 'darwin', first: 0, late: false },
  { platform: 'win32', first: 1, late: false },
  { platform: 'win32', first: 0, late: true },
])('T3-B4b $platform waits for both killed CLIs (first close $first, second abort while waiting $late)', async ({ platform, first, late }) => {
  const { run, stop, children } = multiRun(platform)
  const second = new AbortController()
  const a = run('claude', [], 'a', stop.signal)
  const b = run('codex', [], 'b', second.signal)
  expect(children).toHaveLength(2)
  stop.abort()
  await rejectedBeforeClose(a, stop.signal.reason)
  if (!late) second.abort()
  const next = run('claude', [], 'next', new AbortController().signal)
  if (late) {
    await setImmediate()
    second.abort()
  }
  await rejectedBeforeClose(b, second.signal.reason)
  if (platform === 'win32') {
    expect(spawn.mock.calls.filter(([cmd]) => cmd === 'taskkill').map(([, args]) => args[1])).toEqual(['100', '101'])
  } else {
    for (const child of children.slice(0, 2)) expect(child.kill).toHaveBeenCalledOnce()
  }
  children[first].emit('close', null)
  await setImmediate()
  expect.soft(children.length, 'one killed CLI still open').toBe(2)
  children[1 - first].emit('close', null)
  await setImmediate()
  expect(children).toHaveLength(3)
  children[2].emit('close', 0)
  await expect(next).resolves.toBe('')
})

it.each(['win32', 'darwin'])('T3-B4c %s cancels a waiter before close and never launches it', async platform => {
  const { run, stop, children } = multiRun(platform)
  const work = run('claude', [], 'first', stop.signal)
  stop.abort()
  await rejectedBeforeClose(work, stop.signal.reason)
  const cancel = new AbortController()
  const waiting = run('codex', [], 'cancelled', cancel.signal)
  await setImmediate()
  cancel.abort(Error('cancel only the waiter'))
  await rejectedBeforeClose(waiting, cancel.signal.reason)
  expect.soft(children.length, 'before close').toBe(1)
  children[0].emit('close', null)
  await setImmediate()
  for (const child of children.slice(1)) child.emit('close', null)
  expect(children).toHaveLength(1)
})

it('T3-B4d starts both healthy calls synchronously on the same runner', async () => {
  const { run, stop, children } = multiRun('win32')
  const a = run('claude', [], 'a', stop.signal)
  expect(children).toHaveLength(1)
  const b = run('codex', [], 'b', stop.signal)
  expect(children).toHaveLength(2)
  for (const child of children) child.emit('close', 0)
  await Promise.all([a, b])
  expect(spawn).toHaveBeenCalledTimes(2)
  expect(spawnSync).not.toHaveBeenCalled()
})

it.each(['win32', 'darwin'])('T3-B4e %s rejects immediately while the killed CLI is still open', async platform => {
  const { run, stop, children } = multiRun(platform)
  const work = run('claude', [], 'input', stop.signal)
  stop.abort(Error('stop now'))
  await rejectedBeforeClose(work, stop.signal.reason)
  children[0].emit('close', null)
})

it('T3-B4f spawns synchronously immediately after the last killed child closes', async () => {
  const { run, stop, children } = multiRun('darwin')
  const first = run('claude', [], 'first', stop.signal)
  stop.abort()
  await rejectedBeforeClose(first, stop.signal.reason)
  children[0].emit('close', null)
  const next = run('codex', [], 'next', new AbortController().signal)
  expect.soft(children.length, 'same stack after close').toBe(2)
  await setImmediate()
  children[1].emit('close', 0)
  await expect(next).resolves.toBe('')
})

it.each(['win32', 'darwin'])('T3-B4g %s killChildren blocks new calls until all killed children close', async platform => {
  const { run, stop, children } = multiRun(platform)
  const killed = Promise.allSettled(['claude', 'codex'].map(cmd => run(cmd, [], 'old', stop.signal)))
  killChildren()
  const next = run('claude', [], 'next', new AbortController().signal)
  await setImmediate()
  expect.soft(children.length, 'both killed children open').toBe(2)
  children[1].emit('close', null)
  await setImmediate()
  expect.soft(children.length, 'one killed child open').toBe(2)
  children[0].emit('close', null)
  await setImmediate()
  expect(children).toHaveLength(3)
  children[2].emit('close', 0)
  await killed
  await expect(next).resolves.toBe('')
})

it.each(['win32', 'darwin'])('T3-B4h %s waiters recheck a later killChildren before spawning', async platform => {
  const { run, stop, children } = multiRun(platform)
  const first = run('claude', [], 'first', stop.signal)
  const second = run('codex', [], 'second', new AbortController().signal)
  const settled = Promise.allSettled([first, second])
  stop.abort()
  const waiting = ['a', 'b'].map(input => run('claude', [], input, new AbortController().signal))
  killChildren()
  children[0].emit('close', null)
  await setImmediate()
  expect.soft(children.length, 'second child killed by killChildren still open').toBe(2)
  children[1].emit('close', null)
  await setImmediate()
  expect(children).toHaveLength(4)
  for (const child of children.slice(2)) child.emit('close', 0)
  await settled
  await expect(Promise.all(waiting)).resolves.toEqual(['', ''])
})

it.each(['win32', 'darwin'])('T3-B4i %s isolates concurrent waiters across abort, error and close', async platform => {
  const { run, stop, children } = multiRun(platform)
  const first = run('claude', [], 'first', stop.signal)
  stop.abort()
  await rejectedBeforeClose(first, stop.signal.reason)
  const cancel = new AbortController()
  const waiting = ['a', 'b'].map(input => run('codex', [], input, new AbortController().signal))
  const cancelled = run('claude', [], 'cancelled', cancel.signal)
  children[0].emit('error', Error('late child error'))
  await setImmediate()
  expect(children).toHaveLength(1)
  cancel.abort(Error('cancel one'))
  await rejectedBeforeClose(cancelled, cancel.signal.reason)
  await rejectedBeforeClose(run('claude', [], 'already stopped', cancel.signal), cancel.signal.reason)
  children[0].emit('close', null)
  await setImmediate()
  expect(children).toHaveLength(3)
  for (const child of children.slice(1)) {
    child.stdout.write(child.stdin.read())
    child.emit('close', 0)
  }
  await expect(Promise.all(waiting)).resolves.toEqual(['a', 'b'])
})

it('T3-B4j propagates a deferred spawn failure and allows a retry', async () => {
  const { run, stop, children } = multiRun('win32')
  const first = run('claude', [], 'first', stop.signal)
  stop.abort()
  await rejectedBeforeClose(first, stop.signal.reason)
  const failure = Error('spawn failed')
  spawn.mockImplementationOnce(() => { throw failure })
  const next = run('claude', [], 'next', new AbortController().signal)
  children[0].emit('close', null)
  await expect(Promise.race([next, setImmediate('still pending')])).rejects.toBe(failure)
  await setImmediate()
  expect(children).toHaveLength(1)
  const retry = run('claude', [], 'retry', new AbortController().signal)
  children[1].emit('close', 0)
  await expect(retry).resolves.toBe('')
})

it.each(['win32', 'darwin'])('T3-B4k %s releases repeated cancelled waits on close and starts fresh synchronously', async platform => {
  const { run, stop, children } = multiRun(platform)
  const first = run('claude', [], 'first', stop.signal)
  stop.abort()
  await rejectedBeforeClose(first, stop.signal.reason)
  const old = children[0]
  const listeners = old.listenerCount('close')
  for (let i = 0; i < 5; i++) {
    const cancel = new AbortController()
    const waiting = run('codex', [], 'cancelled', cancel.signal)
    cancel.abort(Error('stop ' + i))
    await rejectedBeforeClose(waiting, cancel.signal.reason)
  }
  expect.soft(children).toHaveLength(1)
  old.emit('close', null)
  expect.soft(old.listenerCount('close')).toBeLessThanOrEqual(listeners)
  const fresh = run('claude', [], 'fresh', new AbortController().signal)
  expect.soft(children).toHaveLength(2)
  await setImmediate()
  expect(children).toHaveLength(2)
  children[1].emit('close', 0)
  await expect(fresh).resolves.toBe('')
})

it('T3-B4l honours a waiter abort between the last close and deferred spawn', async () => {
  const { run, stop, children } = multiRun('win32')
  const first = run('codex', [], 'first', stop.signal)
  stop.abort()
  await rejectedBeforeClose(first, stop.signal.reason)
  const cancel = new AbortController()
  const next = run('claude', [], 'cancelled', cancel.signal)
  children[0].emit('close', null)
  cancel.abort(Error('stop before spawn'))
  await rejectedBeforeClose(next, cancel.signal.reason)
  await setImmediate()
  expect(children).toHaveLength(1)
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
  const { run, stop } = setup(platform)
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

it('T2-A4 G5 S10 keeps the search guard and omits CLAUDECODE for synchronous taskkill on Windows', async () => {
  const { run, child, stop } = setup('win32')
  const work = run('codex', [], 'input', stop.signal)
  try {
    killChildren()
    expect(spawnSync).toHaveBeenCalledOnce()
    const env = spawnSync.mock.calls[0].at(-1)?.env ?? process.env
    expect(env.NoDefaultCurrentDirectoryInExePath).toBe('1')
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
