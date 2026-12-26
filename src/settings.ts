import { readFileSync, writeFileSync } from 'node:fs'
import { EFFORTS, isModel, type Setting } from './cli.ts'

export type Settings = Record<string, Setting>
type Member = { name: string; aliases: string[]; kind: keyof typeof EFFORTS }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Kept apart from the chat state, so /new leaves it alone. The CLI adapters check each value before using it.
export function loadSettings(path: string): Settings {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, setting]) => isRecord(setting))) as Settings
  } catch {
    return {}
  }
}

export function saveSettings(path: string, settings: Settings) {
  writeFileSync(path, JSON.stringify(settings))
}

// Returns the reply for /model and /effort, or undefined for any other text.
export function settingsCommand(text: string, agents: Member[], everyone: string[], settings: Settings) {
  const [, command, rest = ''] = /^\/(model|effort)(?:[^\S\n]+(.*))?$/i.exec(text.trim()) ?? []
  if (!command) return
  const key = command.toLowerCase() as keyof Setting
  const [target, value, extra] = rest.split(/\s+/).filter(Boolean)
  const is = (name: string) => name.toLowerCase() === target.replace(/^@/, '').toLowerCase()
  const all = target !== undefined && everyone.some(is)
  const chosen = !target || all ? agents : agents.filter(agent => [agent.name, ...agent.aliases].some(is))
  const usage = [
    'ใช้ /model <ชื่อ> <รุ่น|default> หรือ /effort <ชื่อ|both> <ระดับ|default>',
    ...agents.map(agent => `effort ของ ${agent.name}: ${EFFORTS[agent.kind].join(' ')}`),
  ].join('\n')
  if (!chosen.length || extra) return usage

  if (value) {
    const clear = value.toLowerCase() === 'default'
    const next = key === 'effort' ? value.toLowerCase() : value
    // Check every target before changing any, so a refusal leaves nothing half done.
    const valid = clear || (key === 'model'
      ? !all && isModel(next)
      : chosen.every(agent => EFFORTS[agent.kind].includes(next)))
    if (!valid) return usage
    for (const { name } of chosen) {
      // Mutated in place: the running adapters hold these objects.
      const setting = settings[name] ??= {}
      if (clear) delete setting[key]
      else setting[key] = next
    }
  }

  // Show what will really be used: a hand-edited value the adapters drop reads as the default.
  return chosen.map(({ name, kind }) => {
    const { model, effort } = settings[name] ?? {}
    const shown = EFFORTS[kind].includes(effort!) ? effort : 'ค่าเริ่มต้น'
    return `${name}: model ${isModel(model) ? model : 'ค่าเริ่มต้น'} · effort ${shown}`
  }).join('\n')
}
