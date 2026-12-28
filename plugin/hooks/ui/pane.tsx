// ペイン。組み立ては domain/view が行い、ここは返ってきた行を塗るだけ。
import type { EngineInterface, RenderInput } from 'claude-code'

import { BAND, backgroundOf } from '../domain/color'
import type { Run } from '../domain/color'
import type { Target } from '../domain/flow'
import { composeScreen } from '../domain/view'
import { flags } from '../store'
import type { Frame } from '../store'

type PaneInput = Extract<RenderInput, { component: 'Pane' }>

export type Actions = { jump: (target: Target) => void }

type MessageInput = Extract<RenderInput, { component: 'UserMessage' }>

/** 会話の中の自分の発言を、白い帯で描く。 */
export function renderOwnMessage($: EngineInterface, e: MessageInput): JSX.Element {
  const { Box, Text } = $.ui.resolve(e)

  return (
    <Box backgroundColor={BAND.background} paddingX={1} marginTop={1} width="100%">
      <Text bold color={BAND.color}>
        {e.props.text}
      </Text>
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
      selected: flags.sessionId,
      title: f.terminals.find(one => one.id === flags.sessionId)?.name,
    },
    columns,
    Math.max(14, e.props.scroll.bodyRows),
    now,
  )
  flags.maxScroll = made.maxScroll
  const paint = (run: Run) => (
    <Text bold={run.isBold} color={run.color} backgroundColor={run.background} dimColor={run.isDim} wrap="truncate-end">
      {run.text.replace(/ /g, '\u00a0')}
    </Text>
  )

  return (
    <Box flexDirection="column">
      {made.rows.map(row => {
        const press = row.press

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
