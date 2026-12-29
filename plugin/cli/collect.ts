// 動いている Claude Code と Codex のターミナルを、手元のファイルから集める。読むだけで、何も書かない。
//   Claude Code  ~/.claude/sessions/<pid>.json(名前と状態)と projects/*/<id>.jsonl(会話)
//   Codex        ~/.codex/thread-writer-locks/<id>.lock(開いている会話)と sessions/年/月/日/*.jsonl
// 鍵や認証のファイル(*.key、auth.json、.credentials.json)は開かない。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Terminal } from '../types'
import { clip, shortName } from '../hooks/domain/text'
import { briefOf, isCurrent } from './brief'
import type { Target } from './brief'
import { agentOf } from './herdr'
import type { Agent } from './herdr'
import { feed, newLog, noteOf } from './log'
import type { App, Log } from './log'
import { closedOf } from './screens'
import { ASK_DIR, askerOf } from './summarize'

/** 一覧だけに使う会話は、後ろのこの分だけ読む(いまの依頼の始まりが無ければ広げる)。 */
const TAIL = 512 * 1024
/** Codex の鍵のファイルが残ったまま落ちた会話を、いつまでも出さない。 */
const STALE_MS = 12 * 3_600_000

export type Homes = { claude: string; codex: string }
export const homes = (): Homes => ({
  claude: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  codex: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
})

/** 書き足されていく記録を、前に読んだ続きから読む。 */
export class Feed {
  log: Log
  private offset = 0
  private rest: Buffer = Buffer.alloc(0)
  private skipsFirst = false
  private tail = TAIL
  /** 途中から読んでいるか。 */
  private isCut = false
  readonly file: string
  readonly isWhole: boolean

  constructor(app: App, file: string, isWhole: boolean) {
    this.file = file
    this.isWhole = isWhole
    this.log = newLog(app)
  }

  update(): void {
    const isFirst = this.offset === 0
    this.read()
    // 長い依頼では、その始まりが後ろの分に入らない。見つかるまで、読む分を広げる。
    while (isFirst && this.isCut && (this.log.live?.turnId.startsWith('joined-') ?? this.log.steps.length === 0)) {
      this.tail *= 4
      this.log = newLog(this.log.app)
      this.offset = 0
      this.rest = Buffer.alloc(0)
      this.read()
    }
  }

  private read(): void {
    const fd = fs.openSync(this.file, 'r')
    try {
      const { size } = fs.fstatSync(fd)
      if (size < this.offset) {
        // 書き直された。最初から読み直す。
        this.log = newLog(this.log.app)
        this.offset = 0
        this.rest = Buffer.alloc(0)
      }
      if (this.offset === 0) {
        this.isCut = !this.isWhole && size > this.tail
        this.skipsFirst = this.isCut
        if (this.isCut) this.offset = size - this.tail
      }
      const chunk = Buffer.alloc(1024 * 1024)
      while (this.offset < size) {
        const got = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - this.offset), this.offset)
        if (got === 0) break
        this.offset += got
        this.take(Buffer.concat([this.rest, chunk.subarray(0, got)]))
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  /** 行の切れ目までを読み、書きかけの行は次に回す(文字の途中で切れないよう、バイトのまま持つ)。 */
  private take(data: Buffer): void {
    let from = 0
    for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, from)) {
      if (this.skipsFirst) this.skipsFirst = false
      else feed(this.log, data.toString('utf8', from, end))
      from = end + 1
    }
    this.rest = Buffer.from(data.subarray(from))
  }
}

export type Session = Terminal & { file: string; startedAt: number }

const readJson = (file: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))

    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}
