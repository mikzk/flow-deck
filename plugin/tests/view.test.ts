// ターミナルの一覧と、画面 1 枚の組み立て。
import { expect, test } from 'claude-code/testing'

import type { Terminal } from '../types'
import { DANGER, WARN, progressBar } from '../hooks/domain/color'
import { flowLines } from '../hooks/domain/flow'
import { nextPc } from '../hooks/domain/pc'
import { groupTerminals, tally, terminalLines } from '../hooks/domain/terminals'
import { cells, shortName } from '../hooks/domain/text'
import { composeScreen, limitOf } from '../hooks/domain/view'
import type { Row, Screen } from '../hooks/domain/view'

const NOW = 10_000_000
const one = (name: string, more: Partial<Terminal> = {}): Terminal => ({
  id: name, app: 'claude', name, state: 'idle', since: NOW - 180_000, note: '終わりました。', ...more,
})
const LIST = [
  one('コード', { state: 'working', since: NOW - 252_000, note: 'Bash 関連テストを流す' }),
  one('監査', { app: 'codex', percent: 31.4 }),
  one('コード2', { state: 'waiting', note: '許可の確認' }),
]
const textOf = (row: { runs: { text: string }[]; right?: { text: string } } | undefined) =>
  `${row?.runs.map(run => run.text).join('')}|${row?.right?.text ?? ''}`
const EMPTY: Screen = {
  meter: null, steps: [], live: null, agents: [], terminals: [], scroll: 0,
}
const widthOf = (row: Row) =>
  cells(row.lead?.text ?? '') + row.runs.reduce((n, run) => n + cells(run.text), 0) + cells(row.right?.text ?? '')

test('まとめ:ほかのスペースのものは、いつも 1 つの行にし、動いているものの名前を出す', async () => {
  const team = (name: string, more: Partial<Terminal> = {}) => one(name, { group: 'チーム', paneId: `w2:${name}`, ...more })
  const list = [one('計画'), team('指揮'), team('監査', { state: 'working', since: NOW - 60_000, waiting: 1 }), one('コード'), team('調査', { state: 'working', since: NOW - 90_000, waiting: 1 })]
  const made = groupTerminals(list)
  expect(made.map(each => each.name)).toEqual(['計画', 'チーム', 'コード'])
  // 押すと、はじめに開いたもの(指揮)へ行く。
  expect([made[1]?.id, made[1]?.paneId, made[1]?.waiting]).toEqual(['指揮', 'w2:指揮', 2])
  expect(terminalLines(made, 50, 6, NOW).slice(2, 4).map(textOf)).toEqual(['● チーム  ────────────  作業中|1:30', '  監査・調査|待ち 2'])
  // 待っているものがあれば、そこへ行けるようにし、だれが何を待つかを出す。
  const asked = groupTerminals([...list, team('コード 7', { state: 'waiting', note: '許可の確認', since: NOW - 5000 })])[1]
  expect([asked?.id, asked?.state, asked?.note]).toEqual(['コード 7', 'waiting', 'コード 7 許可の確認'])
  // 全部空いている時。
  expect(textOf(terminalLines(groupTerminals([team('指揮', { since: NOW - 600_000 }), team('監査')]), 50, 2, NOW)[1])).toBe('  2 つとも空き|')
  // 開いているものがまとめの中にあれば、その行が開いている行になる。
  expect(groupTerminals(list, '調査')[1]?.id).toBe('調査')
  // 1 つだけになっても、名前と場所は変わらない。動いているのが 1 つなら、していることも出す。
  const alone = (more: Partial<Terminal>) => groupTerminals([team('指揮', more), one('計画')])
  expect(alone({}).map(each => each.name)).toEqual(['チーム', '計画'])
  expect(alone({})[0]?.job).toBe('空き')
  expect(alone({ state: 'working', job: '再監査' })[0]?.job).toBe('指揮  再監査')
  expect(alone({ state: 'working' })[0]?.job).toBe('指揮')
})

