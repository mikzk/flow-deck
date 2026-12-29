// 単体の画面と、ペインへ渡す一覧。
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ACCENTS, setAccent } from '../hooks/domain/color'
import { nextPc } from '../hooks/domain/pc'
import { composeScreen } from '../hooks/domain/view'
import type { Row, Screen } from '../hooks/domain/view'
import { groupTerminals } from '../hooks/domain/terminals'
import { Painter, lineOf } from './ansi'
import { refreshBriefs } from './brief'
import { Collector, publicOf } from './collect'
import type { Session } from './collect'
import { AGENTS_MS, HERDR, codexPaneOf, isInHerdr, jumpTo, readAgents } from './herdr'
import type { Agent } from './herdr'
import { sweep } from './keep'
import { PC_MS, readPc } from './machine'
import { SCREENS_MS, cachedScreens, readScreens } from './screens'
import { Summarizer, askerOf, plain } from './summarize'

const HELP = `flow-deck — 会話の流れと、ほかのターミナルの様子を 1 枚で見る

  flow-deck                 この端末に画面を出す
  flow-deck side            右側を分割して画面を出す(herdr / tmux / Windows Terminal)
  flow-deck codex [引数…]   右側に画面を出してから、この端末で Codex を開く
  flow-deck snapshot        一覧を 1 回だけ出す(--json で JSON、--pc で PC の忙しさも)

  --focus <名前>   はじめに開くターミナル(既定は「計画」か plan。無ければいちばん古いもの)
  --no-ai          仕事の一覧・あなたの番・流れの見出しの要約を頼まない(頼むと利用枠を使う)
  --color <名前>   差し色: ${Object.keys(ACCENTS).join(' / ')}

  画面の中では  1-9 切り替え  Enter そのターミナルへ飛ぶ(herdr だけ)  ↑↓・ホイール 流れをさかのぼる  q 終了`

type Options = { focus: string; isAi: boolean; color: string; isJson: boolean; hasPc: boolean; exclude: string; rest: string[] }
export const parseArgs = (args: readonly string[]): Options => {
  const o: Options = { focus: '', isAi: true, color: '', isJson: false, hasPc: false, exclude: '', rest: [] }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--no-ai') o.isAi = false
    else if (arg === '--ai') o.isAi = true
    else if (arg === '--json') o.isJson = true
    else if (arg === '--pc') o.hasPc = true
    else if (arg === '--focus') o.focus = args[++i] ?? ''
    else if (arg === '--color') o.color = args[++i] ?? ''
    else if (arg === '--exclude') o.exclude = args[++i] ?? ''
    else if (arg !== undefined) o.rest.push(arg)
  }

  return o
}

/**
 * 開くターミナル。同じ名前が並んでいたら、後から開いた方。
 * `last` は直前まで開いていたもの。開き直して番号が変わっていたら、同じ名前の新しい会話に付いていく。
 */
export const pickFocus = (
  list: readonly Session[],
  asked: string,
  last?: Pick<Session, 'app' | 'name'>,
): Session | undefined =>
  (last && list.findLast(one => one.app === last.app && one.name === last.name)) ??
  (asked === ''
    ? undefined
    : (list.findLast(one => one.name === asked || one.id === asked) ?? list.findLast(one => one.name.includes(asked)))) ??
  list.findLast(one => /^(計画|plan)/i.test(one.name)) ??
  list[0]

