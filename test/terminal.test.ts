import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createLineJoiner } from '../src/terminal.ts'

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
