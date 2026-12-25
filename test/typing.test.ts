import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withTyping, type Ask } from '../src/cli.ts'

const signal = new AbortController().signal
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('T1 starts typing immediately and forwards the request and answer', async () => {
  const ask = vi.fn<Ask>().mockResolvedValue('answer')
  const typing = vi.fn(async () => {})
  const result = withTyping(ask, typing)('prompt', signal)
  expect.soft(typing).toHaveBeenCalledTimes(1)
  await expect(result).resolves.toBe('answer')
  expect(ask).toHaveBeenCalledExactlyOnceWith('prompt', signal)
  expect(ask.mock.calls[0][1]).toBe(signal)
})

it('T2 repeats typing every 4000 ms while pending', async () => {
  const pending = Promise.withResolvers<string>()
  const times: number[] = []
  const start = Date.now()
  const result = withTyping(() => pending.promise, async () => {
    times.push(Date.now() - start)
  })('prompt', signal)
  await vi.advanceTimersByTimeAsync(8000)
  pending.resolve('answer')
  await result
  expect(times).toEqual([0, 4000, 8000])
})

it.each(['resolve', 'reject'] as const)('T3 stops typing after %s', async outcome => {
  const pending = Promise.withResolvers<string>()
  const typing = vi.fn(async () => {})
  const result = withTyping(() => pending.promise, typing)('prompt', signal)
  await vi.advanceTimersByTimeAsync(4100)
  if (outcome === 'reject') {
    const error = new Error('ask failed')
    pending.reject(error)
    await expect(result).rejects.toBe(error)
  } else {
    pending.resolve('answer')
    await result
  }
  expect(vi.getTimerCount()).toBe(0)
  typing.mockClear()
  await vi.advanceTimersByTimeAsync(8000)
  expect(typing).not.toHaveBeenCalled()
})

it('T4 handles rejected typing calls without losing the answer', async () => {
  const pending = Promise.withResolvers<string>()
  const typing = vi.fn().mockRejectedValue(new Error('typing failed'))
  const result = withTyping(() => pending.promise, typing)('prompt', signal)
  const answer = expect(result).resolves.toBe('answer')
  // Vitest reports unhandled rejections from both initial and repeated calls.
  await vi.advanceTimersByTimeAsync(4000)
  pending.resolve('answer')
  await answer
})
