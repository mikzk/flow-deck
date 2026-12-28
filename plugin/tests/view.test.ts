// ターミナルの一覧と、画面 1 枚の組み立て。
import { expect, test } from 'claude-code/testing'

import type { Terminal } from '../types'
import { DANGER, WARN } from '../hooks/domain/color'
import { tally, terminalLines } from '../hooks/domain/terminals'
import { cells, shortName } from '../hooks/domain/text'
import { composeScreen } from '../hooks/domain/view'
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
  meter: null, goal: '', steps: [], live: null, agents: [], decided: [], open: [], terminals: [], scroll: 0,
}
const widthOf = (row: Row) =>
  cells(row.lead?.text ?? '') + row.runs.reduce((n, run) => n + cells(run.text), 0) + cells(row.right?.text ?? '')

test('ターミナル:1 つ 2 行で、名前・進み具合の線・経過と、仕事・待ちの数を出す', async () => {
  const list = [
    one('コード', { state: 'working', since: NOW - 252_000, note: 'Bash x', job: '最終確認の見本', done: 3, total: 4, waiting: 1 }),
    one('監査', { app: 'codex' }),
    one('コード2', { state: 'waiting', note: '許可の確認', job: '架電リスト', done: 0, total: 2, waiting: 0 }),
  ]
  const lines = terminalLines(list, 50, 10, NOW)
  expect(lines.map(textOf)).toEqual([
    '● コード   ━━━━━━━━━───  3/4|4:12',
    '  最終確認の見本|待ち 1',
    '○ 監査     Codex|3分前',
    '  終わりました。|',
    '◆ コード2  ────────────  0/2|3:00',
    '  返事待ち: 許可の確認|',
  ])
  expect(lines[4]?.runs[0]?.color).toBe(WARN)
  expect(tally(LIST)).toBe('動作中 1 · 返事待ち 1 · 空き 1')
  expect(tally([])).toBe('')
})

test('進み具合:全部終わればいっぱい、仕事が 0 件なら線を出さない、数がおかしくても幅を守る', async () => {
  const bar = (done: number, total: number) =>
    textOf(terminalLines([one('a', { job: 'x', done, total })], 50, 2, NOW)[0])
  expect(bar(5, 5)).toBe('○ a  ━━━━━━━━━━━━  5/5|3分前')
  expect(bar(9, 5)).toBe('○ a  ━━━━━━━━━━━━  5/5|3分前')
  expect(bar(0, 0)).toBe('○ a  Claude|3分前')
})

test('ターミナル:行がちょうど足りれば 2 行、1 行でも足りなければ詰め、それも入らなければ「ほか」', async () => {
  expect(terminalLines(LIST, 44, 6, NOW).length).toBe(6)
  expect(terminalLines(LIST, 44, 5, NOW).map(textOf)).toEqual([
    '● コード   Bash 関連テストを流す|4:12',
    '○ 監査     終わりました。|3分前',
    '◆ コード2  返事待ち: 許可の確認|3:00',
  ])
  expect(textOf(terminalLines([one('a', { job: '仕事', done: 1, total: 3 })], 44, 1, NOW)[0])).toBe('○ a  1/3  仕事|3分前')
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
    ...EMPTY, steps, goal: '目的の文'.repeat(20), decided: ['a'.repeat(90), 'b', 'c'], open: ['d', 'e'],
    terminals: Array.from({ length: 9 }, (_, i) => one(`とても長い名前のターミナル ${i}`, { note: '長い説明'.repeat(20) })),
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

test('計器:70% ちょうどまでは平常、超えると注意、90% から危険の色と一言', async () => {
  const at = (percent: number) =>
    composeScreen({ ...EMPTY, meter: { model: 'm', tokens: 1, window: 100, percent } }, 50, 30, NOW).rows
  expect(at(70)[1]?.right?.color).toBeUndefined()
  expect(at(71)[1]?.right?.color).toBe(WARN)
  expect(textOf(at(71)[3])).toBe('区切りのよい所で圧縮を|')
  expect(at(90)[1]?.right?.color).toBe(DANGER)
  expect(textOf(at(0)[2])).toBe(`${'─'.repeat(50)}|`)
})