test('まとめ:画面では一覧だけをまとめ、あなたの番と次の仕事は元の名前で出す', async () => {
  const list = ['指揮', '監査'].map((name, i) => one(name, { group: 'チーム', asks: i === 1 ? ['見本を見る'] : [], queue: [], waiting: 0 }))
  const shown = composeScreen({ ...EMPTY, terminals: list }, 60, 40, NOW).rows.map(textOf)
  expect(shown.some(text => text.includes('チーム'))).toBe(true)
  expect(shown).toContain('◆ 監査  見本を見る|')
  expect(shown.some(text => text.includes('指揮'))).toBe(false)
})

test('PC:一覧の下に 1 行だけ出し、メモリの埋まり具合で色を変える', async () => {
  const rowOf = (pc: Screen['pc'], rows = 40, terminals = LIST) =>
    composeScreen({ ...EMPTY, terminals, pc }, 60, rows, NOW).rows.find(row => row.runs[0]?.text.startsWith('PC'))
  expect(textOf(rowOf({ cpu: 24.4, memory: 86.2 }))).toBe('PC  CPU 24%  メモリ 86%  ━━━━━━━━━━──|')
  const colorOf = (memory: number) => rowOf({ cpu: 99, memory })?.runs.find(run => run.text.startsWith('メモリ'))?.color
  expect([84.9, 85, 92.9, 93].map(colorOf)).toEqual([undefined, WARN, WARN, DANGER])
  // CPU の跳ねでは騒がない。
  expect(rowOf({ cpu: 99, memory: 10 })?.runs.find(run => run.text.startsWith('CPU'))?.color).toBeUndefined()
  // まだ測れていない・分からないものは出さない。低い画面では、一覧と流れに場所を譲る。
  expect(textOf(rowOf({ memory: 50 }))).toBe('PC  メモリ 50%  ━━━━━━──────|')
  expect(textOf(rowOf({ cpu: 5 }))).toBe('PC  CPU 5%|')
  expect([rowOf(undefined), rowOf({}), rowOf({ cpu: 1, memory: 1 }, 23)]).toEqual([undefined, undefined, undefined])
  for (const columns of [24, 30, 60]) {
    const row = composeScreen({ ...EMPTY, terminals: LIST, pc: { cpu: 100, memory: 100 } }, columns, 40, NOW).rows.find(one => one.runs[0]?.text === 'PC')
    expect(row !== undefined && widthOf(row) <= columns).toBe(true)
  }
})

test('PC:CPU は 2 回目から、前との差で出し、急な跳ねをならす', async () => {
  const first = nextPc(undefined, { idle: 100, total: 200, used: 3, size: 4 })
  expect([first.cpu, first.memory]).toEqual([undefined, 75])
  const second = nextPc(first, { idle: 180, total: 300, used: 2, size: 4 })
  expect([Math.round(second.cpu ?? 0), second.memory]).toEqual([20, 50])
  expect(Math.round(nextPc(second, { idle: 180, total: 400, used: 2, size: 4 }).cpu ?? 0)).toBe(60)
  // 進んでいない・巻き戻った(PC が起き直した)時は、前の値のまま。
  expect(Math.round(nextPc(second, { idle: 180, total: 300, used: 2, size: 4 }).cpu ?? 0)).toBe(20)
  expect(Math.round(nextPc(second, { idle: 1, total: 2, used: 2, size: 4 }).cpu ?? 0)).toBe(20)
  expect(nextPc(undefined, { idle: 1, total: 2 }).memory).toBeUndefined()
})

