import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Run } from '../src/cli.ts'
import { createUsage } from '../src/usage.ts'

const result = [
  'Current session: 34% used · 2h 43m of 5h · resets Dec 17, 7:50pm (Asia/Bangkok)',
  'Current week (all models): 9% used · day 2 of 7 · resets Dec 23, 12am (Asia/Bangkok)',
].join('\n')
const tony = 'Tony: 5 ชม. 34% (รีเซ็ต Dec 17, 7:50pm) | สัปดาห์ 9% (รีเซ็ต Dec 23, 12am)'
const short = '5 ชม. 12% (รีเซ็ต 17/12 21:32)'
const week = 'สัปดาห์ 9% (รีเซ็ต 24/12 11:14)'
const stamp = 'ข้อมูลเมื่อ 17/12 17:32'
const steve = `Steve: ${short} | ${week} | ${stamp}`
const primary = { used_percent: 12, window_minutes: 300, resets_at: 1797517934 }
const secondary = { used_percent: 9, window_minutes: 10080, resets_at: 1798085697 }
function event(rate_limits: unknown) {
  return JSON.stringify({ timestamp: '2026-12-17T10:32:05.793Z', type: 'event_msg',
    payload: { type: 'token_count', rate_limits } })
}
const valid = event({ primary, secondary })

it.each(['used_percent', 'window_minutes', 'resets_at'])('U4 rejects session text in %s', async field => {
  const { usage, file } = setup()
  file(event({ primary: { ...primary, [field]: 'PRIVATE_SESSION' } }))
  await expect(usage()).resolves.toBe(tony + '\nSteve: ดูไม่ได้ตอนนี้')
})

it('U4 rejects error text in place of a reset date', async () => {
  const { usage, file, run } = setup()
  file(valid)
  run.mockResolvedValue(JSON.stringify({ is_error: false,
    result: result.replace('Dec 17, 7:50pm', 'PRIVATE_ERROR') }))
  await expect(usage()).resolves.toBe('Tony: ดูไม่ได้ตอนนี้\n' + steve)
})

let root: string
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

function setup() {
  root = mkdtempSync(join(tmpdir(), 'samkler-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-17T11:00:00Z'))
  const sessionsDir = join(root, 'sessions')
  const run = vi.fn<Run>().mockResolvedValue(JSON.stringify({ is_error: false, result }))
  const usage = createUsage({ run, sessionsDir, claudeName: 'Tony', codexName: 'Steve' })
  function file(content: string, name = '2026/12/17/log.jsonl', time = 200) {
    const path = join(sessionsDir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content + '\n')
    utimesSync(path, time, time)
  }
  return { run, usage, file }
}

it('T3-B3b U2 runs isolated Claude /usage with its own 20000 ms timeout', async () => {
  const { run, usage, file } = setup()
  const timer = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  file(valid)
  await usage()
  expect(run).toHaveBeenCalledExactlyOnceWith('claude', expect.any(Array), '/usage', expect.any(AbortSignal))
  expect(timeout).toHaveBeenCalledExactlyOnceWith(20_000)
  expect(run.mock.calls[0][3]).toBe(timer.signal)
  const args = run.mock.calls[0][1]
  expect(args).toEqual(expect.arrayContaining(['-p','--strict-mcp-config','--no-session-persistence']))
  for (const [flag, value] of [['--output-format','json'], ['--tools',''], ['--setting-sources','']]) {
    expect(args).toContain(flag)
    expect(args[args.indexOf(flag)+1]).toBe(value)
  }
})

it('U2 accepts decimals without reset text', async () => {
  const { run, usage, file } = setup()
  file(valid)
  run.mockResolvedValue(JSON.stringify({ is_error: false,
    result: result.replace(/ · resets .*/g, '').replaceAll('%', '.5%') }))
  expect(await usage()).toBe('Tony: 5 ชม. 34.5% | สัปดาห์ 9.5%\n' + steve)
})

it('U3 selects latest usable line by file mtime recursively', async () => {
  const { usage, file } = setup()
  const stale = event({ primary: { ...primary, used_percent: 88 } })
  file(stale, 'z.jsonl', 100)
  file(stale, 'a.jsonl', 120)
  file([stale, valid, '{', event(null), event({ primary: null, secondary: null })].join('\n'))
  file(event({}), 'new.jsonl', 300)
  file(stale, 'ignore.txt', 400)
  expect(await usage()).toBe(tony + '\n' + steve)
})

it.each([
  [event({ primary, secondary: null }), short],
  [event({ primary: null, secondary }), week],
  [event({ primary: { ...primary, resets_at: 1797500000 }, secondary }), '5 ชม. รีเซ็ตแล้ว | ' + week],
])('U3 %s', async (line, expected) => {
  const { usage, file } = setup()
  file(line)
  expect(await usage()).toBe(tony + '\nSteve: ' + expected + ' | ' + stamp)
})

it.each(['reject', '{', JSON.stringify({ is_error: true, result }),
  JSON.stringify({ is_error: false, result: 'unknown' })])('U4 preserves Steve on Claude failure %#', async stdout => {
  const { usage, file, run } = setup()
  file(valid)
  if (stdout === 'reject') run.mockRejectedValue(Error('private'))
  else run.mockResolvedValue(stdout)
  await expect(usage()).resolves.toBe('Tony: ดูไม่ได้ตอนนี้\n' + steve)
})

it.each(['missing', 'broken'])('U4 preserves Tony with %s sessions', async mode => {
  const { usage, file } = setup()
  if (mode === 'broken') file('{\n' + event(null))
  await expect(usage()).resolves.toBe(tony + '\nSteve: ดูไม่ได้ตอนนี้')
})
