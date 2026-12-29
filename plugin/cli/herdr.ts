// herdr の中で動いている時だけ使う: どの会話がどのペインにあるか、許可待ちか、そこへ飛ぶ。
import { execFile, spawnSync } from 'node:child_process'

import { load, save } from './keep'
import type { App } from './log'

export const HERDR = process.env.HERDR_BIN_PATH || 'herdr'
/** 一覧を聞き直す間。 */
export const AGENTS_MS = 2000

export type Agent = {
  pane_id?: string
  agent?: string
  agent_status?: string
  terminal_title_stripped?: string
  agent_session?: { value?: string }
  workspace_id?: string
  /** 自分のいないスペースにいる時の、その名前。 */
  space?: string
}

export const isInHerdr = (): boolean => process.env.HERDR_ENV === '1'

/** herdr に聞いた一覧。聞けなければ undefined。 */
const ask = <T,>(what: 'agent' | 'workspace', key: string): Promise<T[] | undefined> =>
  new Promise(resolve => {
    execFile(HERDR, [what, 'list'], { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, out) => {
      if (error !== null) return resolve(undefined)
      try {
        const list: unknown = JSON.parse(out).result?.[key]
        resolve(Array.isArray(list) ? list : undefined)
      } catch {
        resolve(undefined)
      }
    })
  })

type Names = Record<string, string>
/** スペースの名前はめったに変わらないので、控えて 1 分に 1 回だけ聞く。 */
const SPACES_MS = 60_000
const readSpaces = async (now = Date.now()): Promise<Names> => {
  const kept = load<{ at: number; names: Names }>('spaces')
  if (kept !== undefined && now - kept.at < SPACES_MS) return kept.names
  const list = await ask<{ workspace_id?: string; label?: string }>('workspace', 'workspaces')
  if (list === undefined) return kept?.names ?? {}
  const names = Object.fromEntries(list.map(one => [one.workspace_id ?? '', one.label ?? '']))
  try {
    save('spaces', { at: now, names })
  } catch {
    // 控えられなければ、次も聞く。
  }

  return names
}

/** 自分(`own` のペイン)のいないスペースのものに、その名前を付ける。 */
export const withSpaces = (agents: readonly Agent[], names: Names, own: string | undefined): Agent[] => {
  const mine = own?.split(':')[0]

  return agents.map(one => {
    const at = one.workspace_id
    const space = mine === undefined || at === undefined || at === mine ? undefined : names[at] || undefined

    return { ...one, space }
  })
}

/** herdr が見ている AI の一覧。herdr の外か、聞けなければ undefined。 */
export const readAgents = async (): Promise<Agent[] | undefined> => {
  if (!isInHerdr()) return undefined
  const [agents, names] = await Promise.all([ask<Agent>('agent', 'agents'), readSpaces()])

  return agents === undefined ? undefined : withSpaces(agents, names, process.env.HERDR_PANE_ID)
}

/**
 * Codex の会話が出ているペイン。端末の題(「会話の名前 | フォルダ」。長い名前は … や ... で切れ、
 * 許可待ちの間は頭に印が付く)から探す。1 つに決まらなければ undefined。
 */
export const codexPaneOf = (panes: readonly Agent[], name: string): string | undefined => {
  if (name === '') return undefined
  const hits = panes.filter(pane => {
    if (pane.agent !== 'codex') return false
    const title = (pane.terminal_title_stripped ?? '')
      .replace(/^(?:\[ [!.] \] )?Action Required \| /, '')
      .replace(/ \| [^|]*$/, '')
    const cut = /^(.{4,}?)(?:\.{3}|…)$/.exec(title)?.[1]

    return title === name || (cut !== undefined && name.startsWith(cut))
  })

  return hits.length === 1 ? hits[0]?.pane_id : undefined
}

/** その会話を動かしている AI。会話の番号で探し、番号の無い Codex は題で探す。 */
export const agentOf = (
  agents: readonly Agent[] | undefined,
  app: App,
  id: string,
  name: string,
): Agent | undefined => {
  if (agents === undefined) return undefined
  const known = agents.find(one => one.agent === app && one.agent_session?.value === id)
  if (known !== undefined || app !== 'codex') return known
  const pane = codexPaneOf(agents.filter(one => one.agent_session?.value === undefined), name)

  return pane === undefined ? undefined : agents.find(one => one.pane_id === pane)
}

/** そのペインを表に出す。 */
export const jumpTo = (paneId: string): boolean =>
  isInHerdr() && /^[\w:]+$/.test(paneId)
  && spawnSync(HERDR, ['agent', 'focus', paneId], { windowsHide: true, stdio: 'ignore', timeout: 5000 }).status === 0
