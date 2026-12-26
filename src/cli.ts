import { spawn, spawnSync, type ChildProcess } from 'node:child_process'

export type Run = (command: string, args: string[], input: string, signal: AbortSignal) => Promise<string>
export type Ask = (prompt: string, signal: AbortSignal) => Promise<string>

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
// Real coding work takes a long time. /stop ends a call early.
const TIMEOUT_MS = 3_600_000
export const isUuid = (id: unknown) => typeof id === 'string' && UUID.test(id)

export type SessionStore = { session?: string }

export type Setting = { model?: string; effort?: string }
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
export const EFFORTS = { claude: LEVELS, codex: [...LEVELS, 'ultra'] }
// Settings come from a file on disk and Codex args go through a shell on Windows, so nothing else passes.
export const isModel = (model: unknown): model is string =>
  typeof model === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(model)
const isEffort = (kind: keyof typeof EFFORTS, effort: unknown): effort is string =>
  EFFORTS[kind].includes(effort as string)

// The CLI deleted or never had this session. The room retries with a replay on a fresh one.
function sessionGone(error: unknown, store: SessionStore, resumed: string | undefined, missing: RegExp) {
  const stderr = (error as { stderr?: unknown } | null)?.stderr
  if (!resumed || typeof stderr !== 'string' || !missing.test(stderr)) return error
  if (store.session === resumed) delete store.session
  const gone = new Error('session ของ CLI หายไปแล้ว')
  gone.name = 'SessionGone'
  return gone
}

export function createClaude(persona: string, run: Run, store: SessionStore = {}, setting: Setting = {}): Ask {
  return async (prompt, signal) => {
    const session = isUuid(store.session) ? store.session : undefined
    const args = [
      '-p', '--output-format', 'json', '--strict-mcp-config',
      '--setting-sources', '', '--system-prompt', persona,
      // Nobody can answer a permission prompt here, so auto mode decides what is too risky to run.
      // --restricted keeps the folder's settings files from loading. .env is denied to Read only, not to Bash.
      '--restricted', '--tools', 'Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch',
      '--permission-mode', 'auto', '--permission-prompts', 'none',
      '--disallowedTools', 'Read(**/.env*)',
      // A resumed session would otherwise keep the persona it was started with.
      '--system-prompt-snapshot', 'off',
      ...(isModel(setting.model) ? ['--model', setting.model] : []),
      ...(isEffort('claude', setting.effort) ? ['--effort', setting.effort] : []),
      ...(session ? ['--resume', session] : []),
    ]
    let output: string
    try {
      output = await run('claude', args, prompt, signal)
    } catch (error) {
      throw sessionGone(error, store, session, /No conversation found with session ID/)
    }
    const reply = JSON.parse(output)
    if (reply.is_error || !reply.result || !isUuid(reply.session_id)) throw new Error('Claude ตอบกลับไม่สมบูรณ์')
    store.session = reply.session_id
    return reply.result
  }
}

export function createCodex(persona: string, run: Run, store: SessionStore = {}, setting: Setting = {}): Ask {
  return async (prompt, signal) => {
    // Restored from disk and passed through a shell on Windows, so only a UUID may reach the command line.
    const session = isUuid(store.session) ? store.session : undefined
    const args = [
      // shortcut: the sandbox limits writes to the folder, not reads, so Codex can open any file on this machine.
      'exec', '--json', '-s', 'workspace-write', '--skip-git-repo-check', '--ignore-user-config',
      '--ignore-rules', '--web-search', 'live',
      '--disable', 'apps', '--disable', 'plugins', '--disable', 'image_generation',
      '-c', 'approval_policy=never', '-c', 'agents.enabled=false',
      // With the user config ignored, Windows has no sandbox set and refuses every command.
      '-c', 'windows.sandbox=elevated',
      // The folder's AGENTS.md is for developing it, not a role in this chat.
      '-c', 'project_doc_max_bytes=0',
      // A resumed session would otherwise stay in the folder it started in. Relative, so no path reaches the shell.
      '-C', '.',
      ...(isModel(setting.model) ? ['-m', setting.model] : []),
      ...(isEffort('codex', setting.effort) ? ['-c', `model_reasoning_effort=${setting.effort}`] : []),
      ...(session ? ['resume', session] : []), '-',
    ]
    let output: string
    try {
      // Sent every turn, so a resumed session learns of persona changes.
      output = await run('codex', args, `${persona}\n\n${prompt}`, signal)
    } catch (error) {
      throw sessionGone(error, store, session, /no rollout found for thread id/)
    }
    let thread = session
    let answer = ''
    let completed = false
    for (const line of output.split('\n').filter(line => line.trim())) {
      const event = JSON.parse(line)
      if (event.type === 'thread.started') thread = event.thread_id
      if (event.type === 'item.completed' && event.item.type === 'agent_message') answer = event.item.text
      if (event.type === 'turn.completed') completed = true
      if (event.type === 'turn.failed') throw new Error('Codex ทำงานไม่สำเร็จ')
    }
    // The id goes back through a shell on Windows, so accept nothing but a UUID.
    if (!completed || !answer || !isUuid(thread)) throw new Error('Codex ตอบกลับไม่สมบูรณ์')
    store.session = thread
    return answer
  }
}

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // A nested claude refuses to start when it sees its parent's marker.
  const { CLAUDECODE, ...rest } = env
  return rest
}

const children = new Set<ChildProcess>()
// Killed but not closed yet. They may still be writing files.
const killed = new Set<ChildProcess>()

function killTree(child: ChildProcess) {
  killed.add(child)
  // Killing only the shell would leave the real CLI running.
  if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, env: childEnv(process.env) })
  else child.kill()
}

// Synchronous, so it finishes before the process exits and no CLI keeps burning quota.
export function killChildren() {
  for (const child of children) killTree(child)
}

export function createRun(cwd: string): Run {
  const start: Run = (command, args, input, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted()
    signal = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
    const options = { cwd, env: childEnv(process.env), windowsHide: true }
    const windows = process.platform === 'win32'
    // codex is a .cmd shim on Windows, which needs a shell. Its args are constants plus a checked UUID.
    const child = windows && command === 'codex'
      ? spawn([command, ...args].join(' '), { ...options, shell: true })
      : spawn(command, args, options)
    children.add(child)
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    const kill = () => {
      killed.add(child)
      // Killing only the shell would leave the real CLI running.
      if (windows && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], options).on('error', () => {})
      else child.kill()
      reject(signal.reason)
    }
    signal.addEventListener('abort', kill, { once: true })
    child.on('error', reject)
    child.on('close', code => {
      // Windows reuses pids, so a late abort could kill an unrelated process.
      signal.removeEventListener('abort', kill)
      children.delete(child)
      killed.delete(child)
      if (code === 0) resolve(stdout)
      // stderr stays on the error for SessionGone detection. Logs print only the name.
      else reject(Object.assign(new Error(`${command} exit ${code}`), { stderr }))
    })
  })
  const run: Run = (command, args, input, signal) => {
    if (!killed.size) return start(command, args, input, signal)
    // Wait, so the next CLI never edits files alongside a stopped one.
    return new Promise<void>((done, reject) => {
      signal.throwIfAborted()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      const closing = [...killed].map(child => new Promise(closed => child.once('close', closed)))
      void Promise.all(closing).then(() => done())
    }).then(() => run(command, args, input, signal))
  }
  return run
}

