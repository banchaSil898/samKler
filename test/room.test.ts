import { expect, expectTypeOf, it, vi } from 'vitest'
import type { Agent, Incoming, Line, RoomOptions } from '../src/room.ts'
import { format } from 'node:util'
import { createRoom } from '../src/room.ts'
import { setImmediate } from 'node:timers/promises'

expectTypeOf<Incoming>().toEqualTypeOf<{ text: string }>()
expectTypeOf<RoomOptions>().not.toHaveProperty('ownerId')
expectTypeOf<RoomOptions>().not.toHaveProperty('chatId')
expectTypeOf<Agent>().not.toHaveProperty('botId')

function setup(maxReplies = 4, persistence: Pick<RoomOptions, 'history' | 'seen' | 'save'> = {}) {
  const order: string[] = []
  const sent: string[] = []
  function agent(name: string, ...aliases: string[]) {
    const ask = vi.fn<Agent['ask']>().mockResolvedValue('ok')
    return {
      name, aliases, ask,
      send: vi.fn<Agent['send']>(async text => { sent.push(name + ': ' + text) }),
    }
  }
  const t = agent('Tony', 'Tony', 'โทนี่', 'T2')
  const s = agent('Steve', 'Steve', 'สตีฟ')
  const agents = [t, s].map(a => ({
    ...a,
    ask(prompt: string, signal: AbortSignal) {
      order.push(a.name)
      return a.ask(prompt, signal)
    },
  }))
  const usage = vi.fn(async () => 'report')
  const room = createRoom({ everyone: ['All', 'ทุกคน'], agents, maxReplies, usage, ...persistence })
  const receive = (text: string) => room.receive({ text })
  return { receive, order, sent, t, s, usage }
}

// Allow all pending promise continuations to run without sleeping.
async function settled<T>(work: Promise<T>) {
  return Promise.race([work, setImmediate().then(() => { throw Error('receive still pending') })])
}

const tor = (text: string): Line => ({ name: 'Tor', text })

function recording(history?: Line[], seen?: RoomOptions['seen']) {
  const saved: Line[][] = []
  const offsets: Record<string, number>[] = []
  return { saved, offsets, ...setup(2, { history, seen, save(lines, current) {
    saved.push(structuredClone(lines))
    offsets.push(structuredClone(current))
  } }) }
}

it('P1 starts with the supplied history and leaves it intact', async () => {
  const history = [tor('ก่อนหน้า')]
  const { receive, t } = setup(2, { history })
  await receive('Tony ต่อ')
  expect(history).toEqual([tor('ก่อนหน้า')])
  expect(t.ask.mock.calls[0][0]).toBe('Tor: ก่อนหน้า\nTor: Tony ต่อ')
})

it('P2a S4 saves every full prefix and both successful asks before delivery', async () => {
  const history = Array.from({ length: 51 }, (_, i) => tor(String(i)))
  const { receive, t, s, saved, offsets } = recording(history)
  t.ask.mockResolvedValue('one')
  s.ask.mockResolvedValue('two')
  const added = [tor('note'), tor('All'), { name: 'Tony', text: 'one' }, { name: 'Steve', text: 'two' }]
  await receive('note')
  await receive('All')
  const prefixes = [1, 2, 2, 3, 3, 4]
  expect(saved).toHaveLength(prefixes.length)
  saved.forEach((lines, i) => expect(lines).toEqual([...history, ...added.slice(0, prefixes[i])]))
  expect(offsets).toEqual([{}, {}, { Tony: 53 }, { Tony: 53 }, { Tony: 53, Steve: 54 }, { Tony: 53, Steve: 54 }])
})

it('P2b never saves commands', async () => {
  const save = vi.fn()
  const { receive } = setup(2, { save })
  await receive('/usage')
  await receive('/stop')
  expect(save).not.toHaveBeenCalled()
})

it('P2c S4 saves only Tor and the successful ask when delivery fails', async () => {
  const { receive, t, s, sent, saved, offsets } = recording()
  t.ask.mockRejectedValueOnce(Error('offline'))
  const answer = 'x'.repeat(4097)
  s.ask.mockResolvedValue(answer)
  s.send.mockRejectedValueOnce(Error('offline'))
  await receive('All')
  expect(sent).toEqual(['Tony: เรียกไม่สำเร็จ ลองใหม่อีกทีนะ'])
  expect(s.send).toHaveBeenCalledOnce()
  expect(s.send.mock.calls[0][0]).toBe(answer)
  expect(saved).toEqual([[tor('All')], [tor('All')]])
  expect(offsets).toEqual([{}, { Steve: 1 }])
})

