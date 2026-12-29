// ペイン。組み立ては domain/view が行い、ここは返ってきた行を塗るだけ。
import type { EngineInterface, RenderInput } from 'claude-code'

import { backgroundOf, breathe, glide, tinted } from '../domain/color'
import type { Run } from '../domain/color'
import type { Target } from '../domain/flow'
import { cells, elapsed } from '../domain/text'
import { composeScreen } from '../domain/view'
import { flags } from '../store'
import type { Frame } from '../store'

type PaneInput = Extract<RenderInput, { component: 'Pane' }>

export type Actions = { jump: (target: Target) => void; open: (paneId: string) => void }

type SpinnerInput = Extract<RenderInput, { component: 'Spinner' }>
/** 動作中の行の、光の線の長さ。 */
const SPINNER_LINE = 24

/** 会話の下の「動作中」の行。右のペインの「いま」と同じ印・色・光の線にする。 */
export function renderSpinner($: EngineInterface, e: SpinnerInput, startedAt: number, now: number): JSX.Element {
  const { Box, Text } = $.ui.resolve(e)
  const words = `${e.props.message ?? e.props.word}${e.props.suffix}`
  const paint = (run: Run) => (
    <Text bold={run.isBold} color={run.color} dimColor={run.isDim}>
      {run.text}
    </Text>
  )

  return (
    <Box flexDirection="row" marginTop={1}>
      <Text color={breathe(now, 0.35)}>●</Text>
      <Text> </Text>
      {tinted(words, now).map(paint)}
      <Text>{' '.repeat(cells(words) < 28 ? 2 : 1)}</Text>
      {glide(SPINNER_LINE, now).map(paint)}
      <Text dimColor>{`  ${elapsed(Math.max(0, now - startedAt))}`}</Text>
    </Box>
  )
}

export function renderPane(
  $: EngineInterface,
  e: PaneInput,
  f: Frame,
  now: number,
  actions: Actions,
): JSX.Element {
  const { Box, Button, Text } = $.ui.resolve(e)
  // 左右に 2 桁ずつの余白を取り、高さは窓ちょうどに収める(エンジンに全体をスクロールさせない)。
  const columns = Math.max(24, e.props.bodyColumns - 4)
  const made = composeScreen(
    {
      ...f,
      problem: flags.problem,
      pc: flags.pc,
      selected: flags.sessionId,
      title: f.terminals.find(one => one.id === flags.sessionId)?.name,
    },
    columns,
    Math.max(14, e.props.scroll.bodyRows),
    now,
  )
  flags.maxScroll = made.maxScroll
  const paint = (run: Run) => (
    <Text bold={run.isBold} color={run.color} dimColor={run.isDim} wrap="truncate-end">
      {run.text.replace(/ /g, '\u00a0')}
    </Text>
  )

  return (
    <Box flexDirection="column">
      {made.rows.map((row, i) => {
        const press = row.press
        const paneId = press?.kind === 'terminal' ? press.paneId : undefined
        // 1 つのターミナルは 2 行あるので、押せるのは名前の行だけにする。
        const before = made.rows[i - 1]?.press
        const isFirst = press?.kind !== 'terminal' || before?.kind !== 'terminal' || before.id !== press.id

        return (
          <Box
            flexDirection="row"
            justifyContent="space-between"
            width={e.props.bodyColumns}
            paddingX={2}
            backgroundColor={backgroundOf(flags.paletteName)}
          >
            <Box flexDirection="row">
              {row.lead !== undefined && paint(row.lead)}
              {press?.kind === 'turn' ? (
                <Button
                  key={`turn:${press.target.id}`}
                  plain
                  onPress={() => {
                    actions.jump(press.target)
                  }}
                >
                  {row.runs.map(paint)}
                </Button>
              ) : press?.kind === 'terminal' && paneId !== undefined && isFirst ? (
                <Button
                  key={`terminal:${press.id}`}
                  plain
                  onPress={() => {
                    actions.open(paneId)
                  }}
                >
                  {row.runs.map(paint)}
                </Button>
              ) : row.runs.length > 0 ? (
                row.runs.map(paint)
              ) : (
                <Text> </Text>
              )}
            </Box>
            {row.right !== undefined && paint(row.right)}
          </Box>
        )
      })}
    </Box>
  )
}
