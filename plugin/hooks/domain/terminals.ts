// ほかのターミナルの行。1 つにつき 2 行(名前と状態・していること)、入りきらなければ 1 行に詰める。
import type { Terminal } from '../../types'
import { WARN, breathe, progressBar } from './color'
import type { Run } from './color'
import { ago, cells, clip, elapsed } from './text'

export type TerminalLine = { runs: Run[]; right?: Run; terminalId?: string }

const APP = { claude: 'Claude', codex: 'Codex' } as const

/** 見出しの右の「動作中 2 · 返事待ち 1」。 */
export const tally = (list: readonly Terminal[]): string => {
  const count = (state: Terminal['state']) => list.filter(one => one.state === state).length
  const parts: string[] = []
  if (count('working') > 0) parts.push(`動作中 ${count('working')}`)
  if (count('waiting') > 0) parts.push(`返事待ち ${count('waiting')}`)
  if (count('idle') > 0) parts.push(`空き ${count('idle')}`)

  return parts.join(' · ')
}

const markOf = (one: Terminal, now: number): Run =>
  one.state === 'working'
    ? { text: '●', color: breathe(now) }
    : one.state === 'waiting'
      ? { text: '◆', color: WARN }
      : { text: '○', isDim: true }

const timeOf = (one: Terminal, now: number): string => {
  if (one.since <= 0) return ''
  const ms = Math.max(0, now - one.since)

  return one.state === 'idle' ? ago(ms) : elapsed(ms)
}

/** 進み具合の線と「3/5」。仕事の数が分からなければ空。 */
const progressOf = (one: Terminal, width: number, now: number, index: number): Run[] => {
  if (one.total === undefined || one.total <= 0) return []
  const done = Math.min(one.total, Math.max(0, one.done ?? 0))
  const filled = Math.round((done / one.total) * width)

  return [
    // 動いている行だけ光らせ、上から順に少しずつずらす。
    ...progressBar(filled, width, one.state === 'working' ? now : undefined, index * 140),
    { text: `  ${done}/${one.total}`, isDim: true },
  ]
}

/**
 * `rows` 行までに収める。`selected` は単体の画面で開いているターミナル、
 * `hasKeys` は数字キーで切り替えられる画面か。
 */
export const terminalLines = (
  list: readonly Terminal[],
  columns: number,
  rows: number,
  now: number,
  selected?: string,
  hasKeys = false,
): TerminalLine[] => {
  if (list.length === 0 || rows <= 0) return []
  const isRoomy = list.length * 2 <= rows
  const fits = isRoomy || list.length <= rows
  const shown = fits ? list : list.slice(0, rows - 1)
  // 名前の幅をそろえて、線の頭を縦に並べる。
  const nameWidth = Math.min(14, Math.max(...shown.map(one => cells(one.name))))
  const barWidth = columns >= 44 ? 12 : 6
  const lines: TerminalLine[] = []
  shown.forEach((one, i) => {
    const key = hasKeys ? (i < 9 ? `${i + 1} ` : '  ') : ''
    const isOpen = one.id === selected
    const name = clip(one.name, nameWidth)
    const head: Run[] = [
      ...(key === '' ? [] : [{ text: key, isDim: !isOpen, isBold: isOpen }]),
      markOf(one, now),
      { text: ` ${name}${' '.repeat(nameWidth - cells(name))}  `, isBold: isOpen || one.state !== 'idle' },
    ]
    const time: Run = {
      text: timeOf(one, now),
      isDim: one.state !== 'waiting',
      color: one.state === 'waiting' ? WARN : undefined,
    }
    const work = one.job ?? one.note
    const note = one.state === 'waiting' ? `返事待ち: ${one.note || work}` : work
    const noteRun: Run = { text: note || '—', isDim: one.state === 'idle' }
    const progress = progressOf(one, barWidth, now, i)
    if (!isRoomy) {
      const count = progress.length === 0 ? [] : [{ text: `${one.done ?? 0}/${one.total}  `, isDim: true }]
      lines.push({ runs: [...head, ...count, noteRun], right: time, terminalId: one.id })

      return
    }
    lines.push({
      runs: [...head, ...(progress.length > 0 ? progress : [{ text: APP[one.app], isDim: true }])],
      right: time,
      terminalId: one.id,
    })
    lines.push({
      runs: [{ text: ' '.repeat(2 + cells(key)) }, noteRun],
      right: (one.waiting ?? 0) > 0 ? { text: `待ち ${one.waiting}`, color: WARN } : undefined,
      terminalId: one.id,
    })
  })
  if (!fits) lines.push({ runs: [{ text: `  ほか ${list.length - shown.length}`, isDim: true }] })

  return lines
}