it('P2d saves Tor before ask and excludes queued work cleared by /stop', async () => {
  const { receive, t, saved } = recording()
  const slow = Promise.withResolvers<string>()
  let atAsk = -1
  t.ask.mockImplementationOnce(() => {
    atAsk = saved.length
    return slow.promise
  })
  const active = receive('Tony wait')
  await setImmediate()
  const queued = receive('queued')
  await settled(Promise.all([active, queued, receive('/stop')]))
  slow.resolve('late')
  await setImmediate()
  expect(atAsk).toBe(1)
  expect(saved).toEqual([[tor('Tony wait')]])
})

it('P2e S4 survives save failures on both speakers and ask without losing or logging chat', async () => {
  const fail = () => { throw Error('PRIVATE_ERROR') }
  const save = vi.fn().mockImplementationOnce(fail).mockImplementationOnce(fail).mockImplementationOnce(fail)
  const { receive, t, s, sent } = setup(2, { save })
  t.ask.mockResolvedValue('PRIVATE_ANSWER')
  const logs: string[] = []
  const spies = (['error', 'warn', 'log', 'info', 'debug'] as const).map(method =>
    vi.spyOn(console, method).mockImplementation((...args) => { logs.push(format(...args)) }))
  try {
    await settled(Promise.all([receive('Tony PRIVATE_INPUT'), receive('Steve')]))
    expect(sent).toEqual(['Tony: PRIVATE_ANSWER', 'Steve: ok'])
    expect(s.ask.mock.calls[0][0]).toBe('Tor: Tony PRIVATE_INPUT\nTony: PRIVATE_ANSWER\nTor: Steve')
    expect(logs.join('\n')).not.toContain('PRIVATE_')
    expect(save).toHaveBeenCalledTimes(6)
    expect(save).toHaveBeenLastCalledWith([
      tor('Tony PRIVATE_INPUT'), { name: 'Tony', text: 'PRIVATE_ANSWER' }, tor('Steve'), { name: 'Steve', text: 'ok' },
    ], { Tony: 1, Steve: 3 })
  } finally {
    spies.forEach(spy => spy.mockRestore())
  }
})

it('P3a replays the latest 50 on first ask and slides the window on retry', async () => {
  const { receive, t } = setup()
  const notes = Array.from({ length: 50 }, (_, i) => 'note ' + i)
  for (const note of notes) await receive(note)
  t.ask.mockRejectedValueOnce(Error('offline'))
  await receive('Tony A')
  await receive('Tony B')
  const lines = notes.map(text => 'Tor: ' + text)
  expect(t.ask.mock.calls.map(c => c[0])).toEqual([
    [...lines.slice(1), 'Tor: Tony A'].join('\n'),
    [...lines.slice(2), 'Tor: Tony A', 'Tor: Tony B'].join('\n'),
  ])
})

it('P3b successful ask switches to uncapped R7 even if send fails', async () => {
  const { receive, t } = setup()
  t.send.mockRejectedValueOnce(Error('offline'))
  await receive('Tony A')
  const notes = Array.from({ length: 50 }, (_, i) => 'note ' + i)
  for (const note of notes) await receive(note)
  await receive('Tony B')
  expect(t.ask.mock.calls[1][0]).toBe([...notes, 'Tony B'].map(text => 'Tor: ' + text).join('\n'))
})

it('P3c includes self at exactly 50 lines and again after a failed ask', async () => {
  const notes = Array.from({ length: 48 }, (_, i) => tor('note ' + i))
  const history = [...notes, { name: 'Tony', text: 'old answer' }]
  const { receive, t } = setup(2, { history })
  t.ask.mockRejectedValueOnce(Error('offline'))
  await receive('Tony A')
  await receive('Tony B')
  const lines = [...notes.map(n => 'Tor: ' + n.text), 'Tony: old answer', 'Tor: Tony A']
  expect(t.ask.mock.calls.map(c => c[0])).toEqual([lines.join('\n'), [...lines.slice(1), 'Tor: Tony B'].join('\n')])
})

