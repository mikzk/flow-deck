// `--ai` を付けた時だけ使う要約。指示文はペインと同じもの。
// 開いている会話と同じ会社の CLI に頼む(Codex の会話を Claude へ、のように渡し先を増やさない)。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Step } from '../types'
import {
  SEGMENT_SYSTEM, SYSTEM, applySegments, parseSegments, parseSummary, segmentPrompt, summaryPrompt,
} from '../hooks/domain/summary'
import { clip, gist, headline } from '../hooks/domain/text'
import type { App } from './log'

/** 開いた時に、さかのぼって要約するターンの数。それより前は依頼文のまま出す。 */
const BACKFILL = 5
const TIMEOUT_MS = 90_000

export type Ask = (system: string, prompt: string) => Promise<string>

const run = (command: string, args: string[], input: string, cwd: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: TIMEOUT_MS })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', chunk => {
      out += chunk
    })
    child.stdin.on('error', () => undefined)
    child.on('error', reject)
    child.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`${command} が ${code} で終わりました`))))
    child.stdin.end(input)
  })

export const askerOf = (app: App): Ask => async (system, prompt) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-deck-'))
  try {
    if (app === 'claude') {
      return await run(
        'claude',
        ['-p', '--model', 'haiku', '--safe-mode', '--no-session-persistence', '--tools', '', '--system-prompt', system],
        prompt, cwd,
      )
    }
    const file = path.join(cwd, 'answer.txt')
    await run(
      'codex',
      ['exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--disable', 'hooks', '-s', 'read-only', '-o', file, '-'],
      `${system}\n\n道具は使わず、文だけで答えてください。\n\n${prompt}`, cwd,
    )

    return fs.readFileSync(file, 'utf8')
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}

type Digest = Pick<Step, 'title' | 'summary' | 'chapter' | 'isSide' | 'doneAt'>

/** 1 つの会話の要約。ターンの id ごとに持ち、画面はできた分だけ使う。 */
export class Summarizer {
  goal = ''
  decided: string[] = []
  open: string[] = []
  private readonly digests = new Map<string, Digest>()
  private isBusy = false
  private retryAt = 0
  private readonly ask: Ask

  constructor(ask: Ask) {
    this.ask = ask
  }

  /** 分かっている要約を重ねる。まだのターンは、依頼文と返事の頭で出す。 */
  apply(steps: readonly Step[], name: string): Step[] {
    return steps.map(step => ({ ...plain(step, name), ...this.digests.get(step.id) }))
  }

  /** 終わったターンが増えていれば、裏で要約する。走っている間は重ねて頼まない。 */
  async work(steps: readonly Step[], now = Date.now()): Promise<void> {
    if (this.isBusy || now < this.retryAt) return
    const todo = steps.slice(-BACKFILL).find(step => !this.digests.has(step.id))
    if (todo === undefined) return
    this.isBusy = true
    try {
      const list = steps.map(step => ({ ...step, ...this.digests.get(step.id) }))
      const at = list.findIndex(step => step.id === todo.id)
      const found = parseSummary(await this.ask(SYSTEM, summaryPrompt(list, at, this)))
      this.digests.set(todo.id, {
        title: found.title ?? clip(todo.prompt || '(入力なしで続行)', 30),
        summary: found.step ?? headline(todo.answer),
        doneAt: Date.now(),
      })
      if (found.goal !== undefined) {
        this.goal = found.goal
        this.decided = found.decided
        this.open = found.open
      }
      if (at === list.length - 1) await this.segment(steps)
    } catch {
      this.retryAt = now + 60_000
    } finally {
      this.isBusy = false
    }
  }

  private async segment(steps: readonly Step[]): Promise<void> {
    const list = steps.map(step => ({
      ...step, title: clip(step.prompt, 30), summary: headline(step.answer), ...this.digests.get(step.id),
    }))
    const parsed = parseSegments(await this.ask(SEGMENT_SYSTEM, segmentPrompt(list)))
    // 最後のターンまで届いていない返事は使わない(残りが 1 つの章に固まる)。
    if (Math.max(0, ...parsed.map(one => one.to)) < list.length) return
    for (const step of applySegments(list, parsed)) {
      const { title, summary, chapter, isSide, doneAt } = step
      this.digests.set(step.id, { title, summary, chapter, isSide, doneAt })
    }
  }
}

/** 要約を頼まない時の見せ方。章は会話の名前 1 つ、説明は返事の頭の 1 文。 */
export const plain = (step: Step, name: string): Step => ({
  ...step,
  chapter: name,
  title: step.prompt || '(入力なしで続行)',
  summary: gist(step.answer) || '(返事の文なし)',
})
