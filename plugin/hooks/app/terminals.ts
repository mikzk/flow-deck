// ほかのターミナルの一覧。mod の中からはプロセスの生死が分からないので、
// 単体の画面と同じ集め方(cli/)を短く 1 回動かして、結果だけをもらう。
import type { EngineInterface } from 'claude-code'

import type { Terminal } from '../../types'
import { flags, frame, setTerminals } from '../store'

let isReading = false

export async function refreshTerminals($: EngineInterface): Promise<void> {
  // 表に出ていない間は見に行かない。前の回が終わっていなければ重ねない。
  if (isReading || flags.isShown === false) return
  isReading = true
  try {
    const ran = await $.process.run(
      ['node', `${$.plugin.root}/cli/flow-deck.mjs`, 'snapshot', '--json', '--exclude', await $.session.id()],
      { timeoutMs: 10_000 },
    )
    if (ran.exitCode !== 0) throw new Error(ran.stderr)
    const next = JSON.parse(ran.stdout) as Terminal[]
    flags.problem = undefined
    if (JSON.stringify(next) !== JSON.stringify(frame().terminals)) await setTerminals($, next)
  } catch {
    flags.problem = '一覧を読めません(Node.js 23.6 以上が要ります)'
  } finally {
    isReading = false
  }
}
