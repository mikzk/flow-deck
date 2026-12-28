// ほかのターミナルの行。1 つにつき 2 行(名前と状態・していること)、入りきらなければ 1 行に詰める。
import type { Terminal } from '../../types'
import { WARN, breathe } from './color'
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
  const lines: TerminalLine[] = []
  shown.forEach((one, i) => {
    const key = hasKeys ? (i < 9 ? `${i + 1} ` : '  ') : ''
    const app = `  ${APP[one.app]}${one.percent === undefined ? '' : ` ${Math.round(one.percent)}%`}`
    const time = timeOf(one, now)
    const isOpen = one.id === selected
    const room = columns - 2 - cells(key) - cells(time) - 2
    const name = clip(one.name, isRoomy ? Math.max(4, room - cells(app)) : Math.min(16, room))
    const runs: Run[] = [
      ...(key === '' ? [] : [{ text: key, isDim: !isOpen, isBold: isOpen }]),
      markOf(one, now),
      { text: ` ${name}`, isBold: isOpen || one.state !== 'idle' },
    ]
    const note = one.state === 'waiting' ? `返事待ち: ${one.note}` : one.note
    if (isRoomy) runs.push({ text: app, isDim: true })
    else runs.push({ text: `  ${clip(note, Math.max(1, room - cells(name) - 2))}`, isDim: true })
    lines.push({
      runs,
      right: { text: time, isDim: one.state !== 'waiting', color: one.state === 'waiting' ? WARN : undefined },
      terminalId: one.id,
    })
    if (isRoomy) {
      const indent = ' '.repeat(2 + cells(key))
      lines.push({
        runs: [{ text: indent + clip(note || '—', columns - indent.length), isDim: one.state === 'idle' }],
        terminalId: one.id,
      })
    }
  })
  if (!fits) lines.push({ runs: [{ text: `  ほか ${list.length - shown.length}`, isDim: true }] })

  return lines
}
