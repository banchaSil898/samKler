import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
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

it.each(['claude', 'codex'])('T3-persona %s describes all four capabilities and drops the T2 read-only instruction', name => {
  const config = JSON.parse(readFileSync(new URL('../samkler.config.json', import.meta.url), 'utf8'))
  expect(config[name].persona).not.toMatch(/แก้ไฟล์ไม่ได้|shell แบบอ่านอย่างเดียว/)
  for (const capability of ['อ่าน', 'แก้ไฟล์', 'รันคำสั่ง', 'ค้นเว็บ']) {
    expect(config[name].persona).toContain(capability)
  }
})

it('T3-B1 C1 C2 Claude uses exactly the restricted tool set and auto mode on first call and resume', async () => {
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
    pair(args,'--setting-sources','')
    pair(args,'--system-prompt',persona)
    if (i) pair(args,'--resume',id)
    else expect(args).not.toContain('--resume')
    const call = i ? 'resume' : 'first'
    expect.soft(args, call).toContain('--restricted')
    for (const [flag, value] of [
      ['--system-prompt-snapshot', 'off'],
      ['--tools', 'Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch'],
      ['--permission-mode', 'auto'],
      ['--permission-prompts', 'none'],
      ['--disallowedTools', 'Read(**/.env*)'],
    ]) {
      const index = args.indexOf(flag)
      expect.soft(args.slice(index, index + 2), call).toEqual([flag, value])
    }
    // Three switches and eight pairs (+ resume) leave no room for extra flags.
    expect.soft(args, call).toHaveLength(i ? 21 : 19)
  })
})

it('T3-B2a C3 C4 Codex returns the last agent message and uses workspace-write and live search on first call and resume', async () => {
  const run = vi.fn<Run>().mockResolvedValue(codex)
  const ask = createCodex(persona, run)
  expect(await ask(prompt, signal)).toBe('answer')
  await ask('followup', signal)
  expect(run).toHaveBeenCalledTimes(2)
  run.mock.calls.forEach(([cmd,args,,sig], i) => {
    expect(cmd).toBe('codex')
    expect(sig).toBe(signal)
    expect.soft(args, i ? 'resume' : 'first').toEqual([
      'exec', '--json', '-s', 'workspace-write', '--skip-git-repo-check', '--ignore-user-config',
      '--ignore-rules', '--web-search', 'live',
      '--disable', 'apps', '--disable', 'plugins',
      '--disable', 'image_generation',
      '-c', 'approval_policy=never', '-c', 'agents.enabled=false',
      '-c', 'windows.sandbox=elevated', '-c', 'project_doc_max_bytes=0',
      '-C', '.', ...(i ? ['resume', id] : []), '-',
    ])
  })
})

it('T3-B2b Codex sends exactly persona, a blank line and prompt on first call and resume', async () => {
  const run = vi.fn<Run>().mockResolvedValue(codex)
  const ask = createCodex(persona, run)
  await ask(prompt, signal)
  await ask('followup', signal)
  expect(run.mock.calls.map(([, , input]) => input)).toEqual([
    `${persona}\n\n${prompt}`, `${persona}\n\nfollowup`,
  ])
})

