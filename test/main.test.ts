import { expect, it, vi } from 'vitest'

const caught = vi.hoisted(() => vi.fn())
const on = vi.fn()
const actions = vi.fn()
const ask = vi.fn()
vi.mock('../src/usage.ts', () => ({ createUsage: () => vi.fn() }))
vi.mock('grammy', () => ({
  Bot: class {
    constructor(readonlyToken: string) {
      this.botInfo = { id: readonlyToken === 'fake-a' ? 1 : 2, username: readonlyToken, can_read_all_group_messages: true }
      this.api = {
        sendMessage: vi.fn(),
        sendChatAction: async (...args: unknown[]) => actions(readonlyToken, ...args),
      }
    }
    botInfo
    api
    init() {}
    on = on
    catch = caught
    start() {}
  },
}))
vi.mock('node:fs', () => ({
  mkdirSync: vi.fn(),
  readFileSync: () => JSON.stringify({
    ownerId: 7, chatId: -42, everyone: [], maxReplies: 1,
    claude: { name: 'Alice', aliases: ['Alice'] }, codex: { name: 'Bob', aliases: ['Bob'] },
  }),
}))
vi.mock('../src/cli.ts', async () => ({
  withTyping: (await vi.importActual<typeof import('../src/cli.ts')>('../src/cli.ts')).withTyping,
  createRun: vi.fn(), createClaude: () => ask, createCodex: () => ask,
}))

it('R11 listener logs only the error message without request data', async () => {
  vi.stubEnv('CLAUDE_BOT_TOKEN', 'fake-a')
  vi.stubEnv('CODEX_BOT_TOKEN', 'fake-b')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await import('../src/main.ts')
    const handler = caught.mock.calls.at(-1)![0]
    handler({ error: Object.assign(new Error('failed'), { payload: { text: 'private' } }) })
    handler({ error: { payload: 'private' } })
    expect(log.mock.calls).toEqual([['failed'], ['unknown error']])
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
})

it.each([['Alice', 'fake-a'], ['Bob', 'fake-b']])('T5 %s types only in the configured chat', async (name, token) => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubEnv('CLAUDE_BOT_TOKEN', 'fake-a')
  vi.stubEnv('CODEX_BOT_TOKEN', 'fake-b')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  actions.mockClear()
  ask.mockResolvedValue('done')
  try {
    await import('../src/main.ts')
    const receive = on.mock.calls.at(-1)![1]
    let id = 0
    const send = (chat = -42, owner = 7) => receive({ message: {
      message_id: ++id, text: name, chat: { id: chat }, from: { id: owner },
    } })
    send(-43)
    send(-42, 8)
    await vi.advanceTimersByTimeAsync(0)
    expect(actions).not.toHaveBeenCalled()
    send()
    await vi.advanceTimersByTimeAsync(0)
    expect(actions.mock.calls).toEqual([[token, -42, 'typing']])
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
})
