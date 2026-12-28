// herdr の中で動いている時だけ使う: どの会話がどのペインにあるか、許可待ちか、そこへ飛ぶ。
import { execFile, spawnSync } from 'node:child_process'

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
}

export const isInHerdr = (): boolean => process.env.HERDR_ENV === '1'

/** herdr が見ている AI の一覧。herdr の外か、聞けなければ undefined。 */
export const readAgents = (): Promise<Agent[] | undefined> =>
  new Promise(resolve => {
    if (!isInHerdr()) return resolve(undefined)
    execFile(HERDR, ['agent', 'list'], { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, out) => {
      if (error !== null) return resolve(undefined)
      try {
        const agents: unknown = JSON.parse(out).result?.agents
        resolve(Array.isArray(agents) ? agents : undefined)
      } catch {
        resolve(undefined)
      }
    })
  })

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