test('ターミナル:1 つ 2 行で、いまの依頼 1 つの状態・名前・経過と、待ちの数を出す', async () => {
  const list = [
    one('コード', { state: 'working', since: NOW - 252_000, note: 'Bash x', job: '最終確認の見本', request: '見本を作って', waiting: 1 }),
    one('監査', { app: 'codex' }),
    one('コード2', { state: 'waiting', note: '許可の確認', job: '架電リスト', waiting: 0 }),
  ]
  const lines = terminalLines(list, 50, 10, NOW)
  expect(lines.map(textOf)).toEqual([
    '● コード   ────────────  作業中|4:12',
    '  最終確認の見本|待ち 1',
    '○ 監査     Codex|3分前',
    '  終わりました。|',
    '◆ コード2  ────────────  返事待ち|3:00',
    '  返事待ち: 許可の確認|',
  ])
  expect(lines[4]?.runs[0]?.color).toBe(WARN)
  expect(tally(LIST)).toBe('動作中 1 · 返事待ち 1 · 空き 1')
  expect(tally([])).toBe('')
})

test('依頼の状態:終われば線がいっぱいで「済」、名前がまだなら依頼の文を出し、依頼が無ければ線も出さない', async () => {
  const lines = (more: Partial<Terminal>) => terminalLines([one('a', more)], 50, 2, NOW).map(textOf)
  expect(lines({ job: '見本の作成' })).toEqual(['○ a  ━━━━━━━━━━━━  済|3分前', '  見本の作成|'])
  expect(lines({ request: '見本を作って' })).toEqual(['○ a  ━━━━━━━━━━━━  済|3分前', '  終わりました。|'])
  expect(lines({ state: 'working', request: '見本を作って', note: '見本を作って' })).toEqual(['● a  ────────────  作業中|3:00', '  見本を作って|'])
  expect(lines({})[0]).toBe('○ a  Claude|3分前')
})

test('ターミナル:行がちょうど足りれば 2 行、1 行でも足りなければ動いているもの以外を詰め、それも入らなければ「ほか」', async () => {
  expect(terminalLines(LIST, 44, 6, NOW).length).toBe(6)
  expect(terminalLines(LIST, 44, 5, NOW).map(textOf)).toEqual([
    '● コード   Claude|4:12',
    '  考え中|',
    '○ 監査     終わりました。|3分前',
    '◆ コード2  返事待ち: 許可の確認|3:00',
  ])
  expect(terminalLines(LIST, 44, 3, NOW).map(textOf)[0]).toBe('● コード   考え中|4:12')
  expect(textOf(terminalLines([one('a', { job: '仕事' })], 44, 1, NOW)[0])).toBe('○ a  仕事|3分前')
  expect(terminalLines(LIST, 44, 3, NOW).length).toBe(3)
  expect(terminalLines(LIST, 44, 2, NOW).map(textOf)).toEqual(['● コード  考え中|4:12', '  ほか 2|'])
  expect(terminalLines([], 44, 6, NOW)).toEqual([])
})

test('ターミナル:詰めた一覧でも、動いているものは入る分だけ線を出す', async () => {
  const busy = (name: string) => one(name, { state: 'working', since: 0, job: `${name}の仕事` })
  const list = [busy('a'), one('b', { job: '済んだ仕事' }), busy('c')]
  expect(terminalLines(list, 50, 5, NOW).map(textOf)).toEqual([
    '● a  ────────────  作業中|', '  aの仕事|', '○ b  済んだ仕事|3分前', '● c  ────────────  作業中|', '  cの仕事|',
  ])
  // 1 行分しか余らなければ、上のものだけ。
  expect(terminalLines(list, 50, 4, NOW).map(textOf)).toEqual([
    '● a  ────────────  作業中|', '  aの仕事|', '○ b  済んだ仕事|3分前', '● c  cの仕事|',
  ])
  expect(terminalLines(list, 50, 3, NOW).length).toBe(3)
  expect(terminalLines(list, 50, 2, NOW).map(textOf)).toEqual(['● a  aの仕事|', '  ほか 2|'])
})

test('ターミナル:時刻が分からない時は何も書かない。数字キーは画面で切り替えられる時だけ', async () => {
  expect(textOf(terminalLines([one('a', { since: 0 })], 44, 4, NOW)[0])).toBe('○ a  Claude|')
  expect(textOf(terminalLines(LIST, 44, 10, NOW, '監査', true)[2])).toBe('2 ○ 監査     Codex|3分前')
})

