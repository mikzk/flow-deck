// 画面 1 枚の組み立て。Claude Code のペインと単体の画面は、ここが返す行を塗るだけ。
//   上  名前・コンテキスト量・使用制限(1 行)、ほかのターミナル、あなたの番、次の仕事
//   中  流れ(ここだけスクロールする)
//   下  いま
import type { Live, Meter, Step, Sub, Terminal } from '../../types'
import { DANGER, WARN, progressBar } from './color'
import type { Run } from './color'
import { flowLines, footLines, windowOf } from './flow'
import type { Line, Target } from './flow'
import type { Pc } from './pc'
import { groupTerminals, tally, terminalLines } from './terminals'
import { ago, cells, clip, formatTokens, modelName } from './text'

export type Press =
  | { kind: 'turn'; target: Target & { id: string } }
  | { kind: 'terminal'; id: string; paneId?: string }

export type Row = { lead?: Run; runs: Run[]; right?: Run; press?: Press }

export type Screen = {
  meter: Meter | null
  steps: readonly Step[]
  live: Live | null
  agents: readonly Sub[]
  terminals: readonly Terminal[]
  scroll: number
  /** いちばん上に出す名前(単体の画面で開いているターミナル)。 */
  title?: string
  selected?: string
  hasKeys?: boolean
  /** いちばん下の 1 行。 */
  hint?: string
  /** ターミナルの一覧が取れない時のわけ。 */
  problem?: string
  /** この PC の忙しさ。 */
  pc?: Pc
}

const BLANK: Row = { runs: [] }
const label = (text: string, right = ''): Row => ({
  runs: [{ text, isDim: true }],
  right: right === '' ? undefined : { text: right, isDim: true },
})

/** 幅を超える分を落とす。 */
const clipRuns = (runs: readonly Run[], max: number): Run[] => {
  const out: Run[] = []
  let left = max
  for (const run of runs) {
    if (left <= 0) break
    const text = clip(run.text, left)
    out.push({ ...run, text })
    left -= cells(text)
  }

  return out
}

/** 行を幅に収める。右端の文字は残し、左を切る。 */
export const fit = (row: Row, columns: number): Row => {
  const side = row.right === undefined ? 0 : cells(row.right.text) + 1
  const lead = row.lead === undefined ? 0 : cells(row.lead.text)

  return { ...row, runs: clipRuns(row.runs, Math.max(0, columns - side - lead)) }
}

const toneOf = (used: number, warn: number, danger: number): string | undefined =>
  used >= danger ? DANGER : used > warn ? WARN : undefined

const windowName = (minutes: number): string =>
  minutes % 10_080 === 0
    ? minutes === 10_080 ? '週' : `${minutes / 10_080}週`
    : minutes % 1440 === 0 ? `${minutes / 1440}日` : `${Math.round(minutes / 60)}時間`

/** 「Codex 週 13% 使用」。いちばん新しい記録だけを見る。もう戻った枠は、古い数字なので出さない。 */
export const limitOf = (list: readonly Terminal[], now: number): Run | undefined => {
  const latest = list.flatMap(one => one.limits ?? []).sort((a, b) => b.at - a.at)[0]
  const windows = (latest?.windows ?? []).filter(one => one.resetsAt > now).sort((a, b) => a.minutes - b.minutes)
  if (windows.length === 0) return undefined
  const color = toneOf(Math.max(...windows.map(one => one.used)), 80, 95)

  return {
    text: `Codex ${windows.map(one => `${windowName(one.minutes)} ${Math.round(one.used)}%`).join(' · ')} 使用`,
    color,
    isDim: color === undefined,
  }
}

/** いちばん上の 1 行: 名前・モデル・コンテキスト量と、Codex の使用制限。 */
const headerRow = (s: Screen, now: number): Row => {
  const model = modelName(s.meter?.model ?? '').name || '…'
  const percent = s.meter?.percent
  const color = percent === undefined ? undefined : toneOf(percent, 70, 90)
  const amount =
    percent !== undefined
      ? `文脈 ${Math.round(Math.min(100, Math.max(0, percent)))}%`
      : s.meter?.tokens === undefined ? '' : `文脈 ${formatTokens(s.meter.tokens)}`

  return {
    runs: [
      { text: s.title ?? model, isBold: true },
      { text: `  ${s.title === undefined ? '' : `${model}  `}`, isDim: true },
      { text: amount, color, isDim: color === undefined },
    ],
    right: limitOf(s.terminals, now),
  }
}

const PC_BAR = 12
/** 「PC  CPU 24%  メモリ 86%  ━━」。足りなくなると困るのはメモリなので、色はメモリだけに付ける。 */
const pcRow = ({ cpu, memory }: Pc): Row | undefined => {
  if (cpu === undefined && memory === undefined) return undefined
  const color = memory === undefined ? undefined : toneOf(memory, 84.99, 93)
  const runs: Run[] = [{ text: 'PC', isDim: true }]
  if (cpu !== undefined) runs.push({ text: '  ' }, { text: `CPU ${Math.round(cpu)}%`, isDim: true })
  if (memory !== undefined) {
    const filled = Math.min(PC_BAR, Math.max(0, Math.floor((memory / 100) * PC_BAR)))
    const bar: Run[] = color === undefined ? progressBar(filled, PC_BAR) : [{ text: '━'.repeat(filled), color }, { text: '─'.repeat(PC_BAR - filled), isDim: true }]
    runs.push({ text: '  ' }, { text: `メモリ ${Math.round(memory)}%`, color, isDim: color === undefined }, { text: '  ' }, ...bar.filter(run => run.text !== ''))
  }

  return { runs }
}

