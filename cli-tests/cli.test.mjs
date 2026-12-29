// 記録の読み取りと、ターミナルの集め方。記録はすべて作り物。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import './setup.mjs'

// 本物の控え(~/.flow-deck)に触らない。
process.env.FLOW_DECK_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-deck-keep-'))
after(() => fs.rmSync(process.env.FLOW_DECK_HOME, { recursive: true, force: true }))

const { newLog, feed, noteOf, commandOf } = await import('../plugin/cli/log.ts')
const { Collector, Feed, bornAt, publicOf } = await import('../plugin/cli/collect.ts')
const { parseArgs, pickFocus } = await import('../plugin/cli/main.ts')
const { agentOf, codexPaneOf, withSpaces } = await import('../plugin/cli/herdr.ts')
const { closedOf, isScreen, secondsOf } = await import('../plugin/cli/screens.ts')
const { briefKey, briefOf, briefPrompt, parseBrief, refreshBriefs } = await import('../plugin/cli/brief.ts')
const { claim, load, save } = await import('../plugin/cli/keep.ts')
const { Summarizer } = await import('../plugin/cli/summarize.ts')
const { lineOf, Painter } = await import('../plugin/cli/ansi.ts')

const T0 = Date.UTC(2026, 0, 5, 3, 0, 0)
const iso = s => new Date(T0 + s * 1000).toISOString()
const read = (app, lines) => {
  const log = newLog(app)
  for (const line of lines) feed(log, typeof line === 'string' ? line : JSON.stringify(line))

  return log
}
const user = (s, content, more = {}) => ({ type: 'user', uuid: `u${s}`, timestamp: iso(s), message: { role: 'user', content }, ...more })
const says = (s, content, more = {}) => ({
  type: 'assistant', timestamp: iso(s),
  message: { model: 'claude-test-1', content, usage: { input_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 5 } }, ...more,
})
const ended = s => ({ type: 'system', subtype: 'turn_duration', timestamp: iso(s) })

const event = (s, payload) => ({ type: 'event_msg', timestamp: iso(s), payload })
const item = (s, type, more) => event(s, { type: 'item_completed', item: { type, ...more } })
const codexTurn = (s, prompt) => [
  event(s, { type: 'task_started', turn_id: `turn-${s}`, model_context_window: 1000 }),
  { type: 'turn_context', timestamp: iso(s), payload: { model: 'gpt-test' } },
  item(s, 'UserMessage', { content: [{ type: 'text', text: prompt }] }),
]

test('Claude Code:依頼・道具・返事を 1 ターンに起こし、終わりの印で流れに積む', () => {
  const lines = [
    user(0, 'テストを直して'),
    says(5, [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'テストを流す' } }]),
    user(6, [{ type: 'tool_result', content: 'ok' }]),
    says(9, [{ type: 'text', text: '直しました。続き' }]),
  ]
  const running = read('claude', lines)
  assert.equal(running.live.prompt, 'テストを直して')
  assert.equal(noteOf(running, false), 'Bash テストを流す')
  assert.equal(running.tokens, 100)
  const done = read('claude', [...lines, ended(10)])
  assert.equal(done.live, null)
  assert.deepEqual(done.steps.map(s => [s.prompt, s.answer, s.tools]), [['テストを直して', '直しました。続き', ['Bash']]])
  assert.equal(noteOf(done, true), '直しました。')
  assert.equal(noteOf(done, false), '考え中')
})

test('Claude Code:別のセッションの伝言は依頼、注意書き・サブエージェント・命令の記録は依頼ではない', () => {
  const log = read('claude', [
    user(0, 'Another Claude session sent a message:\n<cross-session-message from="x" from-name="計画">\n#1 をお願いします\n</cross-session-message>', { isMeta: true }),
    user(1, '注意書き', { isMeta: true }),
    user(2, 'サブの依頼', { isSidechain: true }),
    user(3, '<command-name>/clear</command-name>'),
  ])
  assert.equal(log.live.prompt, '計画から: #1 をお願いします')
  assert.equal(log.steps.length, 0)
  const named = read('claude', [user(0, '<cross-session-message from-name="監査">監査から:OK です</cross-session-message>', { isMeta: true })])
  assert.equal(named.live.prompt, '監査から:OK です')
})