test('短い名前:長い名前は担当の言葉だけに。短い名前と、担当の無い名前はそのまま', async () => {
  expect(shortName('あなたはコード2担当。既存案件には着手せず')).toBe('コード2')
  expect(shortName('あなたは独立監査担当。コードは直さない')).toBe('監査')
  expect(shortName('計画')).toBe('計画')
  expect(shortName('コードの相談')).toBe('コードの相談')
  expect(shortName('ユーザーフォルダ全体を整理')).toBe('ユーザーフォルダ全体を整理')
})

test('画面:どの大きさでも行の数と幅を守る', async () => {
  const steps = Array.from({ length: 30 }, (_, i) => ({
    id: `s${i}`, prompt: `長い依頼の文です、とても長い依頼の文です ${i}`, answer: '', tools: [], at: 0,
    title: `見出し ${i}`, summary: 'とても長い説明の文がここに入ります。'.repeat(4), chapter: `章 ${Math.floor(i / 5)}`, isSide: i % 10 > 4,
  }))
  const full: Screen = {
    ...EMPTY, steps,
    terminals: Array.from({ length: 9 }, (_, i) => one(`とても長い名前のターミナル ${i}`, { note: '長い説明'.repeat(20), asks: ['長い確認ごと'.repeat(9)], queue: ['長い仕事'.repeat(9), 'b'] })),
    live: { turnId: 't', prompt: '長い依頼'.repeat(20), actions: ['Bash '.repeat(30)], tools: [], startedAt: 0 },
    meter: { model: 'claude-opus-4-5', tokens: 190_000, window: 200_000, percent: 95 }, hint: 'q 終了',
  }
  for (const columns of [24, 44, 90]) {
    for (const rows of [14, 24, 45, 80]) {
      const made = composeScreen(full, columns, rows, NOW)
      expect(made.rows.length).toBe(rows)
      for (const row of made.rows) expect(widthOf(row)).toBeLessThanOrEqual(columns)
    }
  }
})

test('あなたの番と次の仕事:止まっている許可を先に。無い欄は見出しごと出さない', async () => {
  const list = [
    one('監査', { asks: ['見本を見て OK か返す'] }),
    one('コード2', { state: 'waiting', note: 'コマンドの許可', queue: ['通知先の変更', '屋号の調査'] }),
  ]
  const shown = (terminals: Terminal[], rows = 40) =>
    composeScreen({ ...EMPTY, terminals }, 50, rows, NOW).rows.map(textOf).filter(text => /^(あなたの番|次の仕事|◆ |· )/.test(text))
      .filter(text => !/\d:\d\d$/.test(text))
  expect(shown(list)).toEqual([
    'あなたの番|2', '◆ コード2  コマンドの許可|', '◆ 監査     見本を見て OK か返す|',
    '次の仕事|2', '· コード2  通知先の変更|', '· コード2  屋号の調査|',
  ])
  expect(shown([one('コード')])).toEqual([])
  const many = [one('a', { asks: ['1', '2', '3', '4', '5'] })]
  expect(shown(many).length).toBe(5)
  expect(shown(many, 33).length).toBe(3)
  expect(shown(many)[0]).toBe('あなたの番|5')
})

test('いちばん上:1 行だけで、70% を超えると注意、90% から危険の色。大きさが分からなければ量を出す', async () => {
  const at = (percent: number | undefined) =>
    composeScreen({ ...EMPTY, title: '計画', meter: { model: 'm', tokens: 1500, window: 100, percent } }, 50, 30, NOW).rows
  expect(textOf(at(70)[0])).toBe('計画  m  文脈 70%|')
  expect(textOf(at(70)[1])).toBe('|')
  expect(at(70)[0]?.runs[2]?.color).toBeUndefined()
  expect(at(71)[0]?.runs[2]?.color).toBe(WARN)
  expect(at(90)[0]?.runs[2]?.color).toBe(DANGER)
  expect(textOf(at(undefined)[0])).toBe('計画  m  文脈 1.5k|')
})

