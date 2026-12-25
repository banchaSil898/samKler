import { expect, it, vi } from 'vitest'
import type { Agent, Incoming } from '../src/room.ts'
import { createRoom } from '../src/room.ts'
import { withTyping } from '../src/cli.ts'
import { setImmediate } from 'node:timers/promises'

function setup(maxReplies = 4) {
  const order: string[] = []
  const sent: string[] = []
  function agent(name: string, botId: number, ...aliases: string[]) {
    const ask = vi.fn<Agent['ask']>().mockResolvedValue('ok')
    return {
      name, botId, aliases, ask,
      send: vi.fn<Agent['send']>(async text => { sent.push(name + ': ' + text) }),
    }
  }
  const t = agent('Tony', 11, 'Tony', 'โทนี่', 'T2')
  const s = agent('Steve', 22, 'Steve', 'สตีฟ')
  const agents = [t, s].map(a => ({
    ...a,
    ask(prompt: string, signal: AbortSignal) {
      order.push(a.name)
      return a.ask(prompt, signal)
    },
  }))
  const usage = vi.fn(async () => 'report')
  const room = createRoom({ ownerId: 1, chatId: -2, everyone: ['All', 'ทุกคน'], agents, maxReplies, usage })
  let id = 0
  const receive = (text: string, extra: Partial<Incoming> = {}) =>
    room.receive({ text, fromId: 1, chatId: -2, messageId: ++id, ...extra })
  return { receive, order, sent, t, s, usage }
}

// Allow all pending promise continuations to run without sleeping.
async function settled<T>(work: Promise<T>) {
  return Promise.race([work, setImmediate().then(() => { throw Error('receive still pending') })])
}

it.each(['/usage', '/UsAgE@Tony_bot'])('U1 routes %s once outside history', async text => {
  const { receive, usage, sent, order, t } = setup()
  await receive(text)
  await receive(text, { messageId: 1 })
  expect(usage).toHaveBeenCalledTimes(1)
  expect(sent).toEqual(['Tony: report'])
  expect(order).toEqual([])
  await receive('Tony')
  expect(t.ask.mock.calls[0][0]).toBe('Tor: Tony')
})

it('U1 ignores foreign, duplicate and prefix-only commands', async () => {
  const { receive, usage, sent, order } = setup()
  await receive('/usage', { fromId: 9 })
  await receive('/usage', { chatId: 9 })
  await receive('/usagex')
  await receive('/usage', { messageId: 3 })
  expect(usage).not.toHaveBeenCalled()
  expect([sent, order]).toEqual([[], []])
})

it('U1 answers during ask without cancelling it', async () => {
  const { receive, s, sent, order } = setup()
  const slow = Promise.withResolvers<string>()
  s.ask.mockReturnValueOnce(slow.promise)
  const work = receive('Steve')
  try {
    await setImmediate()
    const signal = s.ask.mock.calls[0][1]
    await settled(receive('/usage'))
    expect(signal.aborted).toBe(false)
    expect(order).toEqual(['Steve'])
    expect(sent).toEqual(['Tony: report'])
  } finally {
    slow.resolve('done')
    await settled(work)
  }
  expect(sent.at(-1)).toBe('Steve: done')
})

it('U1 hides usage failure', async () => {
  const { receive, usage, sent } = setup()
  usage.mockRejectedValueOnce(Error('private'))
  await receive('/usage')
  expect(sent).toEqual(['Tony: ดู usage ไม่ได้ตอนนี้'])
})

it('R1 rejects foreign senders and chats before recording ids or history', async () => {
  const { receive, t, order, sent } = setup()
  await receive('All x', { fromId: 3, messageId: 100 })
  await receive('All y', { chatId: 3, messageId: 101 })
  expect([order, sent]).toEqual([[], []])
  await receive('Tony')
  expect(t.ask.mock.calls[0][0]).toBe('Tor: Tony')
})

it.each(['  \t@tOnY!', 'โทนี่มึงว่าไง', 'T2?', 'Tony'])('R2 matches %j', async text => {
  const { receive, order } = setup()
  await receive(text)
  expect(order).toEqual(['Tony'])
})
it.each(['Tonya', 'TonyZ', 'Tony0', 'Tony_', 'T2a', 'T22', 'T2_', 'hello Steve'])(
  'R2 ignores %j', async text => {
    const { receive, order } = setup()
    await receive(text)
    expect(order).toEqual([])
  })

it.each(['All hi', 'ทุกคน คิดว่าไง'])('R3 R6 ordered broadcast %s without duplicate', async text => {
  const { receive, t, s, order, sent } = setup()
  t.ask.mockResolvedValue('Steve your turn')
  await receive(text)
  expect(order).toEqual(['Tony', 'Steve'])
  expect(s.ask.mock.calls[0][0]).toBe('Tor: ' + text + '\nTony: Steve your turn')
  expect(sent).toEqual(['Tony: Steve your turn', 'Steve: ok'])
})