it('T3-B2c C3 keeps view_image available and disables image generation and agents on first call and resume', async () => {
  const run = vi.fn<Run>().mockResolvedValue(codex)
  const ask = createCodex(persona, run)
  await ask(prompt, signal)
  await ask('again', signal)
  expect(run).toHaveBeenCalledTimes(2)
  run.mock.calls.forEach(([, args], i) => {
    const options = args.slice(1, i ? -3 : -1)
    expect.soft(options, i ? 'resume' : 'first').not.toContain('view_image')
    for (const [flag, value] of [['--disable','image_generation'], ['-c','agents.enabled=false']])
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

const missingClaude = 'No conversation found with session ID'
const missingCodex = 'no rollout found for thread id'
describe.each([
  { name: 'Claude', create: createClaude, output: claude(), flag: '--resume', missing: missingClaude, wrong: missingCodex },
  { name: 'Codex', create: createCodex, output: codex, flag: 'resume', missing: missingCodex, wrong: missingClaude },
])('$name', ({ create, output, flag, missing, wrong }) => {
  it('S1 resumes with the current persona and stores the returned id for the next process', async () => {
    const store = { session: other }
    const run = vi.fn<Run>().mockResolvedValue(output)
    expect(await create(persona, run, store)(prompt, signal)).toBe('answer')
    pair(run.mock.calls[0][1], flag, other)
    expect.soft(run.mock.calls[0][2]).toBe(create === createCodex ? `${persona}\n\n${prompt}` : prompt)
    expect(store.session).toBe(id)
    await create('updated persona', run, store)('next', signal)
    pair(run.mock.calls[1][1], flag, id)
    if (create === createCodex) expect(run.mock.calls[1][2]).toBe('updated persona\n\nnext')
    else pair(run.mock.calls[1][1], '--system-prompt', 'updated persona')
  })

  it('S1 populates an empty store only after a valid reply', async () => {
    const store = {}
    const run = vi.fn<Run>().mockResolvedValueOnce('{').mockResolvedValue(output)
    const ask = create(persona, run, store)
    await expect(ask(prompt, signal)).rejects.toBeDefined()
    expect(store).not.toHaveProperty('session')
    await ask(prompt, signal)
    expect(store).toEqual({ session: id })
  })

  const missingError = () => Object.assign(Error('exit 1'), { stderr: 'PRIVATE: ' + missing + ': ' + id + '\n' })
  it('S2 clears a missing session, redacts stderr and starts fresh on the same ask', async () => {
    const store = { session: id }
    const run = vi.fn<Run>().mockRejectedValueOnce(missingError()).mockResolvedValue(output)
    const ask = create(persona, run, store)
    await expect(ask(prompt, signal)).rejects.toMatchObject({
      name: 'SessionGone', message: expect.not.stringMatching(/PRIVATE|No conversation found|no rollout found/),
    })
    expect(store).not.toHaveProperty('session')
    await ask('retry', signal)
    expect(run.mock.calls[1][1]).not.toContain(flag)
    if (flag === 'resume') expect(run.mock.calls[1][2]).toContain(persona)
    expect(store.session).toBe(id)
  })

  it('S2 also reports SessionGone when resuming a session created without a store', async () => {
    const run = vi.fn<Run>().mockResolvedValue(output)
    const ask = create(persona, run)
    await ask(prompt, signal)
    run.mockRejectedValueOnce(missingError())
    await expect(ask('next', signal)).rejects.toMatchObject({ name: 'SessionGone' })
    await ask('retry', signal)
    expect(run.mock.calls[2][1]).not.toContain(flag)
  })

  it('S2 C7 matches only this CLI stderr on resume and preserves other failures', async () => {
    const store = { session: id }
    const failure = Object.assign(Error(missing), { stderr: wrong })
    const run = vi.fn<Run>().mockResolvedValue(output)
    const ask = create(persona, run, store)
    await ask(prompt, signal)
    run.mockRejectedValueOnce(failure)
    await expect(ask(prompt, signal)).rejects.toBe(failure)
    expect(store.session).toBe(id)
    await ask('retry', signal)
    pair(run.mock.calls[2][1], flag, id)
  })

  it('S2 propagates even matching stderr without a resume', async () => {
    const gone = missingError()
    const run = vi.fn<Run>().mockRejectedValue(gone)
    await expect(create(persona, run, {})(prompt, signal)).rejects.toBe(gone)
    expect(gone.name).toBe('Error')
  })
})

it('C5 S1 never passes a non-UUID from a restored Codex session to run', async () => {
  const session = 'invalid session'
  const run = vi.fn<Run>().mockResolvedValue(codex)
  const ask = createCodex(persona, run, { session })
  // Either rejecting early or starting a fresh thread keeps invalid IDs out of argv.
  await Promise.allSettled([ask(prompt, signal)])
  for (const [, args] of run.mock.calls) expect(args).not.toContain(session)
})

it('G5 removes only CLAUDECODE from a copy', () => {
  const keep = { CLAUDE_BOT_TOKEN:'fake1', CODEX_BOT_TOKEN:'fake2', PATH:'fake-path', OTHER_TOKEN:'fake3', EMPTY:'' }
  const env = { ...keep, CLAUDECODE:'1' }
  const before = { ...env }
  const copy = childEnv(env)
  expect(copy).not.toBe(env)
  expect(env).toEqual(before)
  expect(copy).toStrictEqual(keep)
})

for (const [kind, create, output] of [
  ['claude', createClaude, claude],
  ['codex', createCodex, () => codex],
] as const) {
  it(`T6-M${kind === 'claude' ? 1 : 2} ${kind} reads current flags on first call and resume`, async () => {
    const run = vi.fn<Run>().mockResolvedValue(output())
    const setting: import('../src/cli.ts').Setting = {}
    const ask = create(persona, run, {}, setting)
    const isClaude = kind === 'claude'
    const modelFlag = isClaude ? '--model' : '-m'
    for (const [i, [model, effort]] of [
      ['A_1.0-' + 'a'.repeat(58), 'low'], ['2', isClaude ? 'max' : 'ultra'],
      ['', 'medium'], ['Next', ''], ['', ''],
    ].entries()) {
      Object.assign(setting, { model: model || undefined, effort: effort || undefined })
      await ask(prompt, signal)
      const args = run.mock.calls[i][1]
      if (!isClaude) expect(args.slice(i ? -3 : -1)).toEqual(i ? ['resume', id, '-'] : ['-'])
      const flags = isClaude ? args : args.slice(0, i ? -3 : -1)
      if (i && isClaude) pair(args, '--resume', id)
      if (model) pair(flags, modelFlag, model)
      else expect(args).not.toContain(modelFlag)
      if (effort) pair(flags, isClaude ? '--effort' : '-c', isClaude ? effort : 'model_reasoning_effort=' + effort)
      else expect(args.join(' ')).not.toMatch(/--effort|model_reasoning_effort=/)
      expect(args).toHaveLength((isClaude ? 19 : 26) + (i ? 2 : 0) + (model ? 2 : 0) + (effort ? 2 : 0))
    }
  })

  it(`T6-M3 ${kind} rejects unsafe disk values and accepts corrected settings`, async () => {
    const run = vi.fn<Run>().mockResolvedValue(output())
    await create(persona, run)(prompt, signal)
    const baseline = run.mock.calls[0][1]
    for (const model of ['a&whoami', 'a b', '-flag', '.x', '_x', 'a/b', 'x'.repeat(65), ['opus'], 123]) {
      const effort = kind === 'claude' ? 'ultra' : 'high&whoami'
      const setting = { model, effort } as import('../src/cli.ts').Setting
      await create(persona, run, {}, setting)(prompt, signal)
      expect(run.mock.calls.at(-1)![1]).toEqual(baseline)
    }
    await create(persona, run, {}, { model: 'safe', effort: 'xhigh' })(prompt, signal)
    const args = run.mock.calls.at(-1)![1]
    pair(args, kind === 'claude' ? '--model' : '-m', 'safe')
    if (kind === 'claude') pair(args, '--effort', 'xhigh')
    else pair(args, '-c', 'model_reasoning_effort=xhigh')
  })
}