test('Codex の使用制限:新しい記録を使い、短い枠から並べ、もう戻った枠は出さない', async () => {
  const week = (used: number, resetsAt = NOW + 1) => ({ minutes: 10_080, used, resetsAt })
  const short = { minutes: 300, used: 40, resetsAt: NOW + 1 }
  expect(limitOf([one('a', { limits: { at: 1, windows: [week(5)] } }), one('b', { limits: { at: 2, windows: [week(13), short] } })], NOW)?.text)
    .toBe('Codex 5時間 40% · 週 13% 使用')
  expect(limitOf([one('a', { limits: { at: 1, windows: [week(99, NOW)] } })], NOW)).toBeUndefined()
  expect(limitOf([one('a')], NOW)).toBeUndefined()
  const color = (used: number) => limitOf([one('a', { limits: { at: 1, windows: [week(used)] } })], NOW)?.color
  expect([color(80), color(81), color(95)]).toEqual([undefined, WARN, DANGER])
})

test('流れ:余りがあれば手前の節も新しい方から開き、ちょうど収まる所で止める', async () => {
  const steps = ['a', 'a', 'b', 'b', 'c'].map((chapter, i) => ({
    id: `${i}`, prompt: '', answer: '', tools: [], at: 0, title: `見出し${i}`, summary: '説明', chapter,
  }))
  const shown = (room: number) =>
    flowLines(steps, false, 40, 0, room).map(line => line.runs.map(run => run.text).join('')).filter(text => text.startsWith('· '))
  // 閉じた時の行数は 7(節 3・間 2・見出し 1・説明 1)。
  expect(shown(8)).toEqual(['· 見出し4'])
  expect(shown(9)).toEqual(['· 見出し2', '· 見出し3', '· 見出し4'])
  expect(shown(10).length).toBe(3)
  expect(shown(11).length).toBe(5)
  expect(flowLines(steps, false, 40, 0, 11).length).toBe(11)
  // 途中の枝を開いても、本筋の線は切れない。
  const side = steps.map(step => ({ ...step, isSide: step.chapter === 'b' }))
  expect(flowLines(side, false, 40, 0, 20).map(line => line.rail)).toEqual(['●', '│', '│', '├─○', '│\u00a0│', '│\u00a0│', '│', '●', '│', '│'])
})

test('いちばん上の 1 行のすぐ下は一覧。打った文は出さない', async () => {
  const live = { turnId: 't', prompt: '打った文', actions: [], tools: [], startedAt: NOW }
  const top = (terminals: Terminal[]) =>
    composeScreen({ ...EMPTY, title: '計画', live, terminals }, 50, 40, NOW).rows.slice(1, 3).map(textOf)
  expect(top([one('コード')])).toEqual(['|', 'ターミナル|空き 1'])
  expect(top([])).toEqual(['|', '流れ|1 ターン目'])
})

test('進み具合の光:動いている間だけ走り、線の形と長さは変えない', async () => {
  const text = (now?: number) => progressBar(4, 12, now).map(run => run.text).join('')
  for (const now of [undefined, 0, 500, 850, 1200, 1699]) expect(text(now)).toBe('━━━━────────')
  const look = (now?: number, phase = 0) => JSON.stringify(progressBar(4, 12, now, phase))
  expect(look(700)).not.toBe(look(900))
  expect(look(700)).toBe(look(700 + 1700))
  expect(look(700)).toBe(look(840, 140))
  const line = (state: Terminal['state'], now: number) =>
    JSON.stringify(terminalLines([one('a', { state, since: 0, job: 'x' })], 50, 2, now)[0]?.runs.slice(2))
  expect(line('idle', 700)).toBe(line('idle', 900))
  expect(line('working', 700)).not.toBe(line('working', 900))
})
