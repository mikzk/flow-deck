// 会話の記録(JSONL)を 1 行ずつ読み、ターンの並びと「いま」に起こす。
// Claude Code と Codex で記録の形が違うので、読み手を 2 つ持ち、出す形は同じにする。
// どちらの記録も公開された仕様ではない。読めない行は飛ばし、知らない種類は無視する。
import type { Limit, Live, Step } from '../types'
import { actionOf, anchorOf, clip, headline, oneLine, ownPart, toolName } from '../hooks/domain/text'

export type App = 'claude' | 'codex'

export type Log = {
  app: App
  model: string
  tokens?: number
  /** ウィンドウの大きさ。記録に無ければ 0。 */
  window: number
  steps: Step[]
  live: Live | null
  /** 走っているターンの、ここまでの返事。 */
  answer: string
  /** 最後の依頼(記録の途中から読んだ時の手がかり)。 */
  lastPrompt: string
  /** 使用制限(Codex だけ)。 */
  limits?: { at: number; windows: Limit[] }
  /** 最後に何かが書かれた時刻。 */
  at: number
}

type Json = Record<string, unknown>
const MAX_STEPS = 200
const MAX_TEXT = 1500

export const newLog = (app: App): Log => ({
  app, model: '', window: 0, steps: [], live: null, answer: '', lastPrompt: '', at: 0,
})

const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isJson) : [])

const begin = (log: Log, id: string, prompt: string, at: number): void => {
  log.live = {
    turnId: id,
    prompt: oneLine(prompt).slice(0, MAX_TEXT),
    anchor: anchorOf(prompt),
    actions: [],
    tools: [],
    startedAt: at,
  }
  log.answer = ''
}

/** 人が打った文なら、いまのターンに控える。 */
const noteOwn = (log: Log, text: string, at: number): void => {
  const typed = ownPart(text).slice(0, MAX_TEXT)
  if (typed !== '' && log.live !== null) log.live.own = { text: typed, at }
}

const act = (log: Log, action: string, tool: string, at: number): void => {
  if (log.live === null) begin(log, `joined-${at}`, log.lastPrompt, at)
  const live = log.live!
  live.actions = [...live.actions, action].slice(-6)
  if (!live.tools.includes(tool) && live.tools.length < 12) live.tools.push(tool)
}

/** 走っているターンを終わらせて、流れに積む。 */
export const settle = (log: Log, at: number): void => {
  const live = log.live
  if (live === null) return
  log.live = null
  // 何も返さないまま止まったターンは積まない。
  if (log.answer === '' && live.tools.length === 0) return
  log.steps = [
    ...log.steps,
    {
      id: live.turnId,
      prompt: live.prompt,
      anchor: live.anchor,
      answer: log.answer.slice(0, MAX_TEXT),
      tools: live.tools,
      at,
      ...(live.own === undefined ? {} : { own: live.own }),
    },
  ].slice(-MAX_STEPS)
}

// ── Claude Code ──

/** 人の発言か、別のセッションからの伝言なら、その文。どちらでもなければ空。 */
const claudePrompt = (d: Json): string => {
  const content = isJson(d.message) ? d.message.content : undefined
  const text =
    typeof content === 'string'
      ? content
      : list(content).some(part => part.type === 'tool_result')
        ? ''
        : list(content).map(part => str(part.text)).join('\n')
  const relayed = /<cross-session-message[^>]*from-name="([^"]*)"[^>]*>([\s\S]*?)(?:<\/cross-session-message>|$)/.exec(text)
  if (relayed !== null) {
    const from = `${relayed[1]}から`
    const body = oneLine(relayed[2] ?? '')

    // 書き手が自分で名乗っている時は、重ねない。
    return body.startsWith(from) ? body : `${from}: ${body}`
  }
  if (d.isMeta === true) return ''
  const plain = oneLine(text)

  return plain.startsWith('<') ? '' : plain
}

const feedClaude = (log: Log, d: Json, at: number): void => {
  if (d.isSidechain === true) return
  if (d.type === 'last-prompt') {
    log.lastPrompt = oneLine(str(d.lastPrompt)).slice(0, MAX_TEXT)
    if (log.live?.prompt === '') log.live.prompt = log.lastPrompt
  } else if (d.type === 'user') {
    const raw = JSON.stringify(isJson(d.message) ? d.message.content : '')
    if (raw.includes('[Request interrupted by user')) return settle(log, at)
    const prompt = claudePrompt(d)
    if (prompt === '') return
    settle(log, at)
    begin(log, str(d.uuid) || `t-${at}`, prompt, at)
    noteOwn(log, prompt, at)
  } else if (d.type === 'assistant' && isJson(d.message)) {
    const model = str(d.message.model)
    // エラーなどで本体が足した行は、モデルの返事ではない。
    if (model === '<synthetic>') return
    if (model !== '') log.model = model
    const usage = isJson(d.message.usage) ? d.message.usage : {}
    const tokens =
      (num(usage.input_tokens) ?? 0) +
      (num(usage.cache_read_input_tokens) ?? 0) +
      (num(usage.cache_creation_input_tokens) ?? 0)
    if (tokens > 0) log.tokens = tokens
    for (const part of list(d.message.content)) {
      if (part.type === 'text' && str(part.text).trim() !== '') {
        if (log.live === null) begin(log, `joined-${at}`, log.lastPrompt, at)
        log.answer = str(part.text)
      } else if (part.type === 'tool_use') {
        const tool = str(part.name)
        act(log, actionOf({ ...(isJson(part.input) ? part.input : {}), tool }), toolName(tool), at)
      }
    }
  } else if (d.type === 'system' && d.subtype === 'turn_duration') settle(log, at)
}

