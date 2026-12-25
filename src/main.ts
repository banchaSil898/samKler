#!/usr/bin/env node
import { mkdirSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearLine, createInterface, cursorTo } from 'node:readline'
import { styleText } from 'node:util'
import { createClaude, createCodex, createRun, isUuid, killChildren, type SessionStore } from './cli.ts'
import { createRoom, type Agent, type Line } from './room.ts'
import { acquireLock, archiveState, chatDir, loadState, saveState, type State } from './state.ts'
import { createLineJoiner } from './terminal.ts'
import { createUsage } from './usage.ts'

type AgentConfig = { name: string; aliases: string[]; persona: string; color: Parameters<typeof styleText>[0] }
type Config = { everyone: string[]; maxReplies: number; claude: AgentConfig; codex: AgentConfig }

const config: Config = JSON.parse(readFileSync(new URL('../samkler.config.json', import.meta.url), 'utf8'))
const folder = process.cwd()
const dir = chatDir(folder, homedir())
let release: () => void
try {
  release = acquireLock(dir)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
// Registered right after locking, so any later failure still releases the folder.
process.on('exit', () => {
  killChildren()
  release()
})
const statePath = join(dir, 'state.json')

// shortcut: T1 runs the CLIs in an empty folder so they neither read the project nor load its CLAUDE.md/AGENTS.md, T2 switches to the chat's folder.
const workspace = join(tmpdir(), 'samkler-workspace')
mkdirSync(workspace, { recursive: true })
const run = createRun(workspace)
const usage = createUsage({ claudeName: config.claude.name, codexName: config.codex.name, run, sessionsDir: join(homedir(), '.codex', 'sessions') })

const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'Tor> ' })
// Print above the prompt and keep whatever Tor is typing.
function print(text: string) {
  clearLine(process.stdout, 0)
  cursorTo(process.stdout, 0)
  process.stdout.write(text + '\n')
  rl.prompt(true)
}

const members = [
  { config: config.claude, create: createClaude },
  { config: config.codex, create: createCodex },
]
const format = ({ name, text }: Line) => {
  const color = members.find(member => member.config.name === name)?.config.color ?? 'yellow'
  return `${styleText(color, name + ':')} ${text}`
}

let room: ReturnType<typeof createRoom>
let stopSaving = () => {}

function start(state: State) {
  stopSaving()
  let saving = true
  stopSaving = () => { saving = false }
  const stores = new Map<string, SessionStore>()
  const agents: Agent[] = members.map(({ config: { name, aliases, persona }, create }) => {
    const store: SessionStore = isUuid(state.sessions[name]) ? { session: state.sessions[name] } : {}
    stores.set(name, store)
    const ask = create(persona, run, store)
    return {
      name,
      aliases,
      ask: (prompt, signal) => {
        print(styleText('dim', `${name} กำลังคิด...`))
        return ask(prompt, signal)
      },
      send: async text => print(format({ name, text })),
    }
  })
  // An offset only means something with the CLI session that saw those lines.
  const seen = Object.fromEntries(Object.entries(state.seen).filter(([name]) => isUuid(state.sessions[name])))
  room = createRoom({
    everyone: config.everyone,
    maxReplies: config.maxReplies,
    agents,
    usage,
    history: state.history,
    seen,
    save: (history, seen) => {
      // A room replaced by /new may still finish a line; it must not overwrite the new chat.
      if (!saving) return
      const sessions = Object.fromEntries([...stores].flatMap(([name, store]) => store.session ? [[name, store.session]] : []))
      saveState(statePath, { history, seen, sessions })
    },
  })
}

let busy = 0
function send(text: string) {
  busy++
  room.receive({ text })
    .catch(error => console.error(error instanceof Error ? error.name : 'unknown error'))
    .finally(() => { busy-- })
}

function quit() {
  killChildren()
  release()
  process.exit(0)
}

rl.on('line', createLineJoiner(text => {
  const command = text.trim().toLowerCase()
  if (command === '/exit' || command === '/quit') return quit()
  if (command === '/new') {
    if (busy) send('/stop')
    stopSaving()
    archiveState(statePath)
    start(loadState(statePath))
    return print('เริ่มเรื่องใหม่แล้ว เรื่องเก่าเก็บสำรองไว้')
  }
  send(text)
}))
// Ctrl+C stops the AIs first, and quits only when nothing is running.
rl.on('SIGINT', () => busy ? send('/stop') : quit())
rl.on('close', quit)

const state = loadState(statePath)
start(state)
const { claude, codex } = config
console.log(styleText('bold', `SamKler · ${folder}`))
console.log(styleText('dim', `เรียก ${claude.aliases[1]}/${codex.aliases[1]}/${config.everyone[0]} ที่ต้นข้อความ · /stop /usage /new /exit · Ctrl+C หยุดหรือออก`))
if (state.history.length) {
  console.log(styleText('dim', `คุยต่อจากเดิม ${state.history.length} ข้อความ ล่าสุด:`))
  for (const line of state.history.slice(-5)) console.log(format(line))
}
rl.prompt()
