export type Agent = {
  name: string
  aliases: string[]
  botId: number
  ask(prompt: string, signal: AbortSignal): Promise<string>
  send(text: string): Promise<void>
}

export type Incoming = {
  chatId: number
  fromId: number
  messageId: number
  text: string
  replyToId?: number
}

export type RoomOptions = {
  ownerId: number
  chatId: number
  everyone: string[]
  maxReplies: number
  agents: Agent[]
  usage(): Promise<string>
}

const LIMIT = 4096

function startsWithName(text: string, names: string[]) {
  const start = text.replace(/^[\s@]+/, '').toLowerCase()
  return names.some(name => {
    if (!start.startsWith(name.toLowerCase())) return false
    // Thai has no word breaks, so only Latin names need a boundary.
    return !/[a-z0-9]$/i.test(name) || !/^[a-z0-9_]/.test(start.slice(name.length))
  })
}

function split(text: string) {
  const parts: string[] = []
  while (text.length > LIMIT) {
    const cutsPair = /[\uD800-\uDBFF]/.test(text[LIMIT - 1]) && /[\uDC00-\uDFFF]/.test(text[LIMIT])
    const end = cutsPair ? LIMIT - 1 : LIMIT
    parts.push(text.slice(0, end))
    text = text.slice(end)
  }
  return [...parts, text]
}

function unlessStopped<T>(work: Promise<T>, signal?: AbortSignal) {
  if (!signal) return work
  const stopped = new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  return Promise.race([work, stopped])
}

export function createRoom({ ownerId, chatId, everyone, maxReplies, agents, usage }: RoomOptions) {
  // shortcut: history lives in memory and is lost on restart, store it when Phase 1 adds a database.
  const history: { name: string; text: string }[] = []
  const seen = new Map<Agent, number>()
  const jobs = new Set<AbortController>()
  let lastId = 0
  let tail = Promise.resolve()

  async function say(agent: Agent, text: string, signal?: AbortSignal) {
    try {
      for (const part of split(text)) {
        if (signal?.aborted) return false
        await unlessStopped(agent.send(part), signal)
      }
      return true
    } catch {
      if (!signal?.aborted) console.error(`${agent.name}: ส่งข้อความเข้า Telegram ไม่สำเร็จ`)
      return false
    }
  }

  async function ask(agent: Agent, signal: AbortSignal) {
    const end = history.length
    const prompt = history
      .slice(seen.get(agent) ?? 0)
      .filter(line => line.name !== agent.name)
      .map(line => `${line.name}: ${line.text}`)
      .join('\n')
    const answer = await unlessStopped(agent.ask(prompt, signal), signal)
    seen.set(agent, end)
    return answer
  }

  function pickAgents({ text, replyToId }: Incoming) {
    const named = agents.filter(agent => startsWithName(text, agent.aliases)).slice(0, 1)
    if (named.length) return named
    if (startsWithName(text, everyone)) return [...agents]
    return agents.filter(agent => agent.botId === replyToId)
  }

  async function handle(message: Incoming, signal: AbortSignal) {
    if (signal.aborted) return
    history.push({ name: 'Tor', text: message.text })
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
        await say(agent, 'เรียกไม่สำเร็จ ลองใหม่อีกทีนะ', signal)
        continue
      }
      if (!await say(agent, answer, signal)) continue
      history.push({ name: agent.name, text: answer })
      // AIs tend to hand over in their closing line, not only in the opening one.
      const lastLine = answer.trimEnd().split('\n').at(-1)!
      const next = agents.find(other => other !== agent
        && (startsWithName(answer, other.aliases) || startsWithName(lastLine, other.aliases)))
      if (next && !queue.includes(next)) queue.push(next)
    }
  }

  return {
    async receive(message: Incoming): Promise<void> {
      if (message.fromId !== ownerId || message.chatId !== chatId || message.messageId <= lastId) return
      lastId = message.messageId
      if (/^\/stop(@\w+)?(\s|$)/i.test(message.text)) {
        for (const job of jobs) job.abort()
        await say(agents[0], 'หยุดแล้ว')
        return
      }
      if (/^\/usage(@\w+)?(\s|$)/i.test(message.text)) {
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