it('R4 reply fallback and explicit override', async () => {
  const { receive, order } = setup()
  await receive('hey', { replyToId: 22 })
  await receive('Tony hey', { replyToId: 22 })
  await receive('hey', { replyToId: 99 })
  expect(order).toEqual(['Steve', 'Tony'])
})

it('R5 R7 delivers unseen context per agent in order, excluding self', async () => {
  const { receive, t, s, order, sent } = setup()
  await receive('note')
  expect([order, sent]).toEqual([[], []])
  t.ask.mockResolvedValue('one')
  s.ask.mockResolvedValue('two')
  await receive('Tony A')
  await receive('Steve B')
  await receive('Tony C')
  await receive('Steve D')
  expect(t.ask.mock.calls.map(c => c[0])).toEqual([
    'Tor: note\nTor: Tony A', 'Tor: Steve B\nSteve: two\nTor: Tony C',
  ])
  expect(s.ask.mock.calls.map(c => c[0])).toEqual([
    'Tor: note\nTor: Tony A\nTony: one\nTor: Steve B', 'Tor: Tony C\nTony: one\nTor: Steve D',
  ])
})

it('R6 chains aliases up to budget, resets and ignores self', async () => {
  const { receive, order, t, s } = setup(3)
  t.ask.mockResolvedValueOnce('@sTeVe go').mockResolvedValueOnce('Steve again').mockResolvedValue('Tony hi')
  s.ask.mockResolvedValue('โทนี่ตอบ')
  await receive('Tony')
  expect(order).toEqual(['Tony', 'Steve', 'Tony'])
  await receive('Tony')
  expect(order).toEqual(['Tony', 'Steve', 'Tony', 'Tony'])
})

it.each([
  'first\n\nsecond\nSteve มึงเห็นด้วยป่ะ',
  'first\r\nsecond\r\nสตีฟ ว่าไง\r\n  \r\n',
])('H1 forwards the full answer for a final alias in %j', async answer => {
  const { receive, order, t, s } = setup()
  t.ask.mockResolvedValue(answer)
  await receive('Tony')
  expect(order).toEqual(['Tony', 'Steve'])
  expect(s.ask.mock.calls[0][0]).toBe('Tor: Tony\nTony: ' + answer)
})

it('H1 honors an opening alias even when the last line names self', async () => {
  const { receive, order, t } = setup()
  t.ask.mockResolvedValue('Steve go\nTony')
  await receive('Tony')
  expect(order).toEqual(['Tony', 'Steve'])
})

it('H2 ignores a middle line and an inline final mention', async () => {
  const { receive, order, t } = setup()
  t.ask.mockResolvedValue('first\nSteve go\nthanks Steve')
  await receive('Tony')
  expect(order).toEqual(['Tony'])
})

it('H3 deduplicates first and last calls and ignores final self calls', async () => {
  const { receive, order, t, s } = setup()
  t.ask.mockResolvedValue('Steve go\nmore\nSteve again')
  s.ask.mockResolvedValue('done\nSteve')
  await receive('Tony')
  expect(order).toEqual(['Tony', 'Steve'])
})

it('H3 caps final-line calls at maxReplies', async () => {
  const { receive, order, t } = setup(1)
  t.ask.mockResolvedValue('done\nSteve go')
  await receive('Tony')
  expect(order).toEqual(['Tony'])
})

it('H4 ignores a final alias from Tor', async () => {
  const { receive, order } = setup()
  await receive('note\nSteve go')
  expect(order).toEqual([])
})

it('R6 failed attempt consumes budget', async () => {
  const { receive, order, t } = setup(1)
  t.ask.mockRejectedValue(Error('oops'))
  await receive('All')
  expect(order).toEqual(['Tony'])
})

it('R8 ignores equal and older ids including stop', async () => {
  const { receive, order, sent, t } = setup()
  await receive('note', { messageId: 10 })
  await receive('All', { messageId: 10 })
  await receive('Tony', { messageId: 9 })
  await receive('/stop', { messageId: 8 })
  expect([order, sent]).toEqual([[], []])
  await receive('Tony', { messageId: 11 })
  expect(t.ask.mock.calls[0][0]).toBe('Tor: note\nTor: Tony')
})

it('R9 serializes work and resolves each receive after its send', async () => {
  const { receive, order, t, s } = setup()
  const first = Promise.withResolvers<string>()
  const last = Promise.withResolvers<void>()
  t.ask.mockReturnValueOnce(first.promise)
  s.send.mockReturnValueOnce(last.promise)
  const done: number[] = []
  const a = receive('Tony A').then(() => done.push(1))
  const b = receive('Steve B').then(() => done.push(2))
  const c = receive('Tony C').then(() => done.push(3))
  const all = Promise.all([a,b,c])
  await Promise.race([all, setImmediate()])
  expect([order, done]).toEqual([['Tony'], []])
  first.resolve('one')
  await settled(a)
  await setImmediate()
  expect([order, done]).toEqual([['Tony','Steve'], [1]])
  expect(s.ask.mock.calls[0][0]).toBe('Tor: Tony A\nTony: one\nTor: Steve B')
  last.resolve()
  await settled(all)
  expect(order).toEqual(['Tony','Steve','Tony'])
  expect(done).toEqual([1,2,3])
})