const namesIn = (dir: string): string[] => {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** UUID v7 の頭 48 ビットは、作られた時刻(ミリ秒)。 */
export const bornAt = (id: string): number => Number.parseInt(id.replace(/-/g, '').slice(0, 12), 16)

export class Collector {
  /** 開いている Codex の画面の起動時刻。分からない間は undefined で、何も外さない。 */
  screens: readonly number[] | undefined
  /** herdr が見ている AI。herdr の外では undefined。 */
  agents: readonly Agent[] | undefined
  private readonly at: Homes
  private readonly feeds = new Map<string, Feed>()
  private readonly files = new Map<string, string>()
  /** 人が開いた会話か(Codex の見張り役やサブエージェントは出さない)。 */
  private readonly isMain = new Map<string, boolean>()

  constructor(at: Homes = homes()) {
    this.at = at
  }

  /** その会話の記録。`isWhole` なら最初から読む(流れを出すため)。 */
  feedOf(app: App, file: string, isWhole: boolean): Feed {
    const known = this.feeds.get(file)
    if (known !== undefined && (known.isWhole || !isWhole)) return known
    const made = new Feed(app, file, isWhole)
    this.feeds.set(file, made)

    return made
  }

  /** いま開いているターミナル。開いた順。 */
  list(now = Date.now(), exclude?: string): Session[] {
    const found = [...this.claude(), ...this.codex(now)]
      .filter(one => one.id !== exclude)
      .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    const live = new Set(found.map(one => one.file))
    for (const file of this.feeds.keys()) if (!live.has(file)) this.feeds.delete(file)

    return found.map(bare => {
      if (bare.file === '') return bare
      const { log } = this.feedOf(bare.app, bare.file, false)
      const request = clip(log.live?.prompt || log.steps.at(-1)?.prompt || log.lastPrompt, 160)
      const one = request === '' ? bare : { ...bare, request }
      const brief = briefOf(one.id)
      if (brief === undefined || brief.now === '') return one
      const queue = brief.jobs.filter(job => job.state === 'waiting').map(job => job.name)
      // 新しい依頼が来たら、前の依頼の名前と確認ごとは出さない。
      const isFresh = isCurrent(brief, log)

      return {
        ...one, ...(isFresh ? { job: brief.now } : {}), waiting: queue.length, queue, asks: isFresh ? (brief.asks ?? []) : [],
      }
    })
  }

  /** 仕事の一覧を頼む相手。全文は、頼み直す時にだけ読む。 */
  targets(list: readonly Session[]): Target[] {
    return list.filter(one => one.file !== '').map(one => ({
      id: one.id,
      isIdle: one.state === 'idle',
      tail: this.feedOf(one.app, one.file, false).log,
      whole: () => {
        const feed = new Feed(one.app, one.file, true)
        feed.update()

        return feed.log
      },
      ask: askerOf(one.app),
    }))
  }

  private read(app: App, file: string): Log | undefined {
    try {
      const one = this.feedOf(app, file, false)
      one.update()

      return one.log
    } catch {
      return undefined
    }
  }

  private claudeFile(id: string, cwd: string): string | undefined {
    const known = this.files.get(id)
    if (known !== undefined) return known
    const root = path.join(this.at.claude, 'projects')
    const file = [cwd.replace(/[^A-Za-z0-9]/g, '-'), ...namesIn(root)]
      .map(dir => path.join(root, dir, `${id}.jsonl`))
      .find(one => fs.existsSync(one))
    if (file !== undefined) this.files.set(id, file)

    return file
  }

  private claude(): Session[] {
    const dir = path.join(this.at.claude, 'sessions')
    const out: Session[] = []
    for (const name of namesIn(dir)) {
      if (!/^\d+\.json$/.test(name)) continue
      const one = readJson(path.join(dir, name))
      if (one === undefined || one.kind !== 'interactive' || !isAlive(Number(one.pid))) continue
      const id = String(one.sessionId)
      if (!UUID.test(id)) continue
      const cwd = String(one.cwd ?? '')
      // 要約のために自分が裏で動かしている Claude は、ターミナルではない。
      if (path.basename(cwd.replace(/\\/g, '/')).startsWith(ASK_DIR)) continue
      const file = this.claudeFile(id, cwd)
      const log = file === undefined ? undefined : this.read('claude', file)
      // shell は「番は終わったが、裏の命令がまだ動いている」。知らない値は、待たせていると決めつけず空きにする。
      const waitingFor = typeof one.waitingFor === 'string' ? one.waitingFor : ''
      const state = one.status === 'busy' ? 'working' : one.status === 'waiting' || waitingFor !== '' ? 'waiting' : 'idle'
      const note = log === undefined ? '' : noteOf(log, state === 'idle')
      out.push({
        id,
        app: 'claude',
        name: shortName(String(one.name || path.basename(cwd.replace(/\\/g, '/')) || 'Claude')),
        state,
        since: Number(one.statusUpdatedAt ?? one.updatedAt ?? 0),
        note: waitingFor !== '' ? waitingFor : one.status === 'shell' ? `裏で命令が動作中 · ${note}` : note,
        file: file ?? '',
        startedAt: Number(one.startedAt ?? 0),
        paneId: agentOf(this.agents, 'claude', id, '')?.pane_id,
        group: agentOf(this.agents, 'claude', id, '')?.space,
      })
    }

    return out
  }

  private codexFile(id: string): string | undefined {
    const known = this.files.get(id)
    if (known !== undefined) return known
    // 記録は作った日のフォルダにある。時差で前後の日に入ることがある。
    for (const shift of [0, -1, 1]) {
      const day = new Date(bornAt(id) + shift * 86_400_000)
      const dir = path.join(
        this.at.codex, 'sessions', String(day.getFullYear()),
        String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'),
      )
      const name = namesIn(dir).find(one => one.endsWith(`-${id}.jsonl`))
      if (name !== undefined) {
        this.files.set(id, path.join(dir, name))

        return path.join(dir, name)
      }
    }

    return undefined
  }

  private isCodexMain(id: string, file: string): boolean {
    const known = this.isMain.get(id)
    if (known !== undefined) return known
    // 1 行目に会話の素性がある。長い指示文が付くので、行の終わりまで読む。
    const fd = fs.openSync(file, 'r')
    let head = Buffer.alloc(0)
    try {
      const chunk = Buffer.alloc(64 * 1024)
      while (!head.includes(10) && head.length < 4 * 1024 * 1024) {
        const got = fs.readSync(fd, chunk, 0, chunk.length, head.length)
        if (got === 0) break
        head = Buffer.concat([head, chunk.subarray(0, got)])
      }
    } finally {
      fs.closeSync(fd)
    }
    const end = head.indexOf(10)
    if (end < 0) return false // まだ書きかけ。次に見る。
    let isMain = false
    try {
      const meta = JSON.parse(head.toString('utf8', 0, end)).payload ?? {}
      isMain = !meta.parent_thread_id && typeof meta.source === 'string' && meta.source !== 'exec'
    } catch {
      // 素性が読めない会話は出さない。
    }
    this.isMain.set(id, isMain)

    return isMain
  }

  codexNames(): Map<string, string> {
    const names = new Map<string, string>()
    let text = ''
    try {
      text = fs.readFileSync(path.join(this.at.codex, 'session_index.jsonl'), 'utf8')
    } catch {
      return names
    }
    for (const line of text.split('\n')) {
      try {
        const one = JSON.parse(line)
        // 名前を付け直すと行が足される。後の行が新しい。
        if (typeof one.id === 'string' && one.thread_name) names.set(one.id, String(one.thread_name))
      } catch {
        // 空行と書きかけの行。
      }
    }

    return names
  }

  private codex(now: number): Session[] {
    const ids = namesIn(path.join(this.at.codex, 'thread-writer-locks'))
      .map(name => name.replace(/\.lock$/, ''))
      .filter(id => UUID.test(id))
    if (ids.length === 0) return []
    const names = this.codexNames()
    const out: Session[] = []
    const threads: Parameters<typeof closedOf>[0][number][] = []
    for (const id of ids) {
      const file = this.codexFile(id)
      if (file === undefined) continue
      try {
        if (now - fs.statSync(file).mtimeMs > STALE_MS || !this.isCodexMain(id, file)) continue
      } catch {
        continue
      }
      const log = this.read('codex', file)
      if (log === undefined) continue
      const isIdle = log.live === null
      const agent = agentOf(this.agents, 'codex', id, names.get(id) ?? '')
      // 許可待ちは記録に残らないので、herdr の見立てを使う。
      const isBlocked = !isIdle && agent?.agent_status === 'blocked'
      try {
        const openedAt = fs.statSync(path.join(this.at.codex, 'thread-writer-locks', `${id}.lock`)).mtimeMs
        threads.push({ id, isIdle, openedAt, activeAt: log.at, isSeen: agent !== undefined })
      } catch {
        continue // 見ている間に閉じた。
      }
      out.push({
        id,
        app: 'codex',
        name: clip(shortName(names.get(id) ?? 'Codex'), 60),
        state: isIdle ? 'idle' : isBlocked ? 'waiting' : 'working',
        since: isBlocked ? log.at : log.live?.startedAt ?? log.steps.at(-1)?.at ?? log.at,
        note: isBlocked ? '許可か答えを待っています' : noteOf(log, isIdle),
        paneId: agent?.pane_id,
        group: agent?.space,
        percent: log.tokens !== undefined && log.window > 0 ? (log.tokens / log.window) * 100 : undefined,
        limits: log.limits,
        file,
        startedAt: bornAt(id),
      })
    }
    const closed = this.screens === undefined ? new Set<string>() : closedOf(threads, this.screens, now)

    return out.filter(one => !closed.has(one.id))
  }
}

/** 外へ渡す形(ファイルの場所などは落とす)。 */
export const publicOf = (one: Session): Terminal => ({
  id: one.id, app: one.app, name: one.name, state: one.state, since: one.since, note: one.note,
  ...(one.paneId === undefined ? {} : { paneId: one.paneId }),
  ...(one.group === undefined ? {} : { group: one.group }),
  ...(one.percent === undefined ? {} : { percent: Math.round(one.percent) }),
  ...(one.limits === undefined ? {} : { limits: one.limits }),
  ...(one.request === undefined ? {} : { request: one.request }),
  ...(one.job === undefined ? {} : { job: one.job }),
  ...(one.queue === undefined ? {} : { waiting: one.waiting, queue: one.queue, asks: one.asks }),
})