/** 分割する herdr のペイン。`session` は、herdr の外から頼む時に要る名前。 */
const herdrPane = (): { id: string; session: string[] } | undefined => {
  if (isInHerdr() && process.env.HERDR_PANE_ID) return { id: process.env.HERDR_PANE_ID, session: [] }
  const name = new Collector().codexNames().get(process.env.CODEX_THREAD_ID ?? '') ?? ''
  if (name === '') return undefined
  const ask = (args: string[]): Record<string, unknown> => {
    try {
      return JSON.parse(spawnSync(HERDR, args, { encoding: 'utf8', windowsHide: true }).stdout)
    } catch {
      return {}
    }
  }
  const sessions = (ask(['session', 'list', '--json']).sessions ?? []) as { name?: string; running?: boolean }[]
  for (const one of sessions) {
    if (one.running !== true || one.name === undefined) continue
    const session = ['--session', one.name]
    const found = ask([...session, 'pane', 'list']).result as { panes?: Agent[] } | undefined
    const id = codexPaneOf(found?.panes ?? [], name)
    if (id !== undefined) return { id, session }
  }

  return undefined
}

const ENTRY = fileURLToPath(new URL('./flow-deck.mjs', import.meta.url))

/** 右側を分割して、そこで画面を動かす。 */
const openSide = (given: readonly string[]): number => {
  // Codex の中から `!flow-deck side` と打った時は、その会話を開く。
  const own = process.env.CODEX_THREAD_ID ?? ''
  const args = own === '' || given.includes('--focus') ? given : [...given, '--focus', own]
  const quiet = { encoding: 'utf8', windowsHide: true } as const
  const fail = (what: string): number => {
    console.error(`${what}。右側に端末を 1 つ開いて、flow-deck を実行してください。`)

    return 1
  }
  const pane = herdrPane()
  if (pane !== undefined) {
    const made = spawnSync(
      HERDR,
      [...pane.session, 'pane', 'split', '--pane', pane.id, '--direction', 'right', '--ratio', '0.66', '--no-focus', '--cwd', process.cwd()],
      quiet,
    )
    const id = /"pane_id"\s*:\s*"([^"]+)"/.exec(made.stdout ?? '')?.[1]
    if (made.status !== 0 || id === undefined) return fail('herdr の画面を分割できませんでした')
    // 新しいペインのシェルが読む 1 行なので、空白を含む場所は引用符で囲む。
    const words = [ENTRY.replace(/\\/g, '/'), ...args].map(word => (/^[\w./:-]+$/.test(word) ? word : `"${word.replace(/["`$]/g, '')}"`))
    const ran = spawnSync(HERDR, [...pane.session, 'pane', 'run', id, `node ${words.join(' ')}`], quiet)

    if (ran.status !== 0) return fail('分割した画面で flow-deck を動かせませんでした')
    console.log('右側に flow-deck を開きました。')

    return 0
  }
  if (process.env.TMUX) {
    const ran = spawnSync('tmux', ['split-window', '-h', '-d', '-l', '34%', process.execPath, ENTRY, ...args], quiet)

    return ran.status === 0 ? 0 : fail('tmux の画面を分割できませんでした')
  }
  if (process.env.WT_SESSION) {
    const ran = spawnSync(
      'wt.exe',
      ['-w', '0', 'split-pane', '-V', '-s', '0.34', '-d', process.cwd(), process.execPath, ENTRY, ...args, ';', 'move-focus', 'left'],
      quiet,
    )

    return ran.status === 0 ? 0 : fail('Windows Terminal の画面を分割できませんでした')
  }

  return fail('この端末は自動で分割できません')
}

