// ターミナルの一覧と、画面 1 枚の組み立て。
import { expect, test } from 'claude-code/testing'

import type { Terminal } from '../types'
import { BAND, DANGER, WARN, progressBar } from '../hooks/domain/color'
import { flowLines } from '../hooks/domain/flow'
import { tally, terminalLines } from '../hooks/domain/terminals'
import { cells, ownPart, shortName } from '../hooks/domain/text'
import { composeScreen, limitOf, ownWords } from '../hooks/domain/view'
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

test('ターミナル:1 つ 2 行で、いまの依頼 1 つの状態・名前・経過と、待ちの数を出す', async () => {
  const list = [
    one('コード', { state: 'working', since: NOW - 252_000, note: 'Bash x', job: '最終確認の見本', request: '見本を作って', waiting: 1 }),
    one('監査', { app: 'codex' }),
    one('コード2', { state: 'waiting', note: '許可の確認', job: '架電リスト', waiting: 0 }),
  ]
  const lines = terminalLines(list, 50, 10, NOW)
  expect(lines.map(textOf)).toEqual([
    '● コード   ────────────  作業中|4:12',
    '  最終確認の見本  Bash x|待ち 1',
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

test('ターミナル:行がちょうど足りれば 2 行、1 行でも足りなければ詰め、それも入らなければ「ほか」', async () => {
  expect(terminalLines(LIST, 44, 6, NOW).length).toBe(6)
  expect(terminalLines(LIST, 44, 5, NOW).map(textOf)).toEqual([
    '● コード   Bash 関連テストを流す|4:12',
    '○ 監査     終わりました。|3分前',
    '◆ コード2  返事待ち: 許可の確認|3:00',
  ])
  expect(textOf(terminalLines([one('a', { job: '仕事' })], 44, 1, NOW)[0])).toBe('○ a  仕事|3分前')
  expect(terminalLines(LIST, 44, 3, NOW).length).toBe(3)
  expect(terminalLines(LIST, 44, 2, NOW).map(textOf)).toEqual(['● コード  Bash 関連テストを流す|4:12', '  ほか 2|'])
  expect(terminalLines([], 44, 6, NOW)).toEqual([])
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

test('あなたの発言:動いているターン、終わったターンの順に最後に打った文を出し、帯は幅ちょうど', async () => {
  const step = (text: string | undefined, at: number) => ({
    id: `${text}`, prompt: 'x', answer: '', tools: [], at: NOW, ...(text === undefined ? {} : { own: { text, at } }),
  })
  const steps = [step('古い文', 1), step('色を直して', NOW - 180_000), step(undefined, NOW)]
  const live = { turnId: 't', prompt: '届いた文', actions: [], tools: [], startedAt: NOW }
  expect(ownWords(steps, live)).toEqual({ text: '色を直して', at: NOW - 180_000 })
  expect(ownWords(steps, { ...live, own: { text: '続けて', at: NOW } })?.text).toBe('続けて')
  expect(ownWords([step(undefined, 1)], null)).toBeUndefined()
  for (const columns of [24, 50]) {
    const band = composeScreen({ ...EMPTY, steps }, columns, 40, NOW).rows.filter(row => row.runs[0]?.background === BAND.background)
    expect(band.length).toBe(1)
    expect(widthOf(band[0]!)).toBe(columns)
  }
  expect(textOf(composeScreen({ ...EMPTY, steps }, 50, 40, NOW).rows[2])).toBe(` 色を直して${' '.repeat(33)}3分前 |`)
  const long = composeScreen({ ...EMPTY, steps: [step('長い依頼'.repeat(40), NOW)] }, 50, 40, NOW).rows
  expect(long.filter(row => row.runs[0]?.background !== undefined).map(widthOf)).toEqual([50, 50])
})

test('人が打った部分:届いた文は空、入力の途中に差し込まれた報告は落とす', async () => {
  for (const relayed of [
    '計画から: 了解', 'planより #1 をお願いします', 'コード2より 終わりました', '<task-notification>x', 'あなたは「コード」です。読んで',
    '優先割込み #12 改番', '#12 4f511ff3 通常 push 済', '監査 #12 4f511ff3 照合OK', '優先 #12 fb268dc7 は保留', '段2 作業場(4f511ff3 起点)',
    '次4 draft #12 513e0887 check 成功', '独立監査担当。#12 を見て', 'コード2・見本はここ',
  ]) expect(ownPart(relayed)).toBe('')
  for (const typed of ['案件 1234567 を見て', 'defaced という語', 'コードの色を直して', 'コード2 はどう?', '#12 を先に見て']) {
    expect(ownPart(typed)).toBe(typed)
  }
  expect(ownPart('いま何をしてるか確認して、#12 54115cce の check 成功')).toBe('いま何をしてるか確認して、')
  expect(ownPart('止まってるの無駄だし、進めて監査 #12 7efc680d 照合OK')).toBe('止まってるの無駄だし、進めて')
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