it('T6 R10 /stop ends typing even when ask ignores abort', async () => {
  vi.useFakeTimers()
  const slow = Promise.withResolvers<string>()
  try {
    const { receive, s } = setup()
    const typing = vi.fn(async () => {})
    s.ask.mockImplementationOnce(withTyping(() => slow.promise, typing))
    const work = receive('Steve hello')
    await vi.advanceTimersByTimeAsync(4000)
    expect(typing).toHaveBeenCalledTimes(2)
    await receive('/stop')
    expect(s.ask.mock.calls[0][1].aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(8000)
    expect(typing).toHaveBeenCalledTimes(2)
    await work
  } finally {
    slow.resolve('late')
    await vi.advanceTimersByTimeAsync(0)
    vi.useRealTimers()
  }
})

it.each(['/stop','/stop@Steve_bot'])('R10 interrupts with %s despite ignored signal', async command => {
  const { receive, order, sent, t, s } = setup()
  const slow = Promise.withResolvers<string>()
  s.ask.mockReturnValueOnce(slow.promise)
  const active = receive('Steve wait')
  await Promise.race([active, setImmediate()])
  const signal = s.ask.mock.calls[0][1]
  expect(signal.aborted).toBe(false)
  const queued = receive('Tony queued')
  await settled(Promise.all([active, queued, receive(command)]))
  expect(signal.aborted).toBe(true)
  expect(sent).toEqual(['Tony: หยุดแล้ว'])
  await settled(receive('Tony fresh'))
  expect(t.ask.mock.calls[0][0]).not.toMatch(/\/stop|queued|หยุดแล้ว/)
  expect(t.ask.mock.calls[0][1].aborted).toBe(false)
  slow.resolve('Tony late')
  await setImmediate()
  expect(order).toEqual(['Steve','Tony'])
  expect(sent).toEqual(['Tony: หยุดแล้ว','Tony: ok'])
})

it('R11 keeps private CLI error text out of logs', async () => {
  const { receive, t } = setup()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    t.ask.mockRejectedValueOnce(Error('PRIVATE_CLI_OUTPUT'))
    await receive('Tony hello')
    expect(t.ask).toHaveBeenCalledOnce()
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_CLI_OUTPUT')
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('(Error)'))
  } finally {
    log.mockRestore()
  }
})

it('R7 R11 retries unseen messages and keeps failures private', async () => {
  const { receive, sent, t, s } = setup()
  await receive('note')
  t.ask.mockRejectedValueOnce(Error('private'))
  await receive('All')
  expect(sent).toEqual(['Tony: เรียกไม่สำเร็จ ลองใหม่อีกทีนะ','Steve: ok'])
  expect(s.ask.mock.calls[0][0]).toBe('Tor: note\nTor: All')
  await receive('Tony retry')
  expect(t.ask.mock.calls[1][0]).toBe('Tor: note\nTor: All\nSteve: ok\nTor: Tony retry')
})

it('R11 failed send releases queue', async () => {
  const { receive, t, sent } = setup()
  t.send.mockRejectedValueOnce(Error('offline'))
  const first = receive('Tony').catch(() => undefined)
  await settled(Promise.all([first, receive('Steve')]))
  expect(t.send).toHaveBeenCalledWith('ok')
  expect(sent).toContain('Steve: ok')
})

it.each([4096, 4097, 10000])('R12 lossless UTF-16 chunks length %i', async size => {
  const { receive, t } = setup()
  const answer = size === 4096 ? 'a'.repeat(size) : ('a'.repeat(4095) + '😄').padEnd(size, 'b')
  t.ask.mockResolvedValue(answer)
  await receive('Tony')
  const parts = t.send.mock.calls.map(c => c[0])
  expect(parts.join('')).toBe(answer)
  for (const part of parts) {
    expect(part.length).toBeGreaterThan(0)
    expect(part.length).toBeLessThanOrEqual(4096)
    expect(part.isWellFormed()).toBe(true)
  }
})

it('R10 releases receive and subsequent work when an earlier send is pending', async () => {
  const { t, s, receive } = setup()
  const sending = Promise.withResolvers<void>()
  t.send.mockImplementationOnce(() => sending.promise)
  const first = receive('Tony hi')
  await setImmediate()
  expect(t.send).toHaveBeenCalledWith('ok')
  try {
    await settled(receive('/stop'))
    expect(t.send).toHaveBeenLastCalledWith('หยุดแล้ว')
    await settled(Promise.all([first, receive('Steve hi')]))
    expect(s.ask).toHaveBeenCalledOnce()
  } finally {
    sending.resolve()
  }
})
