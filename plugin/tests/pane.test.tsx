// ペインを mount して、描画が丸ごと落ちていないことを確かめる。
import type { EngineInterface } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { beatEvery, openBehind } from '../hooks/app/session'

const PANE = {
  plugin: 'flow-deck',
  component: 'Pane',
  requestId: 'flow-deck',
  props: {
    title: 'flow',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

test('何も無い時:流れの見出しと案内の文が出る', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^流れ$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /ターン$/ }))?.text).toBe('0\u00a0ターン')
  expect(await ui.find({ type: 'Text', text: /最初のターンが終わると/ })).toBeDefined()
  await ui.unmount()
})

test('ターンが終わると流れに積まれ、走っている間は「いま」に出る', async ($, on) => {
  // ここのフックがエンジンの代わりに答える。
  mock.clock(on, { now: 1000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('tool.call', () => ({ result: {} }))

  await $.turn.start({ turnId: 't1', text: 'ペインを分けてください' })
  await $.tool.call({ tool: 'Bash', command: 'ls', description: '一覧を見る' })

  const running = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const shown = (await running.findAll({ type: 'Text' })).map(text => text.text).join('')
  expect(shown).toContain('1\u00a0ターン目')
  expect(shown).toContain('ペインを分けてください')
  expect(shown).not.toContain('一覧を見る')
  await running.unmount()

  await $.turn.complete({ turnId: 't1', answer: '分けました', durationMs: 10, isAborted: false, reason: 'answer' })
  const done = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await done.find({ type: 'Text', text: /ターン$/ }))?.text).toBe('1\u00a0ターン')
  // 要約が付くまでは、依頼文がそのまま見出しになる。押すとその発言へ飛ぶボタン。
  expect(await done.find({ type: 'Button', key: 'turn:t1' })).toBeDefined()
  await done.unmount()
})

const TERMINAL = { id: 'x', app: 'codex', name: '監査', state: 'working', since: 0, note: 'Shell npm test' }

test('ターミナル:集めた結果がペインに出る。自分も一覧に入り、名前がいちばん上に出る', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  const asked: string[][] = []
  on('command.register', () => ({ value: { command: 'flow-deck' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'me' }))
  on('process.run', (_, e) => {
    asked.push([...e.argv])

    return {
      value: {
        exitCode: 0, stdout: JSON.stringify({ terminals: [{ ...TERMINAL, paneId: 'w1:p4' }, { ...TERMINAL, id: 'me', app: 'claude', name: '計画', state: 'idle', note: '終わりました。' }], pc: { idle: 1, total: 2, used: 9, size: 10 } }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false,
      },
    }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(3100)

  expect(asked[0]?.slice(2)).toEqual(['snapshot', '--json', '--pc'])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const shown = (await ui.findAll({ type: 'Text' })).map(text => text.text).join('')
  expect(shown.startsWith('計画')).toBe(true)
  expect(shown).toContain('動作中\u00a01\u00a0·\u00a0空き\u00a01')
  expect((await ui.find({ type: 'Text', text: /^\u00a0計画/ }))?.props.bold).toBe(true)
  expect(shown).toContain('監査')
  expect(shown).not.toContain('npm')
  expect(shown).toContain('メモリ\u00a090%')
  // 一覧の行を押すと、そのターミナルへ飛ぶ。場所の分からない行と自分は押せない。
  expect(await ui.find({ type: 'Button', key: 'terminal:me' })).toBeUndefined()
  await ui.press({ key: 'terminal:x' })
  expect(asked.at(-1)?.slice(2)).toEqual(['jump', 'w1:p4'])
  await ui.unmount()
})

test('ほかのターミナル:集められない時は、空の一覧ではなくわけを出す', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  on('command.register', () => ({ value: { command: 'flow-deck' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'me' }))
  on('process.run', () => ({
    value: { exitCode: 1, stdout: '', stderr: 'x', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(3100)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /一覧を読めません/ })).toBeDefined()
  await ui.unmount()
})

test('描き直す間隔:自分が動いている間だけ速く、何も動いていなければ 1 秒', async () => {
  const still = { isRunning: false, isTyping: false, isOtherWorking: false }
  expect(beatEvery({ ...still, isRunning: true })).toBe(50)
  expect(beatEvery({ ...still, isTyping: true })).toBe(50)
  expect(beatEvery({ ...still, isOtherWorking: true })).toBe(83)
  expect(beatEvery(still)).toBe(1000)
})

test('ほかの mod のペインが開いた後に、自分のペインを 1 回だけ開く', async () => {
  const opened: string[] = []
  const engine = {
    ui: {
      open: async (pane: { id: string }) => {
        opened.push(pane.id)

        return { isPlaced: true }
      },
    },
  } as unknown as EngineInterface
  await openBehind(engine, 'flow-deck')
  expect(opened).toEqual([])
  await openBehind(engine, 'cockpit')
  await openBehind(engine, 'another')
  expect(opened).toEqual(['flow-deck'])
})

test('会話の中:自分が打った発言も伝言も、本体の描き方のまま', async ($, on) => {
  on('ui.render', { component: 'UserMessage' }, (engine, e) => {
    const { Text } = engine.ui.resolve(e)

    return <Text>本体の描き方</Text>
  })
  const row = (kind: 'composer' | 'peer') => ({
    plugin: 'flow-deck', component: 'UserMessage', requestId: `row-${kind}`, surface: 'terminal',
    props: { text: '直してください', origin: { kind }, isExpanded: false },
  }) as const
  const own = await $.ui.mount(row('composer'))
  expect((await own.find({ type: 'Text' }))?.text).toBe('本体の描き方')
  await own.unmount()
  const peer = await $.ui.mount(row('peer'))
  expect((await peer.find({ type: 'Text' }))?.text).toBe('本体の描き方')
  await peer.unmount()
})

test('動作中の行:ペインが見えている間だけ同じ光で描き、それ以外は本体に任せる', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  let isShown = true
  on('command.register', () => ({ value: { command: 'flow-deck' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'flow-deck', isShown, isPlaced: isShown }] as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'me' }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('ui.render', { component: 'Spinner' }, (engine, e) => {
    const { Text } = engine.ui.resolve(e)

    return <Text>本体の描き方</Text>
  })
  const SPINNER = {
    plugin: 'flow-deck', component: 'Spinner', requestId: 'spinner', surface: 'terminal',
    props: { word: 'Sauteing', message: null, suffix: '…', mode: 'thinking' },
  } as const
  const shown = async () => {
    const ui = await $.ui.mount(SPINNER)
    const text = (await ui.findAll({ type: 'Text' })).map(one => one.text).join('')
    await ui.unmount()

    return text
  }
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(700)
  expect(await shown()).toBe('本体の描き方')
  await $.turn.start({ turnId: 't1', text: '直して' })
  expect(await shown()).toMatch(/^● Sauteing…  ─{24}  [\d:]+$/) // 経過は本物の時計なので、形だけを見る。
  isShown = false
  await clock.advance(700)
  expect(await shown()).toBe('本体の描き方')
})