test('Claude Code:中断で終わる。途中から読んだ時は last-prompt を依頼に使う。壊れた行は飛ばす', () => {
  const cut = read('claude', [user(0, '依頼'), says(1, [{ type: 'text', text: '途中' }]), user(2, [{ type: 'text', text: '[Request interrupted by user]' }])])
  assert.equal(cut.live, null)
  assert.equal(cut.steps[0].answer, '途中')
  const joined = read('claude', [
    '{"type":"assis', 'null', '[]', '',
    says(1, [{ type: 'tool_use', name: 'Read', input: { file_path: 'C:\\a\\b\\c.ts' } }]),
    { type: 'last-prompt', lastPrompt: '前からの依頼' },
  ])
  assert.equal(joined.live.prompt, '前からの依頼')
  assert.equal(noteOf(joined, false), 'Read b/c.ts')
})

test('Codex:依頼・命令・返事・コンテキスト量を読み、task_complete で積む', () => {
  const lines = [
    ...codexTurn(0, '調べて'),
    { type: 'response_item', timestamp: iso(1), payload: { type: 'custom_tool_call', name: 'exec', input: 'await tools.exec_command({cmd:"git status --short"})' } },
  ]
  const running = read('codex', lines)
  assert.equal(noteOf(running, false), 'Shell git status --short')
  const ran = read('codex', [...lines, item(2, 'CommandExecution', { command: ['pwsh.exe', '-Command', 'git status'] })])
  assert.deepEqual(ran.live.actions, ['Shell git status'])
  const done = read('codex', [
    ...lines,
    event(3, { type: 'token_count', info: { last_token_usage: { total_tokens: 250 }, model_context_window: 1000 }, rate_limits: { primary: { used_percent: 13, window_minutes: 10080, resets_at: 100 }, secondary: null } }),
    event(4, { type: 'task_complete', last_agent_message: '変わりなしです。' }),
  ])
  assert.equal(done.live, null)
  assert.equal(done.model, 'gpt-test')
  assert.deepEqual([done.tokens, done.window], [250, 1000])
  assert.deepEqual(done.limits.windows, [{ minutes: 10080, used: 13, resetsAt: 100_000 }])
  assert.deepEqual(done.steps.map(s => [s.prompt, s.answer]), [['調べて', '変わりなしです。']])
})

test('Codex:走っている途中の追い書きは同じ依頼。中断でも終わる。命令の包みを外す', () => {
  const log = read('codex', [...codexTurn(0, '調べて'), item(1, 'UserMessage', { content: [{ text: 'やっぱり直して' }] })])
  assert.equal(log.live.prompt, '調べて / やっぱり直して')
  feed(log, JSON.stringify(event(2, { type: 'turn_aborted' })))
  assert.equal(log.live, null)
  assert.equal(commandOf(['bash', '-lc', 'ls -la']), 'ls -la')
  assert.equal(commandOf(['git', 'log']), 'git log')
  assert.equal(commandOf(undefined), '')
})

// ── 集める ──

