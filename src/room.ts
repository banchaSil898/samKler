export type Agent = {
  name: string
  aliases: string[]
  ask(prompt: string, signal: AbortSignal): Promise<string>
  send(text: string): Promise<void>
}

export type Incoming = { text: string }

export type Line = { name: string; text: string }

export type RoomOptions = {
  everyone: string[]
  maxReplies: number
  agents: Agent[]
  usage(): Promise<string>
  history?: Line[]
  seen?: Record<string, number>
  save?(history: Line[], seen: Record<string, number>): void
}

const REPLAY_LINES = 50

function startsWithName(text: string, names: string[]) {
  const start = text.replace(/^[\s@]+/, '').toLowerCase()
  return names.some(name => {
    if (!start.startsWith(name.toLowerCase())) return false
    // Thai has no word breaks, so only Latin names need a boundary.
    return !/[a-z0-9]$/i.test(name) || !/^[a-z0-9_]/.test(start.slice(name.length))
  })
}

function unlessStopped<T>(work: Promise<T>, signal?: AbortSignal) {
  if (!signal) return work
  const stopped = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  return Promise.race([work, stopped])
}

export function createRoom({ everyone, maxReplies, agents, usage, save, ...options }: RoomOptions) {
  const saved = options.seen ?? {}
  const history = [...options.history ?? []]
  const seen = new Map<Agent, number>()
  // Agents whose CLI session already holds the chat up to seen. Others need a replay.
  const caughtUp = new Set<Agent>()
  for (const agent of agents) {
    if (!Object.hasOwn(saved, agent.name)) continue
    seen.set(agent, saved[agent.name])
    caughtUp.add(agent)
  }
  const jobs = new Set<AbortController>()
  let tail = Promise.resolve()

  function persist() {
    try {
      save?.(history, Object.fromEntries([...caughtUp].map(agent => [agent.name, seen.get(agent)!])))
    } catch {
      console.error('บันทึกประวัติไม่สำเร็จ')
    }
  }

  function remember(line: Line) {
    history.push(line)
    persist()
  }

  async function say(agent: Agent, text: string, signal?: AbortSignal) {
    if (signal?.aborted) return false
    try {
      await unlessStopped(agent.send(text), signal)
      return true
    } catch {
      if (!signal?.aborted) console.error(`${agent.name}: แสดงข้อความไม่สำเร็จ`)
      return false
    }
  }

  async function ask(agent: Agent, signal: AbortSignal) {
    const replay = !caughtUp.has(agent)
    const end = history.length
    const lines = replay
      ? history.slice(-REPLAY_LINES)
      : history.slice(seen.get(agent) ?? 0).filter(line => line.name !== agent.name)
    const prompt = lines
      .map(line => `${line.name}: ${line.text}`)
      .join('\n')
    let answer: string
    try {
      const call = agent.ask(prompt, signal)
      // Noted on the call itself: a /stop can win the race below and hide this error.
      call.catch(error => {
        if (replay || !(error instanceof Error && error.name === 'SessionGone')) return
        caughtUp.delete(agent)
        seen.delete(agent)
      })
      answer = await unlessStopped(call, signal)
    } catch (error) {
      // The CLI lost its session: start a fresh one with the replay, within the same reply, unless stopped.
      if (replay || signal.aborted || !(error instanceof Error && error.name === 'SessionGone')) throw error
      return ask(agent, signal)
    }
    // Stopped just as the answer arrived: it is never shown, so this turn's lines are not done with.
    if (signal.aborted) return answer
    seen.set(agent, end)
    caughtUp.add(agent)
    persist()
    return answer
  }

  function pickAgents({ text }: Incoming) {
    const named = agents.filter(agent => startsWithName(text, agent.aliases)).slice(0, 1)
    if (named.length) return named
    return startsWithName(text, everyone) ? [...agents] : []
  }

  // A restored command with no answer: the app closed mid-job. Without a note the AI would carry it out later.
  const last = history.at(-1)
  if (last?.name === 'Tor' && pickAgents(last).length) {
    history.push({ name: 'SamKler', text: 'คำสั่งก่อนหน้าถูกหยุดกลางคัน อย่าทำต่อถ้า Tor ไม่ได้สั่งซ้ำ' })
  }

  async function handle(message: Incoming, signal: AbortSignal) {
    if (signal.aborted) return
    remember({ name: 'Tor', text: message.text })
    const queue = pickAgents(message)
    for (let calls = 0; calls < maxReplies && queue.length && !signal.aborted; calls++) {
      const agent = queue.shift()!
      let answer: string
      try {
        answer = await ask(agent, signal)
      } catch (error) {
        if (signal.aborted) return
        // Name only: a parse error's message quotes the CLI output.
        console.error(`${agent.name}: เรียก AI ไม่สำเร็จ (${error instanceof Error ? error.name : 'unknown error'})`)
        remember({ name: 'SamKler', text: `เรียก ${agent.name} ไม่สำเร็จ งานอาจค้างครึ่งทาง อย่าทำต่อถ้า Tor ไม่ได้สั่งซ้ำ` })
        await say(agent, 'เรียกไม่สำเร็จ อาจแก้ไฟล์ไปบางส่วนแล้ว ตรวจก่อนสั่งซ้ำ', signal)
        continue
      }
      if (!await say(agent, answer, signal)) continue
      remember({ name: agent.name, text: answer })
      // AIs tend to hand over in their closing line, not only in the opening one.
      const lastLine = answer.trimEnd().split('\n').at(-1)!
      const next = agents.find(other => other !== agent
        && (startsWithName(answer, other.aliases) || startsWithName(lastLine, other.aliases)))
      if (next && !queue.includes(next)) queue.push(next)
    }
  }

  return {
    async receive(message: Incoming): Promise<void> {
      if (/^\/stop(\s|$)/i.test(message.text)) {
        // The stopped command stays in history, so the next prompt has to say it was cancelled.
        if ([...jobs].some(job => !job.signal.aborted)) remember({ name: 'Tor', text: '/stop ยกเลิกคำสั่งก่อนหน้า ไม่ต้องทำต่อ' })
        for (const job of jobs) job.abort()
        await say(agents[0], 'หยุดแล้ว')
        return
      }
      if (/^\/usage(\s|$)/i.test(message.text)) {
        await say(agents[0], await usage().catch(() => 'ดู usage ไม่ได้ตอนนี้'))
        return
      }
      const job = new AbortController()
      jobs.add(job)
      tail = tail.then(() => handle(message, job.signal)).finally(() => jobs.delete(job))
      return tail
    },
  }
}
