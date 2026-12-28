/** 上部の計器: モデルとコンテキストウィンドウの埋まり具合。 */
export type Meter = {
  model: string
  tokens?: number
  /** ウィンドウの大きさ。記録から分からない時は 0。 */
  window: number
  percent?: number
}

/** 人が端末で打った文と、その時刻。 */
export type Own = { text: string; at: number }

/** 終わった 1 ターン。`summary` が付くまでは `prompt` をそのまま見せる。 */
export type Step = {
  id: string
  prompt: string
  /** 要約の材料。要約が付いたら空にする。 */
  answer: string
  tools: string[]
  /** 一目で読む見出し(15 字ほど)。 */
  title?: string
  summary?: string
  /** このターンが属する話題のまとまり(章)の名前。 */
  chapter?: string
  /** 本筋を先へ進めるターンではなく、手直し・やり直し・脱線(寄り道)か。 */
  isSide?: boolean
  /** ターンを始めた発言の頭(トランスクリプトの行を探す手がかり)。 */
  anchor?: string
  /** その発言のトランスクリプト上の行。押すとここへ飛ぶ。 */
  rowId?: string
  /** 要約が付いた時刻。ここから文字が打ち出される。 */
  doneAt?: number
  at: number
  /** このターンで人が最後に打った文(届いた文だけなら無い)。 */
  own?: Own
}

/** 走っている最中のターン。 */
export type Live = {
  turnId: string
  prompt: string
  anchor?: string
  /** 直近のツール呼び出し(新しいものが後ろ)。 */
  actions: string[]
  tools: string[]
  startedAt: number
  own?: Own
}

/** 走っているサブエージェント。 */
export type Sub = {
  id: string
  type: string
  description: string
  /** いちばん新しいツール呼び出し。 */
  action?: string
}

/** 使用制限の枠 1 つ(Codex の記録から)。 */
export type Limit = {
  /** 枠の長さ(分)。1 週間なら 10080。 */
  minutes: number
  /** 使った割合(%)。 */
  used: number
  /** 枠が戻る時刻。 */
  resetsAt: number
}

/** ほかのターミナル 1 つ。Claude Code と Codex で同じ形にそろえる。 */
export type Terminal = {
  id: string
  app: 'claude' | 'codex'
  name: string
  /** working = 動いている、waiting = 人の返事を待っている、idle = 手が空いている。 */
  state: 'working' | 'waiting' | 'idle'
  /** いまの状態になった時刻(分からない時は 0)。 */
  since: number
  /** いましていること。手が空いている時は、最後の返事の頭。 */
  note: string
  percent?: number
  /** いましている仕事(手が空いていれば最後に終えた仕事)の名前。要約がまだなら無い。 */
  job?: string
  /** 頼まれた仕事のうち、終わった数・全部の数・まだ始めていない数。 */
  done?: number
  total?: number
  waiting?: number
  /** まだ始めていない仕事の名前。 */
  queue?: string[]
  /** 人の判断・確認を待っていること。 */
  asks?: string[]
  /** Codex の使用制限。同じアカウントで共通なので、いちばん新しい記録(at)を使う。 */
  limits?: { at: number; windows: Limit[] }
}

declare module 'claude-code' {
  interface PluginState {
    'flow-deck': {
      meter: Shaped<Meter | null>
      goal: string
      steps: Shaped<Step[]>
      live: Shaped<Live | null>
      /** コマの時刻。描き直しのきっかけになる。 */
      beat: number
      /** 流れの窓が、最新から何行さかのぼっているか(0 = 最新を追う)。 */
      scroll: number
      /** ここまでに決まったこと・出来上がったもの(短い箇条書き)。 */
      decided: string[]
      /** まだ終わっていないこと(短い箇条書き)。 */
      open: string[]
      agents: Shaped<Sub[]>
      /** 発言の頭 → トランスクリプトの行。再読み込みをまたいで覚えておく。 */
      rows: Record<string, string>
      terminals: Shaped<Terminal[]>
    }
  }
}
