import { spawn } from 'node:child_process'

export type Run = (command: string, args: string[], input: string, signal: AbortSignal) => Promise<string>
export type Ask = (prompt: string, signal: AbortSignal) => Promise<string>

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const TIMEOUT_MS = 180_000
const isUuid = (id: unknown) => typeof id === 'string' && UUID.test(id)

export function createClaude(persona: string, run: Run): Ask {
  let session: string | undefined
  return async (prompt, signal) => {
    const args = [
      '-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config',
      '--setting-sources', '', '--system-prompt', persona,
      ...(session ? ['--resume', session] : []),
    ]
    const reply = JSON.parse(await run('claude', args, prompt, signal))
    if (reply.is_error || !reply.result || !isUuid(reply.session_id)) throw new Error('Claude ตอบกลับไม่สมบูรณ์')
    session = reply.session_id
    return reply.result
  }
}

export function createCodex(persona: string, run: Run): Ask {
  let session: string | undefined
  return async (prompt, signal) => {
    const args = [
      'exec', '--json', '-s', 'read-only', '--skip-git-repo-check', '--ignore-user-config',
      '--disable', 'shell_tool', '--disable', 'apps', '--disable', 'plugins',
      '--disable', 'view_image', '--disable', 'image_generation',
      '-c', 'approval_policy=never', '-c', 'agents.enabled=false',
      ...(session ? ['resume', session] : []), '-',
    ]
    const output = await run('codex', args, session ? prompt : `${persona}\n\n${prompt}`, signal)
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
    session = thread
    return answer
  }
}

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { CLAUDE_BOT_TOKEN, CODEX_BOT_TOKEN, CLAUDECODE, ...rest } = env
  return rest
}

export function createRun(cwd: string): Run {
  return (command, args, input, signal) => new Promise((resolve, reject) => {
    signal.throwIfAborted()
    signal = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])
    const options = { cwd, env: childEnv(process.env), windowsHide: true }
    const windows = process.platform === 'win32'
    // codex is a .cmd shim on Windows, which needs a shell. Its args are constants plus a checked UUID.
    const child = windows && command === 'codex'
      ? spawn([command, ...args].join(' '), { ...options, shell: true })
      : spawn(command, args, options)
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    const kill = () => {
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
      if (code === 0) resolve(stdout)
      else reject(new Error(`${command} exit ${code}`))
    })
  })
}

export function withTyping(ask: Ask, typing: () => Promise<unknown>): Ask {
  return async (prompt, signal) => {
    const show = () => { typing().catch(() => {}) }
    show()
    // Telegram clears the status after 5 seconds.
    const timer = setInterval(show, 4000)
    signal.addEventListener('abort', () => clearInterval(timer), { once: true })
    try {
      return await ask(prompt, signal)
    } finally {
      clearInterval(timer)
    }
  }
}