it('P4 restarts with both agents replaying their own lines once, then applying R7', async () => {
  const first = recording()
  first.t.ask.mockResolvedValue('one')
  first.s.ask.mockResolvedValue('two')
  await first.receive('All A')
  const { receive, t, s } = setup(2, { history: first.saved.at(-1) })
  t.ask.mockResolvedValue('three')
  s.ask.mockResolvedValue('four')
  await receive('All B')
  await receive('All C')
  const replay = 'Tor: All A\nTony: one\nSteve: two\nTor: All B'
  expect.soft(t.ask.mock.calls.map(c => c[0])).toEqual([replay, 'Steve: four\nTor: All C'])
  expect(s.ask.mock.calls.map(c => c[0])).toEqual([replay + '\nTony: three', 'Tor: All C\nTony: three'])
})

const gone = Object.assign(Error('PRIVATE_SESSION'), { name: 'SessionGone' })

it('S3 retries a caught-up agent once with P3 replay without spending another reply', async () => {
  const notes = Array.from({ length: 50 }, (_, i) => tor(String(i)))
  const { receive, t, order, sent } = setup(2, { history: notes })
  await receive('Tony first')
  t.ask.mockRejectedValueOnce(gone)
  await receive('All')
  expect(order).toEqual(['Tony', 'Tony', 'Tony', 'Steve'])
  expect(t.ask.mock.calls[1][0]).toBe('Tor: All')
  const replay = [...notes.slice(3).map(n => 'Tor: ' + n.text), 'Tor: Tony first', 'Tony: ok', 'Tor: All']
  expect(t.ask.mock.calls[2][0]).toBe(replay.join('\n'))
  expect(sent).toEqual(['Tony: ok', 'Tony: ok', 'Steve: ok'])
  await receive('Tony next')
  expect(t.ask.mock.calls[3][0]).toBe('Steve: ok\nTor: Tony next')
})

it('S3 R11 failed retry drops only that agent from seen until a successful replay', async ({ onTestFinished }) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => { log.mockRestore() })
  const { receive, t, sent, offsets } = recording()
  await receive('All')
  t.ask.mockRejectedValueOnce(gone).mockRejectedValueOnce(gone)
  await receive('Tony lost')
  expect(t.ask).toHaveBeenCalledTimes(3)
  expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_SESSION')
  expect(sent).toEqual(['Tony: ok', 'Steve: ok', 'Tony: เรียกไม่สำเร็จ ลองใหม่อีกทีนะ'])
  await receive('note')
  expect(offsets.at(-1)).toEqual({ Steve: 2 })
  await receive('Tony retry')
  expect(t.ask.mock.calls[3][0]).toBe('Tor: All\nTony: ok\nSteve: ok\nTor: Tony lost\nTor: note\nTor: Tony retry')
  expect(offsets.at(-1)).toEqual({ Tony: 6, Steve: 2 })
})

it('S3 R11 never retries a fresh agent or a different error on a caught-up agent', async () => {
  const { receive, t, s, order, sent } = setup()
  await receive('Steve')
  t.ask.mockRejectedValueOnce(gone)
  s.ask.mockRejectedValueOnce(Error('SessionGone'))
  await receive('All')
  expect(order).toEqual(['Steve', 'Tony', 'Steve'])
  expect(sent.slice(1)).toEqual(['Tony: เรียกไม่สำเร็จ ลองใหม่อีกทีนะ', 'Steve: เรียกไม่สำเร็จ ลองใหม่อีกทีนะ'])
})

it('S4 resumes only named agents at their R7 offset without mutating inputs', async () => {
  const history = [tor('old'), { name: 'Tony', text: 'one' }, { name: 'Steve', text: 'two' }]
  const seen = { Tony: 1 }
  const before = structuredClone({ history, seen })
  const { receive, t, s, offsets } = recording(history, seen)
  await receive('All')
  expect(t.ask.mock.calls[0][0]).toBe('Steve: two\nTor: All')
  expect(s.ask.mock.calls[0][0]).toBe('Tor: old\nTony: one\nSteve: two\nTor: All\nTony: ok')
  expect(offsets).toEqual([{ Tony: 1 }, { Tony: 4 }, { Tony: 4 }, { Tony: 4, Steve: 5 }, { Tony: 4, Steve: 5 }])
  expect({ history, seen }).toEqual(before)
})

it('S4 accepts zero and end offsets and does not cap resumed prompts at 50', async () => {
  const history = Array.from({ length: 51 }, (_, i) => tor(String(i)))
  const { receive, t, s } = setup(2, { history, seen: { Tony: 0, Steve: 51 } })
  await receive('All')
  expect(t.ask.mock.calls[0][0]).toBe([...history, tor('All')].map(n => 'Tor: ' + n.text).join('\n'))
  expect(s.ask.mock.calls[0][0]).toBe('Tor: All\nTony: ok')
})

