import { createInterface } from 'node:readline'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { batchRedraws, createLineJoiner } from '../src/terminal.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('S9 restarts the delay on each line, preserves blank lines and separates bursts', () => {
  const send = vi.fn()
  const line = createLineJoiner(send, 20)
  line('  first')
  vi.advanceTimersByTime(19)
  line('')
  vi.advanceTimersByTime(19)
  line('last  ')
  vi.advanceTimersByTime(19)
  expect(send).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(send).toHaveBeenCalledExactlyOnceWith('  first\n\nlast  ')
  vi.advanceTimersByTime(1)
  line('next')
  vi.advanceTimersByTime(20)
  expect(send.mock.calls).toEqual([['  first\n\nlast  '], ['next']])
})

it('S9 includes a line arriving exactly at the deadline before the timer fires', () => {
  const send = vi.fn()
  const line = createLineJoiner(send, 10)
  setTimeout(() => line('two'), 10)
  line('one')
  vi.advanceTimersByTime(10)
  expect(send).not.toHaveBeenCalled()
  vi.advanceTimersByTime(10)
  expect(send).toHaveBeenCalledExactlyOnceWith('one\ntwo')
})

it('S9 discards empty and whitespace-only bursts without leaking into the next', () => {
  const send = vi.fn()
  const line = createLineJoiner(send, 10)
  line('')
  vi.advanceTimersByTime(11)
  line('   ')
  line('\t')
  vi.advanceTimersByTime(11)
  expect(send).not.toHaveBeenCalled()
  line('hello')
  vi.advanceTimersByTime(10)
  expect(send).toHaveBeenCalledExactlyOnceWith('hello')
})

function terminal(batch: boolean) {
  // TERM=dumb makes readline insert DEL literally instead of redrawing.
  vi.stubEnv('TERM', 'xterm')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const input = new PassThrough()
  const flushes: Buffer[] = []
  const output = new Writable({
    write(chunk, _, done) {
      flushes.push(chunk)
      done()
    },
    writev(chunks, done) {
      flushes.push(Buffer.concat(chunks.map(c => c.chunk)))
      done()
    },
  })
  const rl = createInterface({ input, output, terminal: true, prompt: 'Tor> ' })
  onTestFinished(() => { rl.close() })
  if (batch) batchRedraws(input, output)
  rl.prompt()
  return { input, output, rl, flushes }
}

it.each([['T7', 'abc'], ['T8', 'ภาษาไทย']])('%s flushes backspace once with unchanged bytes for %s', (_, text) => {
  function backspace(batch: boolean) {
    const { input, flushes, rl } = terminal(batch)
    input.write(text)
    flushes.length = 0
    input.write('\x7f')
    expect(rl.line).toBe(text.slice(0, -1))
    return flushes
  }
  const plain = backspace(false)
  expect(plain.length).toBeGreaterThan(1)
  expect(backspace(true)).toEqual([Buffer.concat(plain)])
})

it('T9 uncorks after a multi-key chunk and displays later keys', () => {
  const { input, output, rl, flushes } = terminal(true)
  input.write('abc\x7fd')
  expect(output.writableCorked).toBe(0)
  expect(rl.line).toBe('abd')
  flushes.length = 0
  input.write('e')
  expect(rl.line).toBe('abde')
  expect(Buffer.concat(flushes).toString()).toContain('e')
})

it('T10 joins pasted lines and dispatches /exit after uncorking', () => {
  const { input, output, rl } = terminal(true)
  const send = vi.fn((text: string) => [text, output.writableCorked])
  rl.on('line', createLineJoiner(send))
  for (const chunk of ['one\r\ntwo\r', '/exit\r']) {
    input.write(chunk)
    expect(output.writableCorked).toBe(0)
    vi.advanceTimersByTime(30)
  }
  expect(send.mock.results.map(r => r.value)).toEqual([['one\ntwo', 0], ['/exit', 0]])
})

it('T11 handles split UTF-8 and split left arrow, then echoes input', () => {
  const { input, output, rl, flushes } = terminal(true)
  const bytes = Buffer.from('ก')
  for (const chunk of [bytes.subarray(0, 1), bytes.subarray(1), '\x1b', '[', 'D']) {
    input.write(chunk)
    expect(output.writableCorked).toBe(0)
  }
  flushes.length = 0
  input.write('x')
  expect(rl.line).toBe('xก')
  expect(Buffer.concat(flushes).toString()).toContain('xก')
})

it.each([['T12', 'SIGINT', 'abc\x03'], ['T13', 'close', 'abc\r\x04']])(
  '%s preserves output up to synchronous exit on %s', (_, event, chunk) => {
    function atExit(batch: boolean) {
      const { input, output, rl, flushes } = terminal(batch)
      flushes.length = 0
      let visible: Buffer | undefined
      // main calls process.exit here, so later flushes cannot reach the terminal.
      rl.once(event, () => { visible = Buffer.concat(flushes) })
      input.write(chunk)
      expect(output.writableCorked).toBe(0)
      expect(visible).toBeDefined()
      return visible
    }
    const plain = atExit(false)
    expect(plain?.toString()).toContain('abc')
    expect(atExit(true)).toEqual(plain)
  })

it('T14 flushes a busy Ctrl+C response and accepts later input', () => {
  const { input, output, rl, flushes } = terminal(true)
  rl.on('SIGINT', () => { output.write('stopped') })
  input.write('\x03')
  expect(output.writableCorked).toBe(0)
  expect(Buffer.concat(flushes).toString()).toContain('stopped')
  flushes.length = 0
  input.write('z')
  expect(Buffer.concat(flushes).toString()).toContain('z')
})

it('T15 Ctrl+D deletes under the cursor and the next backspace still batches', () => {
  const { input, output, rl, flushes } = terminal(true)
  input.write('abc\x1b[D')
  input.write('\x04')
  expect(rl.line).toBe('ab')
  expect(output.writableCorked).toBe(0)
  flushes.length = 0
  input.write('\x7f')
  expect(rl.line).toBe('a')
  expect(output.writableCorked).toBe(0)
  expect(flushes).toHaveLength(1)
})
