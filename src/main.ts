import { mkdirSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bot } from 'grammy'
import { createClaude, createCodex, createRun, withTyping } from './cli.ts'
import { createRoom } from './room.ts'
import { createUsage } from './usage.ts'

type AgentConfig = { name: string; aliases: string[]; persona: string }
type Config = {
  ownerId: number
  chatId: number
  everyone: string[]
  maxReplies: number
  claude: AgentConfig
  codex: AgentConfig
}

const config: Config = JSON.parse(readFileSync(new URL('../samkler.config.json', import.meta.url), 'utf8'))
const { CLAUDE_BOT_TOKEN, CODEX_BOT_TOKEN } = process.env
if (!CLAUDE_BOT_TOKEN || !CODEX_BOT_TOKEN) throw new Error('ใส่ CLAUDE_BOT_TOKEN และ CODEX_BOT_TOKEN ใน .env ก่อน')

// An empty folder outside the repo, so the CLIs do not load this project's instructions.
const workspace = join(tmpdir(), 'samkler-workspace')
mkdirSync(workspace, { recursive: true })
const run = createRun(workspace)

// Message only: full Telegram error objects carry the request, including chat text.
const logError = (error: unknown) => console.error(error instanceof Error ? error.message : 'unknown error')

const listener = new Bot(CLAUDE_BOT_TOKEN)
const speaker = new Bot(CODEX_BOT_TOKEN)
await Promise.all([listener.init(), speaker.init()])
console.log(`${config.claude.name} @${listener.botInfo.username} | ${config.codex.name} @${speaker.botInfo.username}`)
if (!listener.botInfo.can_read_all_group_messages) {
  console.warn(`@${listener.botInfo.username} ยังเปิด privacy mode: ปิดใน BotFather แล้วเอาออกจากกลุ่มและเชิญใหม่`)
}

const agent = (bot: Bot, { name, aliases, persona }: AgentConfig, create: typeof createClaude) => ({
  name,
  aliases: [...aliases, bot.botInfo.username!],
  botId: bot.botInfo.id,
  ask: withTyping(create(persona, run), () => bot.api.sendChatAction(config.chatId, 'typing')),
  send: async (text: string) => { await bot.api.sendMessage(config.chatId, text) },
})
const room = createRoom({
  ...config,
  agents: [agent(listener, config.claude, createClaude), agent(speaker, config.codex, createCodex)],
  usage: createUsage({
    claudeName: config.claude.name,
    codexName: config.codex.name,
    run,
    sessionsDir: join(homedir(), '.codex', 'sessions'),
  }),
})

// Only one bot listens: both receive Tor's messages, and neither sees the other bot's.
listener.on('message:text', ({ message }) => {
  if (!config.ownerId || !config.chatId) {
    console.log(`chatId: ${message.chat.id} (${message.chat.type}) | ownerId: ${message.from.id}`)
    return
  }
  // Not awaited, so /stop gets through while an AI is still answering.
  room.receive({
    chatId: message.chat.id,
    fromId: message.from.id,
    messageId: message.message_id,
    text: message.text,
    replyToId: message.reply_to_message?.from?.id,
  }).catch(logError)
})
listener.catch(({ error }) => logError(error))

console.log(config.ownerId && config.chatId ? 'พร้อมคุย' : 'ยังไม่ได้ตั้ง ID: พิมพ์อะไรก็ได้ในกลุ่ม แล้วดูเลขที่ขึ้นตรงนี้')
await listener.start({ drop_pending_updates: true, allowed_updates: ['message'] })
