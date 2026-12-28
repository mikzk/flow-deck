// セッションの立ち上げ: コマンドの登録、ペインを開く、周期とコマ送りのタイマー。
import type { EngineInterface } from 'claude-code'

import {
  ACCENTS, PALETTES, currentAccent, listOf, pickFrom, setAccent,
} from '../domain/color'
import { PANE, flags, frame, hydrate, setBeat } from '../store'
import { restoreRows } from './rows'
import { refreshBriefs, refreshTerminals } from './terminals'
import { tick } from './tick'

const TICK_MS = 2000
const TERMINALS_MS = 3000
const BRIEFS_MS = 10_000
/** 自分が動いている間の、描き直す間隔(1 秒に 20 回)。 */
const BEAT_MS = 50
/**
 * セッションの開始から、自分のペインを開くまでの待ち。
 * ほかの mod がこの間にペインを開けば、その直後に開く(`openBehind`)。
 */
const OPEN_WAIT_MS = 300
/** 要約の文字を打ち出し終えるまでの長さ。 */
const TYPING_MS = 3000

/** このセッションで、自分のペインをもう開いたか。 */
let hasOpened = false

/** エンジンが敷く灰色の地は外す(塗れない一番下の 1 行だけ色が残るため)。 */
const paneOpen = () => ({ id: PANE, title: 'flow', backgroundColor: 'transparent' })

/**
 * いま描き直すか。光が流れるのは自分が動いている間だけ、
 * ほかのターミナルだけが動いている間は印の明滅だけなのでゆっくり、
 * 何も動いていなければ 1 秒に 1 回(「何分前」のため)。
 */
export const beatEvery = (
  state: { isRunning: boolean; isTyping: boolean; isOtherWorking: boolean },
): number => (state.isRunning || state.isTyping ? BEAT_MS : state.isOtherWorking ? 250 : 1000)

export async function startSession($: EngineInterface): Promise<void> {
  await $.command.register({
    name: 'flow-deck',
    description: '会話の流れと、ほかのターミナルの様子のペインを開く(bg で背景、color で差し色を切り替え)',
    argumentHint: '[bg <名前> | color <名前>]',
  })
  const savedBack = await $.store.get('backdrop').catch(() => undefined)
  if (typeof savedBack === 'string' && Object.hasOwn(PALETTES, savedBack)) flags.paletteName = savedBack
  const savedAccent = await $.store.get('accent').catch(() => undefined)
  if (typeof savedAccent === 'string') setAccent(savedAccent)
  $.clock.after(OPEN_WAIT_MS, () => {
    if (hasOpened) return
    hasOpened = true
    void $.ui.open(paneOpen())
  })
  await hydrate($)
  await restoreRows($)
  $.clock.every(TICK_MS, () => {
    void tick($)
  })
  $.clock.every(TERMINALS_MS, () => {
    void refreshTerminals($)
  })
  $.clock.every(BRIEFS_MS, () => {
    void refreshBriefs($)
  })
  let count = 0
  let isBeating = false
  let drawnAt = 0
  $.clock.every(BEAT_MS, () => {
    count++
    // 約 0.3 秒ごとに、自分のタブが表に出ているかを見る。
    if (count % 6 === 0) void lookShown($).catch(() => undefined)
    if (flags.isShown === false || isBeating) return
    const now = Date.now()
    const f = frame()
    const wait = beatEvery({
      isRunning: f.live !== null || f.agents.length > 0,
      isTyping: f.steps.some(step => now - (step.doneAt ?? 0) < TYPING_MS),
      isOtherWorking: f.terminals.some(one => one.id !== flags.sessionId && one.state === 'working'),
    })
    if (now - drawnAt < wait - BEAT_MS / 2) return
    drawnAt = now
    isBeating = true
    void setBeat($, now)
      .catch(() => undefined)
      .then(() => {
        isBeating = false
      })
  })
  void tick($)
  void refreshTerminals($)
}

async function lookShown($: EngineInterface): Promise<void> {
  const mine = (await $.ui.panes()).find(pane => pane.id === PANE)
  flags.isShown = mine !== undefined && mine.isShown && mine.isPlaced
}

/** 最後に開いたペインが表に出るので、ほかの mod のペインが開いた直後に自分のを開く。 */
export async function openBehind($: EngineInterface, id: string): Promise<void> {
  if (id !== PANE && !hasOpened) {
    hasOpened = true
    await $.ui.open(paneOpen()).catch(() => undefined)
  }
}

/** `/flow-deck`: ペインを開く。`bg <名前>` で背景、`color <名前>` で差し色(名前なしなら次の色)。 */
export async function runCommand($: EngineInterface, args: string): Promise<{ text: string }> {
  const [, kind, asked = ''] = /^\s*(bg|color)\b\s*(\S*)/.exec(args) ?? []
  if (kind === 'bg') {
    const next = pickFrom(PALETTES, asked, flags.paletteName)
    if (next === undefined) return { text: `その背景はありません。選べるのは: ${listOf(PALETTES)}` }
    flags.paletteName = next
    await $.store.set('backdrop', next).catch(() => undefined)
  } else if (kind === 'color') {
    const next = pickFrom(ACCENTS, asked, currentAccent())
    if (next === undefined) return { text: `その色はありません。選べるのは: ${listOf(ACCENTS)}` }
    setAccent(next)
    await $.store.set('accent', next).catch(() => undefined)
  }
  await $.ui.open(paneOpen())
  if (kind === 'bg') return { text: `背景を ${flags.paletteName} にしました。選べるのは: ${listOf(PALETTES)}` }
  if (kind === 'color') return { text: `差し色を ${currentAccent()} にしました。選べるのは: ${listOf(ACCENTS)}` }

  return { text: 'flow-deck のペインを開きました。' }
}