it.each(['/usage', '/UsAgE now'])('G4 U1 routes %s once outside history', async text => {
  const { receive, usage, sent, order, t } = setup()
  await receive(text)
  expect(usage).toHaveBeenCalledTimes(1)
  expect(sent).toEqual(['Tony: report'])
  expect(order).toEqual([])
  await receive('Tony')
  expect(t.ask.mock.calls[0][0]).toBe('Tor: Tony')
})

it.each(['/stop@Steve_bot', '/UsAgE@Tony_bot', '/stopx', '/usagex'])(
  'G4 U1 records %s as plain text without interrupting work', async text => {
    const { receive, usage, sent, order, t, saved } = recording()
    const slow = Promise.withResolvers<string>()
    t.ask.mockReturnValueOnce(slow.promise)
    const active = receive('Tony wait')
    await setImmediate()
    const line = receive(text)
    slow.resolve('done')
    await settled(Promise.all([active, line]))
    expect.soft(t.ask.mock.calls[0][1].aborted).toBe(false)
    expect.soft(usage).not.toHaveBeenCalled()
    expect.soft(saved.at(-1)).toEqual([tor('Tony wait'), { name: 'Tony', text: 'done' }, tor(text)])
    expect(order).toEqual(['Tony'])
    expect(sent).toEqual(['Tony: done'])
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

it('G1 processes identical terminal lines twice', async () => {
  const { receive, t, order, sent } = setup()
  await receive('Tony hi')
  await receive('Tony hi')
  expect(order).toEqual(['Tony', 'Tony'])
  expect(t.ask.mock.calls.map(([prompt]) => prompt)).toEqual(['Tor: Tony hi', 'Tor: Tony hi'])
  expect(sent).toEqual(['Tony: ok', 'Tony: ok'])
})

it('G1 G2 ignores legacy IDs even when a reply matches a bot and message IDs repeat', async () => {
  const { t, usage } = setup()
  const options = { ownerId: 1, chatId: 2, agents: [{ ...t, botId: 3 }], everyone: [], maxReplies: 1, usage }
  const room = createRoom(options)
  const note = { fromId: 1, chatId: 2, messageId: 4, replyToId: 3, text: 'note' }
  await room.receive(note)
  expect(t.ask).not.toHaveBeenCalled()
  await room.receive({ ...note, text: 'Tony hi' })
  const next = { ...note, fromId: 5, chatId: 6, messageId: 7, text: 'Tony next' }
  await room.receive(next)
  expect(t.ask.mock.calls.map(([prompt]) => prompt)).toEqual(['Tor: note\nTor: Tony hi', 'Tor: Tony next'])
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

it('G2 R5 R7 keeps unaddressed lines silent and delivers unseen context per agent in order, excluding self', async () => {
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

it.each(['/stop', '/StOp now'])('G4 R10 interrupts with %s despite ignored signal', async command => {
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
  expect(t.ask.mock.calls[0][0]).not.toMatch(/\/stop|queued|หยุดแล้ว/i)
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

it('G6 R11 failed send releases queue and logs without mentioning Telegram', async ({ onTestFinished }) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => { log.mockRestore() })
  const { receive, t, sent } = setup()
  t.ask.mockResolvedValueOnce('PRIVATE_ANSWER')
  t.send.mockRejectedValueOnce(Error('PRIVATE_ERROR'))
  const first = receive('Tony PRIVATE_INPUT')
  await settled(Promise.all([first, receive('Steve')]))
  expect(t.send).toHaveBeenCalledWith('PRIVATE_ANSWER')
  expect(sent).toContain('Steve: ok')
  expect(log).toHaveBeenCalled()
  expect(log.mock.calls.map(args => format(...args)).join('\n')).not.toMatch(/telegram|PRIVATE_/i)
})

it.each([4096, 4097, 10000])('G3 sends all %i UTF-16 units in a single call', async size => {
  const { receive, t } = setup()
  const answer = size === 4096 ? 'a'.repeat(size) : ('a'.repeat(4095) + '😄').padEnd(size, 'b')
  t.ask.mockResolvedValue(answer)
  await receive('Tony')
  expect(t.send).toHaveBeenCalledOnce()
  expect(t.send.mock.calls[0][0]).toBe(answer)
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
