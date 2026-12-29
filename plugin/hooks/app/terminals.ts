// ターミナルの一覧(自分を含む)。mod の中からはプロセスの生死が分からないので、
// 単体の画面と同じ集め方(cli/)を短く 1 回動かして、結果だけをもらう。
import type { EngineInterface } from 'claude-code'

import type { Terminal } from '../../types'
import { nextPc } from '../domain/pc'
import type { PcSample } from '../domain/pc'
import { flags, frame, setTerminals } from '../store'

let isReading = false
let isAsking = false

export async function refreshTerminals($: EngineInterface): Promise<void> {
  // 表に出ていない間は見に行かない。前の回が終わっていなければ重ねない。
  if (isReading || flags.isShown === false) return
  isReading = true
  try {
    // 自分も一覧に入れ、単体の画面と同じ見え方にする(どれが自分かは、会話の番号で分かる)。
    flags.sessionId = await $.session.id()
    const ran = await $.process.run(
      ['node', `${$.plugin.root}/cli/flow-deck.mjs`, 'snapshot', '--json', '--pc'],
      { timeoutMs: 10_000 },
    )
    if (ran.exitCode !== 0) throw new Error(ran.stderr)
    const { terminals: next, pc } = JSON.parse(ran.stdout) as { terminals: Terminal[]; pc: PcSample }
    flags.pc = nextPc(flags.pc, pc)
    flags.problem = undefined
    if (JSON.stringify(next) !== JSON.stringify(frame().terminals)) await setTerminals($, next)
  } catch {
    flags.problem = '一覧を読めません(Node.js 23.6 以上が要ります)'
  } finally {
    isReading = false
  }
}

/** 各ターミナルの仕事の一覧を頼み直す。古くなった分だけで、ほかの画面が頼んだ分は使い回す。 */
export async function refreshBriefs($: EngineInterface): Promise<void> {
  if (isAsking || flags.isShown === false) return
  isAsking = true
  try {
    await $.process.run(
      ['node', `${$.plugin.root}/cli/flow-deck.mjs`, 'brief'],
      { timeoutMs: 300_000 },
    )
  } catch {
    // 次の周期でやり直す。一覧は要約なしで出る。
  } finally {
    isAsking = false
  }
}

/** そのターミナルを表に出す(herdr だけ)。 */
export async function openTerminal($: EngineInterface, paneId: string): Promise<void> {
  await $.process.run(['node', `${$.plugin.root}/cli/flow-deck.mjs`, 'jump', paneId], { timeoutMs: 10_000 })
}