// ── Codex ──

/** `powershell.exe -Command "…"` のような起動の並びから、中身の命令だけを取る。 */
export const commandOf = (command: unknown): string => {
  if (typeof command === 'string') return oneLine(command)
  if (!Array.isArray(command)) return ''
  const words = command.map(str)
  const flag = words.findIndex(word => /^-(l?c|Command)$/i.test(word))

  return oneLine(flag >= 0 ? words.slice(flag + 1).join(' ') : words.join(' '))
}

/** 走り始めた道具の呼び出しから、していることを読む(コードで渡される時は、中の命令を探す)。 */
const codexCall = (p: Json): string => {
  const name = str(p.name)
  const input = str(p.input) || str(p.arguments)
  const found =
    /["']?(?:cmd|command)["']?\s*:\s*(["'`])((?:\\.|(?!\1).)+)\1/s.exec(input)?.[2] ??
    /`([^`]{4,})`/s.exec(input)?.[1]

  return found === undefined ? (name === 'exec' ? 'コマンドを実行中' : name) : `Shell ${clip(oneLine(found.replace(/\\(["'`\\])/g, '$1')), 60)}`
}

/** 使用制限の枠(短い枠と長い枠の 2 つまで)。 */
const limitsOf = (raw: unknown): Limit[] =>
  isJson(raw)
    ? [raw.primary, raw.secondary].filter(isJson).flatMap(one => {
        const [minutes, used, resets] = [num(one.window_minutes), num(one.used_percent), num(one.resets_at)]

        return minutes === undefined || used === undefined || resets === undefined
          ? []
          : [{ minutes, used, resetsAt: resets * 1000 }]
      })
    : []

const textOf = (item: Json): string => list(item.content).map(part => str(part.text)).join('\n')

const feedCodex = (log: Log, d: Json, at: number): void => {
  const p = isJson(d.payload) ? d.payload : {}
  if (d.type === 'turn_context') {
    if (str(p.model) !== '') log.model = str(p.model)
  } else if (d.type === 'response_item') {
    if (p.type === 'custom_tool_call' || p.type === 'function_call') {
      const name = toolName(str(p.name))
      // `wait` は、先に走らせた命令の続きを待っているだけ。
      if (name !== 'wait') act(log, codexCall(p), name, at)
    }
  } else if (d.type === 'event_msg') {
    const item = isJson(p.item) ? p.item : {}
    if (p.type === 'task_started') {
      settle(log, at)
      begin(log, str(p.turn_id) || `t-${at}`, '', at)
      log.window = num(p.model_context_window) ?? log.window
    } else if (p.type === 'item_completed' && item.type === 'UserMessage') {
      log.lastPrompt = oneLine(textOf(item)).slice(0, MAX_TEXT)
      if (log.live === null) begin(log, `t-${at}`, '', at)
      const live = log.live!
      // 走っている途中の追い書きは、同じ依頼の続き。
      live.prompt = [live.prompt, log.lastPrompt].filter(one => one !== '').join(' / ').slice(0, MAX_TEXT)
      live.anchor ||= anchorOf(live.prompt)
      noteOwn(log, textOf(item), at)
    } else if (p.type === 'item_completed' && item.type === 'AgentMessage') {
      if (textOf(item).trim() !== '') log.answer = textOf(item)
    } else if (p.type === 'item_completed' && item.type === 'CommandExecution' && log.live !== null) {
      // 終わった命令で、手前の「走り始め」の行を正しい中身に置き換える。
      const command = commandOf(item.command)
      if (command !== '') log.live.actions = [...log.live.actions.slice(0, -1), `Shell ${clip(command, 60)}`]
    } else if (p.type === 'token_count') {
      const windows = limitsOf(p.rate_limits)
      if (windows.length > 0) log.limits = { at, windows }
      if (!isJson(p.info)) return
      const last = isJson(p.info.last_token_usage) ? p.info.last_token_usage : {}
      log.tokens = num(last.total_tokens) ?? log.tokens
      log.window = num(p.info.model_context_window) ?? log.window
    } else if (p.type === 'task_complete' || p.type === 'turn_aborted') {
      if (str(p.last_agent_message) !== '') log.answer = str(p.last_agent_message)
      settle(log, at)
    }
  }
}

/** 記録の 1 行を読む。 */
export const feed = (log: Log, line: string): void => {
  if (line.trim() === '') return
  let d: unknown
  try {
    d = JSON.parse(line)
  } catch {
    return
  }
  if (!isJson(d)) return
  const at = Date.parse(str(d.timestamp)) || log.at
  log.at = Math.max(log.at, at)
  if (log.app === 'claude') feedClaude(log, d, at)
  else feedCodex(log, d, at)
}

/** ターミナルの 2 行目: 動いていれば今の道具、空いていれば最後の返事の頭。 */
export const noteOf = (log: Log, isIdle: boolean): string => {
  // 動き始めてまだ何も書かれていない時に、前の返事を「いま」として出さない。
  if (!isIdle) return log.live?.actions.at(-1) ?? (log.live?.prompt || '考え中')
  const last = log.steps.at(-1)
  // 終わりの印が書かれる前に空きになった時は、走っていたターンの返事を使う。
  const answer = log.live !== null && log.answer !== '' ? log.answer : (last?.answer ?? '')

  return clip(headline(answer), 160) || clip(last?.prompt ?? log.lastPrompt, 160)
}
