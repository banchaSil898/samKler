import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const agents = [
  { name: 'Tony', aliases: ['T'], kind: 'claude' },
  { name: 'Steve', aliases: ['S'], kind: 'codex' },
] satisfies { name: string; aliases: string[]; kind: 'claude' | 'codex' }[]
const everyone = ['พวกมึง', 'เฮ้พวก', 'both']
const initial = () => ({ Tony: { model: 'Opus', effort: 'low' }, Steve: { effort: 'high' } })
const tony = 'Tony: model Opus · effort low'
const steve = 'Steve: model ค่าเริ่มต้น · effort high'

async function setup() {
  const { settingsCommand } = await import('../src/settings.ts')
  const settings = initial()
  return { settings, send: (text: string) => settingsCommand(text, agents, everyone, settings) }
}

it('T6-M4 queries and ordinary chat leave settings intact', async () => {
  const { send, settings } = await setup()
  for (const text of ['/models', 'hello /model', 'hello\n/model Tony X', '/effort T low\nmore'])
    expect(send(text)).toBeUndefined()
  for (const text of ['/model', '/effort']) expect(send(text)).toBe(tony + '\n' + steve)
  expect(send('/MODEL @t')).toBe(tony)
  expect(send('/effort Steve')).toBe(steve)
  expect(settings).toEqual(initial())
})

it('T6-M4-disk reports effective defaults for invalid hand-edited fields', async () => {
  const { loadSettings, settingsCommand } = await import('../src/settings.ts')
  const dir = mkdtempSync(join(tmpdir(), 'samkler-settings-'))
  try {
    const path = join(dir, 'settings.json')
    writeFileSync(path, JSON.stringify({ Steve: { model: { toString: null }, effort: 'high&bad' } }))
    expect(settingsCommand('/model Steve', agents, everyone, loadSettings(path)))
      .toBe('Steve: model ค่าเริ่มต้น · effort ค่าเริ่มต้น')
  } finally {
    rmSync(dir, { recursive: true })
  }
})

it('T6-M5 updates canonical keys, preserves model case and clears one field', async () => {
  const { settingsCommand } = await import('../src/settings.ts')
  const settings = {}
  const send = (text: string) => settingsCommand(text, agents, everyone, settings)
  expect(send('/MoDel @sTeVe GPT_5.2-X')).toBe('Steve: model GPT_5.2-X · effort ค่าเริ่มต้น')
  expect(send('/EFFORT s ULtra')).toBe('Steve: model GPT_5.2-X · effort ultra')
  expect(settings).toEqual({ Steve: { model: 'GPT_5.2-X', effort: 'ultra' } })
  expect(send('/model Steve default')).toBe('Steve: model ค่าเริ่มต้น · effort ultra')
  expect(send('/effort @S default')).toBe('Steve: model ค่าเริ่มต้น · effort ค่าเริ่มต้น')
  expect(send('/model Tony Opus')).toBe('Tony: model Opus · effort ค่าเริ่มต้น')
  expect(send('/effort t MAX')).toBe('Tony: model Opus · effort max')
})

it('T6-M6 everyone updates effort or clears either field', async () => {
  const { send, settings } = await setup()
  for (const [target, effort] of [['พวกมึง', 'medium'], ['เฮ้พวก', 'high'], ['both', 'low'], ['@both', 'xhigh']]) {
    expect(send('/effort ' + target + ' ' + effort)?.trim()).toBeTruthy()
    expect(settings).toEqual({ Tony: { model: 'Opus', effort }, Steve: { effort } })
  }
  send('/model both default')
  expect(settings).toEqual({ Tony: { effort: 'xhigh' }, Steve: { effort: 'xhigh' } })
  send('/effort @both default')
  expect(send('/model')).toBe(['Tony', 'Steve'].map(name => name + ': model ค่าเริ่มต้น · effort ค่าเริ่มต้น').join('\n'))
})

it('T6-M7 refuses invalid commands atomically even with Steve first', async () => {
  const { settingsCommand } = await import('../src/settings.ts')
  for (const text of ['/model both opus', '/effort both ultra', '/model nobody x', '/effort T ultra',
    '/effort S huge', '/model T -flag', '/model S a&b', '/model T ' + 'a'.repeat(65), '/model T x y', '/effort S low extra']) {
    const settings = initial()
    expect(settingsCommand(text, agents.toReversed(), everyone, settings)?.trim(), text).toBeTruthy()
    expect(settings, text).toEqual(initial())
  }
})

it('T6-M8-file tolerates missing or malformed data, drops invalid entries and round trips JSON', async () => {
  const { loadSettings, saveSettings } = await import('../src/settings.ts')
  const dir = mkdtempSync(join(tmpdir(), 'samkler-settings-'))
  try {
    const path = join(dir, 'settings.json')
    expect(loadSettings(path)).toEqual({})
    for (const raw of ['{', 'null', '[{}]', '"text"', '42']) {
      writeFileSync(path, raw)
      expect(loadSettings(path)).toEqual({})
    }
    writeFileSync(path, JSON.stringify({ ...initial(), a: null, b: [], c: 'x', d: 1 }))
    expect(loadSettings(path)).toEqual(initial())
    saveSettings(path, initial())
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(initial())
    expect(loadSettings(path)).toEqual(initial())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
