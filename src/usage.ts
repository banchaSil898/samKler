import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Run } from './cli.ts'

export type UsageOptions = {
  claudeName: string
  codexName: string
  run: Run
  sessionsDir: string
}

type Limit = { used_percent: number; window_minutes: number; resets_at: number }

const CLAUDE_ARGS = [
  '-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config',
  '--setting-sources', '', '--no-session-persistence',
]

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function formatTime(ms: number) {
  const part = Object.fromEntries(clock.formatToParts(ms).map(({ type, value }) => [type, value]))
  return `${Number(part.day)}/${Number(part.month)} ${part.hour}:${part.minute}`
}

async function claudeUsage(run: Run) {
  // The CLI answers /usage itself, without calling a model.
  const reply = JSON.parse(await run('claude', CLAUDE_ARGS, '/usage', AbortSignal.timeout(20_000)))
  const read = (heading: string, label: string) => {
    const line = String(reply.result).split('\n').find(line => line.startsWith(heading))
    const used = line?.match(/([\d.]+)% used/)?.[1]
    const reset = line?.match(/· resets ((?:[A-Z][a-z]{2} \d{1,2}, )?\d{1,2}(?::\d{2})?[ap]m)\b/)?.[1]
    if (reply.is_error || !used || (line?.includes('resets') && !reset)) throw new Error('Claude usage format changed')
    return `${label} ${used}%${reset ? ` (รีเซ็ต ${reset})` : ''}`
  }
  return [read('Current session:', '5 ชม.'), read('Current week (all models):', 'สัปดาห์')].join(' | ')
}

function formatLimit({ used_percent, window_minutes, resets_at }: Limit) {
  if (![used_percent, window_minutes, resets_at].every(Number.isFinite)) throw new Error('Codex usage format changed')
  const label = window_minutes === 10080 ? 'สัปดาห์' : `${window_minutes / 60} ชม.`
  const reset = resets_at * 1000
  return reset <= Date.now() ? `${label} รีเซ็ตแล้ว` : `${label} ${used_percent}% (รีเซ็ต ${formatTime(reset)})`
}

// Codex has no usage command for scripts, but logs its limits after every turn.
async function codexUsage(sessionsDir: string) {
  const names = (await readdir(sessionsDir, { recursive: true })).filter(name => name.endsWith('.jsonl'))
  const files = await Promise.all(names.map(async name => {
    const path = join(sessionsDir, name)
    return { path, changed: (await stat(path)).mtimeMs }
  }))
  for (const { path } of files.sort((a, b) => b.changed - a.changed)) {
    for (const line of (await readFile(path, 'utf8')).split('\n').reverse()) {
      if (!line.includes('"rate_limits"')) continue
      try {
        const { timestamp, payload } = JSON.parse(line)
        const limits: Limit[] = [payload.rate_limits.primary, payload.rate_limits.secondary].filter(Boolean)
        if (limits.length) {
          return [...limits.map(formatLimit), `ข้อมูลเมื่อ ${formatTime(Date.parse(timestamp))}`].join(' | ')
        }
      } catch {
        // A line may be half-written or carry no limits: keep looking.
      }
    }
  }
  throw new Error('no Codex usage found')
}

export function createUsage({ claudeName, codexName, run, sessionsDir }: UsageOptions) {
  const report = (name: string, usage: Promise<string>) =>
    usage.then(text => `${name}: ${text}`, () => `${name}: ดูไม่ได้ตอนนี้`)
  return async () => (await Promise.all([
    report(claudeName, claudeUsage(run)),
    report(codexName, codexUsage(sessionsDir)),
  ])).join('\n')
}