const uuid7 = (ms, tail) => {
  const hex = ms.toString(16).padStart(12, '0')

  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-${tail.padStart(12, '0')}`
}
const makeHome = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-deck-test-'))
  const at = { claude: path.join(root, 'claude'), codex: path.join(root, 'codex') }
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  const jsonl = lines => lines.map(line => `${JSON.stringify(line)}\n`).join('')

  return {
    root, at, put, jsonl,
    claude(id, info, lines = []) {
      put(path.join(at.claude, 'sessions', `${info.file ?? info.pid}.json`), JSON.stringify({ sessionId: id, cwd: 'C:\\w\\app', kind: 'interactive', startedAt: 1, ...info }))
      put(path.join(at.claude, 'projects', 'C--w-app', `${id}.jsonl`), jsonl(lines))
    },
    codex(id, meta, lines, day = new Date(bornAt(id))) {
      const dir = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0'))
      put(path.join(at.codex, 'thread-writer-locks', `${id}.lock`), '')
      const file = path.join(at.codex, 'sessions', ...dir, `rollout-x-${id}.jsonl`)
      put(file, jsonl([{ type: 'session_meta', payload: { id, source: 'cli', base_instructions: { text: 'あ'.repeat(60_000) }, ...meta } }, ...lines]))

      return file
    },
    done: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}
const ID = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

test('集める:Claude Code の状態。shell は空き、waiting は返事待ち、知らない値は決めつけない', t => {
  const home = makeHome()
  t.after(home.done)
  const pid = process.pid
  const lines = [user(0, '依頼'), says(1, [{ type: 'text', text: '終わりました。' }]), ended(2)]
  home.claude(ID(1), { pid, file: 1, name: 'a', status: 'shell', startedAt: 1 }, lines)
  home.claude(ID(2), { pid, file: 2, name: 'b', status: 'waiting', waitingFor: '許可', startedAt: 2 }, lines)
  home.claude(ID(3), { pid, file: 3, name: 'c', status: 'そのうち増える値', startedAt: 3 }, lines)
  home.claude(ID(4), { pid, file: 4, name: 'd', status: 'busy', startedAt: 4 }, [user(0, '依頼')])
  home.claude(ID(5), { pid: 2 ** 30, file: 5, name: '落ちた', status: 'busy' }, lines)
  home.claude(ID(6), { pid, file: 6, name: '裏方', status: 'busy', kind: 'print' }, lines)
  home.claude(ID(8), { pid, file: 8, name: '要約', status: 'busy', cwd: 'C:\\Temp\\flow-deck-ask-x1' }, lines)
  home.put(path.join(home.at.claude, 'sessions', '7.abc.key'), '読んではいけない')
  const list = new Collector(home.at).list(T0)
  assert.deepEqual(list.map(one => [one.name, one.state, one.note]), [
    ['a', 'idle', '裏で命令が動作中 · 終わりました。'],
    ['b', 'waiting', '許可'],
    ['c', 'idle', '終わりました。'],
    ['d', 'working', '依頼'],
  ])
  assert.deepEqual(new Collector(home.at).list(T0, ID(1)).map(one => one.name), ['b', 'c', 'd'])
  assert.equal('file' in publicOf(list[0]), false)
})

test('集める:Codex は開いている会話だけ。見張り役と exec と古いものは出さず、名前は後から付けたもの', t => {
  const home = makeHome()
  t.after(home.done)
  const now = Date.now()
  const main = uuid7(now - 5000, '1')
  const guard = uuid7(now - 4000, '2')
  const batch = uuid7(now - 3000, '3')
  const stale = uuid7(now - 2000, '4')
  const midnight = uuid7(now - 1000, '5')
  home.codex(main, {}, codexTurn(0, '調べて'))
  home.codex(guard, { parent_thread_id: main, source: { subagent: {} } }, codexTurn(0, 'x'))
  home.codex(batch, { source: 'exec' }, codexTurn(0, 'x'))
  const old = home.codex(stale, {}, codexTurn(0, 'x'))
  fs.utimesSync(old, new Date(now - 13 * 3_600_000), new Date(now - 13 * 3_600_000))
  home.codex(midnight, {}, [...codexTurn(0, 'y'), event(1, { type: 'task_complete', last_agent_message: 'はい。' })], new Date(now - 1000 - 86_400_000))
  home.put(path.join(home.at.codex, 'session_index.jsonl'), home.jsonl([{ id: main, thread_name: '前の名前' }, { id: main, thread_name: '監査' }]))
  assert.deepEqual(new Collector(home.at).list(now).map(one => [one.name, one.state, one.note]), [
    ['監査', 'working', '調べて'],
    ['Codex', 'idle', 'はい。'],
  ])
})

test('閉じた Codex:画面の数を超えた分だけ、合う画面が無く動きの無いものから外す。画面のある動作中は外さない', () => {
  const thread = (id, openedAt, activeAt, isIdle = true) => ({ id, openedAt, activeAt, isIdle })
  const M = 60_000
  // a は閉じたばかり(最後まで動いていた)、b は開いたまま長く空き。起動の時刻が合う b を残す。
  const a = thread('a', 10 * M, 90 * M)
  const b = thread('b', 50 * M + 1000, 51 * M)
  const c = thread('c', 20 * M, 30 * M)
  assert.deepEqual([...closedOf([a, b], [50 * M])], ['a'])
  assert.deepEqual([...closedOf([a, b], [50 * M, 1])], [])
  assert.deepEqual([...closedOf([a, b], [50 * M, 1, 2])], [])
  assert.deepEqual([...closedOf([a, b, c], [50 * M, 1])], ['c'])
  // 動いている途中のまま画面ごと閉じられたもの。書き込みが 1 分止まるまでは、まだ動いているとみなす。
  const killed = thread('d', 20 * M, 40 * M, false)
  assert.deepEqual([...closedOf([killed], [], 41 * M - 1)], [])
  assert.deepEqual([...closedOf([killed], [], 41 * M)], ['d'])
  // 画面のある空きより先に外す。画面のある途中のものと、herdr に出ているものは外さない。
  assert.deepEqual([...closedOf([b, killed], [50 * M], 90 * M)], ['d'])
  assert.deepEqual([...closedOf([thread('e', 50 * M, 51 * M, false), killed, b], [50 * M], 90 * M)], ['d', 'b'])
  assert.deepEqual([...closedOf([{ ...killed, isSeen: true }, { ...c, isSeen: true }], [], 90 * M)], [])
  assert.deepEqual([...closedOf([a, b], [])].sort(), ['a', 'b'])
})

test('Codex の画面か:裏方と 1 回きりの実行は数えず、依頼文に紛れた言葉では外さない', () => {
  assert.equal(isScreen('"C:\\a b\\codex.exe"'), true)
  assert.equal(isScreen('codex resume --last'), true)
  assert.equal(isScreen('codex "please exec this"'), true)
  assert.equal(isScreen('"C:\\x\\codex.exe" -c a=true app-server --listen unix://'), false)
  assert.equal(isScreen('codex exec --ephemeral -'), false)
  assert.deepEqual([secondsOf('01:05'), secondsOf('02:00:01'), secondsOf('1-00:00:10')], [65, 7201, 86410])
})

test('集める:画面の数が分かれば閉じた会話を外し、分からない間は全部出す', t => {
  const home = makeHome()
  t.after(home.done)
  const now = Date.now()
  const done = [...codexTurn(0, 'x'), event(1, { type: 'task_complete', last_agent_message: 'はい。' })]
  const [old, open] = [uuid7(now - 9000, '1'), uuid7(now - 5000, '2')]
  home.codex(old, {}, done)
  home.codex(open, {}, codexTurn(0, 'y'))
  const all = new Collector(home.at)
  assert.deepEqual(all.list(now).map(one => one.id), [old, open])
  all.screens = [now - 5500]
  assert.deepEqual(all.list(now).map(one => one.id), [open])
})

test('集める:どちらも入っていない PC では空の一覧', () => {
  const none = path.join(os.tmpdir(), 'flow-deck-none')
  assert.deepEqual(new Collector({ claude: none, codex: none }).list(), [])
})

test('続きから読む:書きかけの行と文字の途中を待ち、書き直されたら最初から', t => {
  const home = makeHome()
  t.after(home.done)
  const file = path.join(home.root, 'a.jsonl')
  const bytes = Buffer.from(`${JSON.stringify(user(0, '日本語の依頼'))}\n`)
  home.put(file, bytes.subarray(0, 100))
  const one = new Feed('claude', file, true)
  one.update()
  assert.equal(one.log.live, null)
  fs.appendFileSync(file, bytes.subarray(100))
  one.update()
  one.update()
  assert.equal(one.log.live.prompt, '日本語の依頼')
  home.put(file, `${JSON.stringify(user(9, '別'))}\n`)
  one.update()
  assert.equal(one.log.live.prompt, '別')
  assert.equal(one.log.steps.length, 0)
})

test('大きな記録:一覧は後ろだけ、開いた会話は全部読む', t => {
  const home = makeHome()
  t.after(home.done)
  const file = path.join(home.root, 'big.jsonl')
  const turns = Array.from({ length: 150 }, (_, i) => [user(i * 10, `依頼${i}`), says(i * 10 + 1, [{ type: 'text', text: 'あ'.repeat(3000) }]), ended(i * 10 + 2)]).flat()
  home.put(file, home.jsonl(turns))
  const tail = new Feed('claude', file, false)
  tail.update()
  const whole = new Feed('claude', file, true)
  whole.update()
  assert.equal(whole.log.steps.length, 150)
  assert.ok(tail.log.steps.length > 10 && tail.log.steps.length < 150)
  assert.equal(tail.log.steps.at(-1).prompt, '依頼149')
})

test('大きな記録:長い依頼の始まりが後ろに入らなければ、見つかるまでさかのぼる', t => {
  const home = makeHome()
  t.after(home.done)
  const file = path.join(home.root, 'long.jsonl')
  const call = s => ({ type: 'response_item', timestamp: iso(s), payload: { type: 'function_call', name: 'exec', arguments: 'あ'.repeat(3000) } })
  const talk = s => item(s, 'AgentMessage', { content: [{ text: 'あ'.repeat(3000) }] })
  const before = [...codexTurn(0, '前の依頼'), ...Array.from({ length: 600 }, (_, i) => call(i)), event(700, { type: 'task_complete', last_agent_message: 'はい。' })]
  // 道具を使っている時と、話しているだけの時。
  for (const line of [call, talk]) {
    home.put(file, home.jsonl([...before, ...codexTurn(1000, '長い依頼'), ...Array.from({ length: 200 }, (_, i) => line(1001 + i))]))
    assert.ok(fs.statSync(file).size > 6 * 1024 * 1024)
    const tail = new Feed('codex', file, false)
    tail.update()
    assert.deepEqual([tail.log.live?.turnId, tail.log.live?.prompt, tail.log.live?.startedAt], ['turn-1000', '長い依頼', T0 + 1_000_000])
    // 最初からは読まない。
    assert.equal(tail.log.steps.some(step => step.prompt === '前の依頼'), false)
    fs.appendFileSync(file, home.jsonl([event(2000, { type: 'task_complete', last_agent_message: '終わりました。' })]))
    tail.update()
    assert.deepEqual([tail.log.live, tail.log.steps.at(-1).id], [null, 'turn-1000'])
  }
})

// ── 画面と要約 ──

test('Codex のペイン:題の名前で探し、切れた名前も当てる。1 つに決まらなければ選ばない', () => {
  const pane = (id, title, agent = 'codex') => ({ pane_id: id, agent, terminal_title_stripped: title })
  const panes = [pane('1', '計画 | app'), pane('2', '計画', 'claude'), pane('3', 'とても長い会話の... | app'), pane('4', '監査 | a'), pane('5', '監査 | b')]
  assert.equal(codexPaneOf(panes, '計画'), '1')
  assert.equal(codexPaneOf(panes, 'とても長い会話の名前'), '3')
  assert.equal(codexPaneOf(panes, '監査'), undefined)
  assert.equal(codexPaneOf(panes, '計画2'), undefined)
  assert.equal(codexPaneOf(panes, ''), undefined)
})

test('Codex のペイン:許可待ちで題の頭に印が付いても、同じ会話と分かる', () => {
  for (const mark of ['!', '.']) {
    assert.equal(codexPaneOf([{ pane_id: '1', agent: 'codex', terminal_title_stripped: `[ ${mark} ] Action Required | 監査 | app` }], '監査'), '1')
  }
  assert.equal(codexPaneOf([{ pane_id: '1', agent: 'codex', terminal_title_stripped: '[ ! ] Action Required | app' }], '監査'), undefined)
})

test('herdr のペイン:会話の番号が分かればそれで、Codex は題でも探す。Claude Code は題では決めない', () => {
  const agents = [
    { pane_id: 'a', agent: 'codex', terminal_title_stripped: '計画 | app' },
    { pane_id: 'b', agent: 'claude', terminal_title_stripped: '計画', agent_session: { value: 's1' } },
    { pane_id: 'c', agent: 'codex', terminal_title_stripped: '別の名前 | app', agent_session: { value: 's2' } },
  ]
  assert.equal(agentOf(agents, 'claude', 's1', '計画')?.pane_id, 'b')
  assert.equal(agentOf(agents, 'claude', 's9', '計画'), undefined)
  assert.equal(agentOf(agents, 'codex', 's2', 'x')?.pane_id, 'c')
  assert.equal(agentOf(agents, 'codex', 's9', '計画')?.pane_id, 'a')
  assert.equal(agentOf(undefined, 'codex', 's2', 'x'), undefined)
})

test('herdr のスペース:自分のいない所のものにだけ、その名前を付ける', () => {
  const agents = [{ pane_id: 'w1:p1', workspace_id: 'w1' }, { pane_id: 'w2:p1', workspace_id: 'w2' }, { pane_id: 'w3:p1', workspace_id: 'w3' }, { pane_id: 'x' }]
  const names = { w1: '自分', w2: 'チーム' }
  assert.deepEqual(withSpaces(agents, names, 'w1:p6').map(one => one.space), [undefined, 'チーム', undefined, undefined])
  // 自分の場所が分からなければ、まとめない。
  assert.deepEqual(withSpaces(agents, names, undefined).map(one => one.space), [undefined, undefined, undefined, undefined])
})

test('集める:herdr が許可待ちと見た Codex は返事待ち。手が空いている時と、herdr の外では変えない', t => {
  const home = makeHome()
  t.after(home.done)
  const now = Date.now()
  const [busy, idle] = [uuid7(now - 5000, '1'), uuid7(now - 4000, '2')]
  home.codex(busy, {}, [...codexTurn(0, '調べて'), item(9, 'AgentMessage', { content: [{ text: '途中です。' }] })])
  home.codex(idle, {}, [...codexTurn(0, 'x'), event(1, { type: 'task_complete', last_agent_message: 'はい。' })])
  const collector = new Collector(home.at)
  const states = () => collector.list(now).map(one => [one.state, one.paneId])
  assert.deepEqual(states(), [['working', undefined], ['idle', undefined]])
  const at = (id, pane_id, agent_status) => ({ agent: 'codex', pane_id, agent_status, agent_session: { value: id } })
  collector.agents = [at(busy, 'p1', 'blocked'), at(idle, 'p2', 'blocked')]
  assert.deepEqual(states(), [['waiting', 'p1'], ['idle', 'p2']])
  const [one] = collector.list(now)
  assert.deepEqual([one.note, one.since], ['許可か答えを待っています', T0 + 9000])
  assert.equal(publicOf(one).paneId, 'p1')
  assert.equal('group' in publicOf(one), false)
  collector.agents = [{ ...at(busy, 'p1', 'working'), space: 'チーム' }]
  assert.equal(publicOf(collector.list(now)[0]).group, 'チーム')
  collector.agents = [at(busy, 'p1', 'working')]
  assert.equal(states()[0][0], 'working')
})

test('引数と、はじめに開くターミナル', () => {
  assert.deepEqual(parseArgs(['side', '--ai', '--focus', '監査']), { focus: '監査', isAi: true, color: '', isJson: false, hasPc: false, exclude: '', rest: ['side'] })
  assert.equal(parseArgs(['--no-ai']).isAi, false)
  const list = [{ id: '1', name: 'コード' }, { id: '2', name: '計画' }, { id: '3', name: '監査2' }]
  assert.equal(pickFocus(list, '').id, '2')
  assert.equal(pickFocus(list, '監査').id, '3')
  assert.equal(pickFocus([...list, { id: '4', name: '計画' }], '').id, '4')
  assert.equal(pickFocus(list, '1').id, '1')
  assert.equal(pickFocus(list.slice(0, 1), '').id, '1')
  assert.equal(pickFocus([], ''), undefined)
  // 番号で開いた会話が無くなったら、同じ道具・同じ名前の新しい会話へ。それも無ければ計画へ。
  const now = [{ id: '7', app: 'codex', name: 'コード' }, { id: '8', app: 'codex', name: '計画' }, { id: '9', app: 'claude', name: 'コード' }]
  assert.equal(pickFocus(now, '5', { app: 'codex', name: 'コード' }).id, '7')
  assert.equal(pickFocus(now, '5', { app: 'codex', name: '監査' }).id, '8')
  assert.equal(pickFocus(now, '5').id, '8')
})

test('端末への書き出し:右端をそろえ、変わった行だけ書く', () => {
  assert.equal(lineOf({ runs: [{ text: '流れ' }], right: { text: '3' } }, 10), '流れ     3')
  assert.equal(lineOf({ runs: [{ text: 'a', color: '#ff0010', isBold: true }] }, 10), '\u001b[1;38;2;255;0;16ma\u001b[0m')
  const painter = new Painter()
  assert.match(painter.diff(['a', 'b'], 0), /a.*b/s)
  assert.equal(painter.diff(['a', 'b'], 0), '')
  const next = painter.diff(['a', 'c'], 2)
  assert.ok(next.includes('\u001b[2;1H  c') && !next.includes('\u001b[1;1H'))
})

const step = id => ({ id, prompt: `依頼 ${id}`, answer: '返事です。続き', tools: [], at: 0 })

test('要約:頼むのは直近 5 つまで。失敗したら 1 分は頼まず、画面は依頼文のまま', async () => {
  let asked = 0
  const ai = new Summarizer(async system => {
    asked++

    return system.includes('GOAL:') ? 'GOAL: 目的\nTITLE: 見出し\nSTEP: 説明\nDECIDED: 決定\nOPEN: なし' : '1-7 | 本筋 | 章'
  }, 'x1')
  const steps = Array.from({ length: 7 }, (_, i) => step(String(i)))
  for (let i = 0; i < 10; i++) await ai.work(steps)
  assert.equal(asked, 5 + 1)
  assert.deepEqual([ai.goal, ai.decided, ai.open], ['目的', ['決定'], []])
  assert.deepEqual(ai.apply(steps, '名前').map(one => one.chapter), Array(7).fill('章'))

  // 開き直しても、控えがあるので頼まない。
  const again = new Summarizer(async () => assert.fail('頼んではいけない'), 'x1')
  await again.work(steps)
  assert.deepEqual([again.goal, again.apply(steps, '名前')[6].title], ['目的', '見出し'])

  let failed = 0
  const bad = new Summarizer(async () => {
    failed++
    throw new Error('x')
  }, 'x2')
  await bad.work(steps, T0)
  await bad.work(steps, T0 + 1000)
  assert.equal(failed, 1)
  assert.deepEqual(bad.apply(steps.slice(0, 1), '名前').map(one => [one.title, one.summary, one.chapter]), [['依頼 0', '返事です。続き', '名前']])
})

const ANSWER = 'NOW: 見本の作成\nJOB: 済 | 計画の確認\nJOB: 中 | 見本の作成\nJOB: 待 | 屋号の調査\nJOB: 何か | 読めない行\nASK: 案 A か B を選ぶ'

test('仕事の一覧:済・中・待を読み、多くて 8 件。NOW が無い返事は使わない', () => {
  assert.deepEqual(parseBrief(ANSWER), {
    now: '見本の作成',
    jobs: [{ state: 'done', name: '計画の確認' }, { state: 'doing', name: '見本の作成' }, { state: 'waiting', name: '屋号の調査' }],
    asks: ['案 A か B を選ぶ'],
  })
  const asks = text => parseBrief(`NOW: x\n${text}`).asks
  assert.deepEqual([asks(''), asks('ASK: なし'), asks('ASK: a\nASK: b\nASK: c')], [[], [], ['a', 'b']])
  for (const none of ['∅', '-', '—', '(なし)', 'なし。', '無し', 'None', 'N/A', '特になし']) assert.deepEqual(asks(`ASK: ${none}`), [], none)
  const many = n => parseBrief(`NOW: x\n${'JOB: 済 | a\n'.repeat(n)}`).jobs.length
  assert.deepEqual([many(8), many(9)], [8, 8])
  assert.equal(parseBrief('分かりません'), undefined)
})

test('仕事の一覧:変わった時だけ頼み、続けては頼まず、失敗しても前の一覧を残す', async () => {
  const id = ID(77)
  const log = read('claude', [user(0, '依頼'), says(1, [{ type: 'text', text: '返事' }])])
  let asked = 0
  const target = (ask, isIdle = false) => [{ id, isIdle, tail: log, whole: () => log, ask }]
  const good = async (system, prompt) => {
    asked++
    assert.match(prompt, /いま動いている依頼:\n依頼/)

    return ANSWER
  }
  // 2 枚の画面が同時に頼んでも 1 回。
  await Promise.all([refreshBriefs(target(good)), refreshBriefs(target(good))])
  assert.equal(asked, 1)
  assert.equal(briefOf(id).now, '見本の作成')
  // 同じ状態のままなら、時間がたっても頼まない。
  await refreshBriefs(target(good), Date.now() + 3_600_000)
  assert.equal(asked, 1)
  // 終わったら変わるが、30 秒は間を置く。
  const bad = async () => {
    asked++
    throw new Error('x')
  }
  assert.notEqual(briefKey(log, true), briefKey(log, false))
  await refreshBriefs(target(bad, true))
  assert.equal(asked, 1)
  await refreshBriefs(target(bad, true), Date.now() + 31_000)
  assert.equal(asked, 2)
  assert.equal(briefOf(id).jobs.length, 3)
  assert.match(briefPrompt(log, true, briefOf(id)), /済 \| 計画の確認[\s\S]*手が空いている/)
})

test('仕事の一覧:新しい依頼が来たら、前の依頼の名前と「あなたの番」を出さない。待ちの仕事は残す', async t => {
  const home = makeHome()
  t.after(home.done)
  const id = ID(78)
  const first = [user(0, '前の依頼'), says(1, [{ type: 'text', text: '返事' }]), ended(2)]
  const show = (status, lines) => {
    home.claude(id, { pid: process.pid, file: 1, name: 'a', status }, lines)

    return new Collector(home.at).list(T0)[0]
  }
  const before = show('idle', first)
  assert.deepEqual([before.job, before.request], [undefined, '前の依頼'])
  const log = read('claude', first)
  await refreshBriefs([{ id, isIdle: true, tail: log, whole: () => log, ask: async () => ANSWER }])
  const named = show('idle', first)
  assert.deepEqual([named.job, named.asks, named.queue], ['見本の作成', ['案 A か B を選ぶ'], ['屋号の調査']])
  const next = show('busy', [...first, user(10, '次の依頼')])
  assert.deepEqual([next.job, next.request, next.asks, next.queue], [undefined, '次の依頼', [], ['屋号の調査']])
})

test('控え:頼んでいる印は 1 つだけ取れ、落ちて残った印は 4 分で外れる', () => {
  const release = claim('t')
  assert.ok(release)
  assert.equal(claim('t'), undefined)
  const late = claim('t', Date.now() + 5 * 60_000)
  assert.ok(late)
  late()
  save('t', { a: 1 })
  assert.deepEqual([load('t'), load('無い')], [{ a: 1 }, undefined])
})

test('入口:知らない指示は 1、一覧は JSON、端末でなければ画面を開かない', () => {
  const entry = fileURLToPath(new URL('../plugin/cli/flow-deck.mjs', import.meta.url))
  const none = path.join(os.tmpdir(), 'flow-deck-none')
  const run = (...args) => spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: none, CODEX_HOME: none, HERDR_ENV: '', CODEX_THREAD_ID: '', TMUX: '', WT_SESSION: '' } })
  assert.deepEqual([run('snapshot', '--json').stdout.trim(), run('snapshot', '--json').status], ['[]', 0])
  // `--pc` を付けた時だけ形が変わる。付けない時の配列は、ほかの道具が読んでいる。
  const both = JSON.parse(run('snapshot', '--json', '--pc').stdout)
  assert.deepEqual([both.terminals, both.pc.total > both.pc.idle], [[], true])
  assert.equal(both.pc.size === undefined, process.platform === 'darwin')
  assert.equal(run('なにか').status, 1)
  assert.equal(run('watch').status, 1)
  assert.deepEqual([run('jump').status, run('jump', 'w1:p1').status, run('jump', '--help me').status], [1, 1, 1])
  assert.match(run().stderr, /自動で分割できません/)
  assert.match(run('--help').stdout, /flow-deck side/)
})

test('待ちの再判定に長い返事の結論と、空きになった直後の最終応答を渡す', () => {
  const log = read('claude', [user(0, '再監査'), says(1, [{ type: 'text', text: '途中'.repeat(300) + '照合完了' }]), ended(2),
    user(3, '追加確認'), says(4, [{ type: 'text', text: '追加指摘なし' }])])
  const prompt = briefPrompt(log, true)
  assert.match(prompt, /照合完了/)
  assert.match(prompt, /追加確認[\s\S]*追加指摘なし/)
  assert.doesNotMatch(prompt, /いま動いている依頼/)
  assert.notEqual(briefKey(log, true).split(':')[0], '4')
})

test('同名の待ちは最新の判定だけを使い、同じPRの別作業は残す', () => {
  const text = 'NOW: 再監査\nJOB: 済 | #42 再監査\nJOB: 待 | #42 再監査\nJOB: 待 | #42 記録\nJOB: 待 | #42 記録'
  assert.deepEqual(parseBrief(text).jobs.filter(j => j.state === 'waiting').map(j => j.name), ['#42 記録'])
  assert.equal(parseBrief('NOW: 再確認\nJOB: 待 | 再確認\nJOB: 済 | 再確認').jobs[0].state, 'waiting')
})