const rowOf = (line: Line): Row => {
  const gutter = line.gutter ?? 3

  return {
    lead: {
      text: line.rail + ' '.repeat(Math.max(0, gutter - cells(line.rail))),
      color: line.railColor,
      isDim: line.railColor === undefined,
    },
    runs: line.runs,
    right: line.right === undefined ? undefined : { text: line.right, isDim: true },
    press: line.target === undefined ? undefined : { kind: 'turn', target: line.target },
  }
}

type Item = { name: string; text: string }

/** 人が動かないと進まないもの。止まっている許可や質問を先に、返事の中の確認ごとを後に。 */
export const turnsOf = (list: readonly Terminal[]): Item[] => [
  ...list.filter(one => one.state === 'waiting').map(one => ({ name: one.name, text: one.note || '返事を待っています' })),
  ...list.flatMap(one => (one.asks ?? []).map(text => ({ name: one.name, text }))),
]

/** 「印 名前  中身」の行。`max` 件を超えた分は出さない(件数は見出しにある)。 */
const itemRows = (items: readonly Item[], max: number, mark: Run): Row[] => {
  const shown = items.slice(0, max)
  const width = Math.min(14, Math.max(...shown.map(one => cells(one.name))))

  return shown.map(one => {
    const name = clip(one.name, width)

    return {
      runs: [mark, { text: `${name}${' '.repeat(width - cells(name))}  `, isDim: true }, { text: one.text }],
    }
  })
}

/** `columns` × `rows` ちょうどの画面。`maxScroll` は流れをさかのぼれる行数。 */
export const composeScreen = (
  s: Screen,
  columns: number,
  rows: number,
  now: number,
): { rows: Row[]; maxScroll: number } => {
  const isTall = rows >= 34
  const text = columns - 3
  const head: Row[] = [headerRow(s, now), BLANK]

  // ほかのターミナル。計画の席から見るのが目的なので、目的や流れより上に置く。
  if (s.terminals.length > 0 || s.problem !== undefined) {
    head.push(label('ターミナル', tally(s.terminals)))
    if (s.problem !== undefined) head.push({ runs: [{ text: s.problem, color: WARN }] })
    const shown = groupTerminals(s.terminals, s.selected)
    const pressOf = (id: string | undefined): Press | undefined => {
      const paneId = shown.find(one => one.id === id)?.paneId
      // 単体の画面では見る会話を切り替え、ペインでは飛ぶだけなので、場所の分からない行と自分は押せない。
      const canPress = s.hasKeys === true || (paneId !== undefined && id !== s.selected)

      return id !== undefined && canPress ? { kind: 'terminal', id, paneId } : undefined
    }
    const budget = Math.max(2, Math.floor(rows * 0.42))
    for (const line of terminalLines(shown, columns, budget, now, s.selected, s.hasKeys)) {
      head.push({
        runs: line.runs,
        right: line.right,
        press: pressOf(line.terminalId),
      })
    }
    const pc = s.pc === undefined || rows < 24 ? undefined : pcRow(s.pc)
    if (pc !== undefined) head.push(pc)
    head.push(BLANK)
  }

  const turns = turnsOf(s.terminals)
  if (turns.length > 0) {
    head.push(label('あなたの番', String(turns.length)), ...itemRows(turns, isTall ? 4 : 2, { text: '◆ ', color: WARN }), BLANK)
  }
  const queue = s.terminals.flatMap(one => (one.queue ?? []).map(text => ({ name: one.name, text })))
  if (queue.length > 0) {
    head.push(label('次の仕事', String(queue.length)), ...itemRows(queue, isTall ? 4 : 1, { text: '· ', isDim: true }), BLANK)
  }

  const isRunning = s.live !== null
  head.push(label('流れ', isRunning ? `${s.steps.length + 1} ターン目` : `${s.steps.length} ターン`))
  if (s.steps.length === 0 && !isRunning) {
    head.push({ runs: [{ text: '最初のターンが終わると、ここに並びます', isDim: true }] })
  }

  const foot = footLines(s.live, s.agents, text, now).map(rowOf)
  // 単体の画面では、操作の案内を画面の底に置く。
  const hint: Row[] = s.hint === undefined ? [] : [BLANK, { runs: [{ text: s.hint, isDim: true }] }]
  const room = Math.max(3, rows - head.length - foot.length - hint.length)
  const all = flowLines(s.steps, isRunning, text, now, room)
  const cut = windowOf(all.length, room, s.scroll)
  const middle = all.slice(cut.start, cut.end).map(rowOf)
  if (cut.hasAbove) middle.unshift({ runs: [{ text: `↑ 上に ${cut.start} 行`, isDim: true }] })
  if (cut.hasBelow) middle.push({ runs: [{ text: `↓ 下に ${all.length - cut.end} 行`, isDim: true }] })

  const out = [...head, ...middle, ...foot].slice(0, rows - hint.length)
  while (out.length < rows - hint.length) out.push(BLANK)
  out.push(...hint)

  return { rows: out.map(row => fit(row, columns)), maxScroll: cut.maxScroll }
}
