import { expect, it, vi } from 'vitest'
import { childEnv, createClaude, createCodex, type Run } from '../src/cli.ts'

const persona = 'persona-unique'
const prompt = 'private prompt & "hello"'
const signal = new AbortController().signal
const id = '12345678-1234-4abc-8123-123456789abc'
const other = 'aaaaaaaa-1234-4abc-8123-123456789abc'
const claude = (session_id = id, result = 'answer', is_error = false) =>
  JSON.stringify({ result, session_id, is_error })
const start = (thread_id: string) => ({ type: 'thread.started', thread_id })
const message = (text: string) => ({ type: 'item.completed', item: { type: 'agent_message', text } })
const end = { type: 'turn.completed' }
const lines = (...events: object[]) => events.map(e => JSON.stringify(e)).join('\n') + '\n'
const codex = lines(start(id), message('draft'), message('answer'),
  { type: 'item.completed', item: { type: 'reasoning', text: 'internal' } }, end)

function pair(args: string[], key: string, value: string) {
  expect(args.some((a,i) => a === key && args[i+1] === value), JSON.stringify([key,value])).toBe(true)
}

it('C1 C2 Claude isolates prompt and resumes successful session', async () => {
  const run = vi.fn<Run>().mockResolvedValue(claude())
  const ask = createClaude(persona, run)
  expect(await ask(prompt, signal)).toBe('answer')
  await ask('followup', signal)
  expect(run).toHaveBeenCalledTimes(2)
  run.mock.calls.forEach(([cmd,args,input,sig], i) => {
    expect(cmd).toBe('claude')
    expect(sig).toBe(signal)
    expect(input).toBe(i ? 'followup' : prompt)
    expect(args.join(' ')).not.toContain(input)
    expect(args).toEqual(expect.arrayContaining(['-p','--strict-mcp-config']))
    pair(args,'--output-format','json')
    pair(args,'--tools','')
    pair(args,'--setting-sources','')
    pair(args,'--system-prompt',persona)
    if (i) pair(args,'--resume',id)
    else expect(args).not.toContain('--resume')
  })
})

it('C3 C4 Codex returns last agent message and keeps options before resume', async () => {
  const run = vi.fn<Run>().mockResolvedValue(codex)
  const ask = createCodex(persona, run)
  expect(await ask(prompt, signal)).toBe('answer')
  await ask('followup', signal)
  expect(run).toHaveBeenCalledTimes(2)
  run.mock.calls.forEach(([cmd,args,input,sig], i) => {
    expect(cmd).toBe('codex')
    expect(sig).toBe(signal)
    expect(args[0]).toBe('exec')
    expect(args.at(-1)).toBe('-')
    for (const value of [persona,prompt,'followup']) expect(args.join(' ')).not.toContain(value)
    if (i) {
      expect(input).toBe('followup')
      expect(args.slice(-3)).toEqual(['resume',id,'-'])
    } else {
      expect(input).toContain(persona)
      expect(input).toContain(prompt)
      expect(args).not.toContain('resume')
    }
    const options = args.slice(1,i ? -3 : -1)
    expect(options).toEqual(expect.arrayContaining(['--json','--skip-git-repo-check','--ignore-user-config']))
    pair(options,'-s','read-only')
    pair(options,'-c','approval_policy=never')
    for (const feature of ['shell_tool','apps','plugins']) pair(options,'--disable',feature)
  })
})

it('C3 disables image tools and agents on first call and resume', async () => {
  const run = vi.fn<Run>().mockResolvedValue(codex)
  const ask = createCodex(persona, run)
  await ask(prompt, signal)
  await ask('again', signal)
  expect(run).toHaveBeenCalledTimes(2)
  run.mock.calls.forEach(([, args], i) => {
    const options = args.slice(1, i ? -3 : -1)
    for (const [flag, value] of [['--disable','view_image'], ['--disable','image_generation'], ['-c','agents.enabled=false']])
      expect.soft(options.some((v,j) => v === flag && options[j+1] === value), `call ${i+1}: ${flag} ${value}`).toBe(true)
  })
})

const malformed: [string,string][] = [
  ['C2 array session', JSON.stringify({session_id:[other], result:'ok', is_error:false})],
  ['C5 array thread', lines({type:'thread.started', thread_id:[other]},message('ok'),end)],
  ['C2 is_error', claude(other,'failed',true)],
  ['C2 empty result', claude(other,'')],
  ['C2 invalid JSON', '{'],
  ['C4 failed turn', lines(start(other),message('partial'),{type:'turn.failed'})],
  ['C4 unfinished', lines(start(other),message('partial'))],
  ['C4 missing message', lines(start(other),end)],
  ['C4 corrupt line', lines(start(other)) + '{bad\n' + lines(message('partial'),end)],
  ...['bad', id + '&echo', 'x' + id, 'g' + id.slice(1)].map((bad): [string,string] =>
    ['C5 invalid UUID ' + bad, lines(start(bad),message('answer'),end)]),
]

function session(isClaude: boolean) {
  const run = vi.fn<Run>().mockResolvedValue(isClaude ? claude() : codex)
  const ask = (isClaude ? createClaude : createCodex)(persona, run)
  return {
    run,
    call: () => ask(prompt,signal),
    async verifyResume() {
      expect(await ask('retry',signal)).toBe('answer')
      expect(run).toHaveBeenCalledTimes(3)
      const args = run.mock.calls[2][1]
      if (isClaude) pair(args,'--resume',id)
      else expect(args.slice(-3)).toEqual(['resume',id,'-'])
      expect(args).not.toContain(other)
    },
  }
}

it.each(malformed)('%s rejects and preserves session', async (label,stdout) => {
  const { run, call, verifyResume } = session(label.startsWith('C2'))
  expect(await call()).toBe('answer')
  run.mockResolvedValueOnce(stdout)
  await expect(call()).rejects.toBeDefined()
  await verifyResume()
})

it.each(['Claude','Codex'])('C7 %s propagates run rejection and retains session', async name => {
  const { run, call, verifyResume } = session(name === 'Claude')
  expect(await call()).toBe('answer')
  const failure = Error('fake process failure')
  run.mockRejectedValueOnce(failure)
  await expect(call()).rejects.toBe(failure)
  await verifyResume()
})

it('C6 removes only restricted variables from a copy', () => {
  const env = { CLAUDE_BOT_TOKEN:'fake1', CODEX_BOT_TOKEN:'fake2', CLAUDECODE:'1',
    PATH:'fake-path', OTHER_TOKEN:'fake3', EMPTY:'' }
  const before = { ...env }
  const copy = childEnv(env)
  expect(copy).not.toBe(env)
  expect(copy).toStrictEqual({ PATH:'fake-path', OTHER_TOKEN:'fake3', EMPTY:'' })
  expect(env).toEqual(before)
})
