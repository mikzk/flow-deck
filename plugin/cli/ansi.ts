// 組み立てた画面を、端末のエスケープ列にする。前のコマと違う行だけを書く。
import type { Run } from '../hooks/domain/color'
import type { Row } from '../hooks/domain/view'
import { cells } from '../hooks/domain/text'

const paint = (run: Run): string => {
  const codes: (string | number)[] = []
  if (run.isBold) codes.push(1)
  if (run.isDim) codes.push(2)
  if (run.color !== undefined) {
    codes.push(38, 2, ...[1, 3, 5].map(i => Number.parseInt(run.color!.slice(i, i + 2), 16)))
  }

  if (run.background !== undefined) {
    codes.push(48, 2, ...[1, 3, 5].map(i => Number.parseInt(run.background!.slice(i, i + 2), 16)))
  }

  return codes.length === 0 ? run.text : `\u001b[${codes.join(';')}m${run.text}\u001b[0m`
}

export const lineOf = (row: Row, columns: number): string => {
  const runs = row.lead === undefined ? row.runs : [row.lead, ...row.runs]
  const used = runs.reduce((n, run) => n + cells(run.text), 0)
  const right = row.right?.text ?? ''
  const gap = right === '' ? '' : ' '.repeat(Math.max(1, columns - used - cells(right)))

  return runs.map(paint).join('') + gap + (row.right === undefined ? '' : paint(row.right))
}

export class Painter {
  private last: string[] = []

  reset(): void {
    this.last = []
  }

  /** 変わった行だけを書く列。左に `margin` 桁空ける。変わりが無ければ空。 */
  diff(lines: readonly string[], margin: number): string {
    let out = ''
    lines.forEach((line, i) => {
      if (this.last[i] === line) return
      out += `\u001b[${i + 1};1H${' '.repeat(margin)}${line}\u001b[K`
    })
    this.last = [...lines]

    // 途中のコマが見えないよう、まとめて反映させる。
    return out === '' ? '' : `\u001b[?2026h${out}\u001b[?2026l`
  }
}
