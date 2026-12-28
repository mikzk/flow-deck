// 画面 1 枚の組み立て。Claude Code のペインと単体の画面は、ここが返す行を塗るだけ。
//   上  名前・コンテキスト量・使用制限(1 行)、ほかのターミナル、あなたの番、次の仕事
//   中  流れ(ここだけスクロールする)
//   下  いま
import type { Live, Meter, Step, Sub, Terminal } from '../../types'
import { BAND, DANGER, WARN, gradientAt } from './color'
import type { Run } from './color'
import { flowLines, footLines, windowOf } from './flow'
import type { Line, Target } from './flow'
import { tally, terminalLines } from './terminals'
import { ago, cells, clip, formatTokens, modelName, wrapCells } from './text'

export type Press =
  | { kind: 'turn'; target: Target & { id: string } }
  | { kind: 'terminal'; id: string }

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

/**
 * 人が打った文ではないか。Codex の記録では、ほかのターミナルから送られた文も人の文と同じ形なので、
 * 書き出し(「計画から」「planより」「あなたは「コード」です」など)と、報告に付く SHA で見分ける。
 */
const isRelayed = (prompt: string): boolean =>
  /^\s*(?:<|Another Claude session|(?:計画|コード|監査|plan|code|audit)\s?[0-9０-９]*\s?(?:から|より|担当)|あなたは.{0,12}(?:計画|コード|監査)|優先割込|担当確定)/i.test(prompt) ||
  (prompt.match(/\b[0-9a-f]{7,40}\b/g) ?? []).some(word => /[a-f]/.test(word) && /[0-9]/.test(word))

/** 人が最後に打った文。`at` はその時刻(終わったターンは、返事が終わった時刻)。 */
export const ownWords = (steps: readonly Step[], live: Live | null): { text: string; at: number } | undefined => {
  if (live !== null && live.prompt !== '' && !isRelayed(live.prompt)) return { text: live.prompt, at: live.startedAt }
  const step = steps.findLast(one => one.prompt !== '' && !isRelayed(one.prompt))

  return step === undefined ? undefined : { text: step.prompt, at: step.at }
}

/** 自分の発言の白い帯。幅いっぱいに塗り、時刻を右端に入れる。 */
const bandRows = (words: { text: string; at: number }, columns: number, max: number, now: number): Row[] => {
  const time = ago(Math.max(0, now - words.at))
  const inside = columns - 2
  const lines = wrapCells(words.text, inside - cells(time) - 2, max)

  return lines.map((line, i) => {
    const right = i === 0 ? time : ''
    const gap = ' '.repeat(Math.max(0, inside - cells(line) - cells(right)))

    return { runs: [{ text: ` ${line}`, ...BAND, isBold: true }, { text: `${gap}${right} `, ...BAND }] }
  })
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
  const words = ownWords(s.steps, s.live)
  if (words !== undefined) head.push(...bandRows(words, columns, isTall ? 2 : 1, now), BLANK)

  // ほかのターミナル。計画の席から見るのが目的なので、目的や流れより上に置く。
  if (s.terminals.length > 0 || s.problem !== undefined) {
    head.push(label('ターミナル', tally(s.terminals)))
    if (s.problem !== undefined) head.push({ runs: [{ text: s.problem, color: WARN }] })
    const budget = Math.max(2, Math.floor(rows * 0.42))
    for (const line of terminalLines(s.terminals, columns, budget, now, s.selected, s.hasKeys)) {
      head.push({
        runs: line.runs,
        right: line.right,
        press: line.terminalId === undefined || !s.hasKeys ? undefined : { kind: 'terminal', id: line.terminalId },
      })
    }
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