const watch = (o: Options, args: readonly string[]): Promise<number> => {
  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    // Codex や Claude Code の入力欄から動かすと端末が無いので、隣に開く。
    return Promise.resolve(openSide(args))
  }
  const collector = new Collector()
  const painter = new Painter()
  const summarizers = new Map<string, Summarizer>()
  let list: Session[] = []
  let openId = ''
  let last: Session | undefined
  let scroll = 0
  let maxScroll = 0
  let rows: Row[] = []
  let problem: string | undefined
  let pc = nextPc(undefined, readPc())

  const collect = (): void => {
    try {
      list = collector.list()
      problem = list.length === 0 ? '動いている Claude Code・Codex が見つかりません' : undefined
    } catch (error) {
      problem = `一覧を読めませんでした: ${(error as Error).message}`
    }
    if (!list.some(one => one.id === openId)) {
      openId = pickFocus(list, o.focus, last)?.id ?? ''
      scroll = 0
    }
    last = list.find(one => one.id === openId) ?? last
  }

  const screenOf = (): Screen => {
    const one = list.find(each => each.id === openId)
    const base: Screen = {
      meter: null, steps: [], live: null, agents: [],
      terminals: list, scroll, selected: openId, hasKeys: true, problem, pc,
      hint: `1-9 切替  ${one?.paneId === undefined ? '' : 'Enter 飛ぶ  '}↑↓ 流れ  q 終了`,
    }
    if (one === undefined || one.file === '') return { ...base, title: one?.name }
    const feed = collector.feedOf(one.app, one.file, true)
    try {
      feed.update()
    } catch {
      // 消えたか、まだ書かれていない。次のコマで読み直す。
    }
    const log = feed.log
    let steps = log.steps.map(step => plain(step, one.name))
    if (o.isAi) {
      const ai = summarizers.get(one.id) ?? new Summarizer(askerOf(one.app), one.id)
      summarizers.set(one.id, ai)
      void ai.work(log.steps)
      steps = ai.apply(log.steps, one.name)
    }

    return {
      ...base,
      title: one.name,
      steps,
      live: one.state === 'idle' ? null : log.live,
      meter: {
        model: log.model,
        tokens: log.tokens,
        window: log.window,
        percent: log.tokens !== undefined && log.window > 0 ? (log.tokens / log.window) * 100 : undefined,
      },
    }
  }

  let screen: Screen
  const draw = (): void => {
    const width = process.stdout.columns ?? 80
    const margin = width >= 40 ? 2 : 0
    const columns = Math.max(20, width - margin * 2)
    const made = composeScreen({ ...screen, scroll }, columns, Math.max(10, process.stdout.rows ?? 24), Date.now())
    rows = made.rows
    maxScroll = made.maxScroll
    process.stdout.write(painter.diff(rows.map(row => lineOf(row, columns)), margin))
  }
  const refresh = (): void => {
    collect()
    screen = screenOf()
    draw()
  }
  const show = (id: string | undefined): void => {
    if (id === undefined) return
    openId = id
    scroll = 0
    screen = screenOf()
    draw()
  }
  const jump = (): void => {
    const pane = list.find(one => one.id === openId)?.paneId
    if (pane !== undefined) jumpTo(pane)
  }
  const move = (by: number): void => {
    scroll = Math.min(maxScroll, Math.max(0, Math.min(scroll, maxScroll) + by))
    draw()
  }

  return new Promise(resolve => {
    const timers: NodeJS.Timeout[] = []
    const restore = (): void => {
      process.stdout.write('\u001b[?1006l\u001b[?1000l\u001b[?25h\u001b[?1049l')
    }
    const quit = (): void => {
      timers.forEach(clearInterval)
      process.stdin.setRawMode(false)
      process.stdin.pause()
      resolve(0)
    }
    process.once('exit', restore)
    process.stdout.write('\u001b[?1049h\u001b[?25l\u001b[?1000h\u001b[?1006h\u001b[2J')
    process.stdin.setRawMode(true)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (data: string) => {
      for (const hit of data.matchAll(/\u001b\[<(\d+);\d+;(\d+)([Mm])|\u001b\[([AB])|\u001b\[([56])~|([\s\S])/g)) {
        const [, button, y, edge, arrow, page, key] = hit
        if (button === '64') move(3)
        else if (button === '65') move(-3)
        else if (button === '0' && edge === 'M') {
          const press = rows[Number(y) - 1]?.press
          // 開いている行をもう一度押したら、そのターミナルへ飛ぶ。
          if (press?.kind === 'terminal') press.id === openId ? jump() : show(press.id)
        } else if (arrow !== undefined) move(arrow === 'A' ? 1 : -1)
        else if (page !== undefined) move(page === '5' ? 10 : -10)
        else if (key === 'q' || key === '\u0003') return quit()
        else if (key === '\r') jump()
        else if (key !== undefined && /[1-9]/.test(key)) show(groupTerminals(list, openId)[Number(key) - 1]?.id)
      }
    })
    process.once('SIGTERM', quit)
    process.once('SIGHUP', quit)
    process.stdout.on('resize', () => {
      painter.reset()
      process.stdout.write('\u001b[2J')
      draw()
    })
    refresh()
    const lookScreens = (): void => {
      void readScreens().then(screens => {
        collector.screens = screens
      })
    }
    lookScreens()
    timers.push(setInterval(lookScreens, SCREENS_MS))
    const lookAgents = (): void => {
      void readAgents().then(agents => {
        collector.agents = agents
      })
    }
    lookAgents()
    if (isInHerdr()) timers.push(setInterval(lookAgents, AGENTS_MS))
    if (o.isAi) {
      sweep()
      let isAsking = false
      const askBriefs = (): void => {
        if (isAsking) return
        isAsking = true
        void refreshBriefs(collector.targets(list)).catch(() => undefined).finally(() => {
          isAsking = false
        })
      }
      askBriefs()
      timers.push(setInterval(askBriefs, 5000))
    }
    timers.push(
      setInterval(() => {
        pc = nextPc(pc, readPc())
      }, PC_MS),
    )
    timers.push(setInterval(refresh, 1000))
    // 動いているものがある間だけ、光を 1 秒に 24 回動かす(変わった行だけを書く)。
    timers.push(
      setInterval(() => {
        const isTyping = screen.steps.some(step => Date.now() - (step.doneAt ?? 0) < 3000)
        if (screen.live !== null || isTyping || list.some(one => one.state === 'working')) draw()
      }, 42),
    )
  })
}

const runCodex = (args: readonly string[]): Promise<number> => {
  openSide([])

  return new Promise(resolve => {
    const child = spawn('codex', [...args], { stdio: 'inherit' })
    child.on('error', error => {
      console.error(`codex を開けませんでした: ${error.message}`)
      resolve(1)
    })
    child.on('close', code => resolve(code ?? 1))
  })
}

export const main = async (args: readonly string[]): Promise<number> => {
  // codex へ渡す引数には手を付けない。
  if (args[0] === 'codex') return runCodex(args.slice(1))
  const o = parseArgs(args)
  if (o.color !== '') setAccent(o.color)
  const command = o.rest[0] ?? 'watch'
  if (args.includes('--help') || args.includes('-h') || command === 'help') {
    console.log(HELP)

    return 0
  }
  if (command === 'side') return openSide(args.filter((_, i) => i !== args.indexOf('side')))
  if (command === 'brief') {
    // ペインが裏で呼ぶ。古くなった仕事の一覧を頼み直して終わる。
    const collector = new Collector()
    collector.screens = await cachedScreens()
    await refreshBriefs(collector.targets(collector.list(Date.now(), o.exclude)))

    return 0
  }
  if (command === 'snapshot') {
    const now = Date.now()
    const collector = new Collector()
    ;[collector.screens, collector.agents] = await Promise.all([cachedScreens(now), readAgents()])
    const list = collector.list(now, o.exclude).map(publicOf)
    if (o.isJson) console.log(JSON.stringify(o.hasPc ? { terminals: list, pc: readPc() } : list))
    else for (const one of list) console.log(`${one.name}\t${one.app}\t${one.state}\t${one.note}`)

    return 0
  }
  // Claude Code のペインが、一覧の行を押された時に呼ぶ。
  if (command === 'jump') return jumpTo(o.rest[1] ?? '') ? 0 : 1
  if (command === 'watch') return watch(o, args.filter(arg => arg !== 'watch'))
  console.error(`分からない指示です: ${path.basename(command)}\n\n${HELP}`)

  return 1
}
