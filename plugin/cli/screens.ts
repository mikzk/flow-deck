// Codex の画面(TUI)がいくつ開いているか。
// 画面を閉じても、共有の裏方(app-server)が会話を開いたままにすることがあり、鍵のファイルだけでは
// 閉じた会話を見分けられない。そこで、動いている画面のプロセスと突き合わせる。
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** プロセスを見に行くのは重いので、この間は前の結果を使う。 */
export const SCREENS_MS = 20_000

/** 裏方や 1 回きりの実行ではなく、画面を出している起動か。迷う時は画面とみなす(出し過ぎる方が、消すより安全)。 */
export const isScreen = (commandLine: string): boolean => {
  const args = commandLine.replace(/^\s*(?:"[^"]*"|\S+)/, '')

  return !/\s(?:app-server|exec-server|mcp-server)(?:\s|$)/.test(args) && !/^\s+(?:exec|e|review|sandbox)(?:\s|$)/.test(args)
}

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (error, out) =>
      error === null ? resolve(out) : reject(error))
  })

/** `ps` の経過時間([[日-]時:]分:秒)を秒にする。 */
export const secondsOf = (etime: string): number => {
  const [, days = '0', rest = ''] = /^(?:(\d+)-)?([\d:]+)$/.exec(etime.trim()) ?? []

  return Number(days) * 86_400 + rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

/** 開いている画面の、起動した時刻の並び。調べられなければ undefined。 */
export const readScreens = async (now = Date.now()): Promise<number[] | undefined> => {
  try {
    if (process.platform === 'win32') {
      const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter \"Name='codex.exe'\" | % { \"$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())`t$($_.CommandLine)\" }; 'ok'"])
      const lines = out.split(/\r?\n/)
      if (!lines.includes('ok')) return undefined

      return lines.flatMap(line => {
        const [at = '', command = ''] = line.split('\t')

        return command !== '' && isScreen(command) ? [Number(at)] : []
      })
    }
    const out = await run('ps', ['-axo', 'etime=,args='])

    return out.split('\n').flatMap(line => {
      const [, etime = '', command = ''] = /^\s*(\S+)\s+(.*)$/.exec(line) ?? []
      const isCodex = path.basename(command.split(' ')[0] ?? '') === 'codex'

      return isCodex && isScreen(command) ? [now - secondsOf(etime) * 1000] : []
    })
  } catch {
    return undefined
  }
}

/** 1 回ごとに終わる `snapshot` のために、結果だけを一時フォルダに控える。 */
export const cachedScreens = async (now = Date.now()): Promise<number[] | undefined> => {
  const file = path.join(os.tmpdir(), 'flow-deck-screens.json')
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (Math.abs(now - kept.at) < SCREENS_MS && Array.isArray(kept.screens)) return kept.screens.map(Number)
  } catch {
    // 控えが無いか、書きかけ。
  }
  const screens = await readScreens(now)
  try {
    if (screens !== undefined) fs.writeFileSync(file, JSON.stringify({ at: now, screens }))
  } catch {
    // 控えられなくても、次も調べ直すだけ。
  }

  return screens
}

type Thread = {
  id: string
  isIdle: boolean
  openedAt: number
  activeAt: number
  /** herdr の画面に、その会話が出ている。 */
  isSeen?: boolean
}
/** 画面を開いてから会話ができるまでの、いちばん長い間。 */
const OPENING_MS = 60_000
/** 動いている途中のまま、これだけ何も書かれなければ、画面ごと閉じられたのかもしれないとみなす。画面を数え直す間より長くする。 */
const QUIET_MS = 60_000

/**
 * 画面の数を超えている分の会話(閉じたもの)の id。
 * 途中で画面ごと閉じられた会話は、記録では動いている途中のままになる。起動の時刻が合う画面が無く、書き込みも止まっていれば外す。
 * 外す順は、合う画面が無い空き → 合う画面が無い途中のもの → 残りの空き。同じ組の中では、長く動きの無いものから。
 */
export const closedOf = (threads: readonly Thread[], screens: readonly number[], now = Date.now()): Set<string> => {
  const extra = threads.length - screens.length
  if (extra <= 0) return new Set()
  const hasScreen = (one: Thread): boolean =>
    screens.some(at => one.openedAt >= at - 2000 && one.openedAt - at < OPENING_MS)
  const rankOf = (one: Thread): number => (hasScreen(one) ? 2 : one.isIdle ? 0 : 1)

  return new Set(
    threads
      .filter(one => one.isSeen !== true && (one.isIdle || (!hasScreen(one) && now - one.activeAt >= QUIET_MS)))
      .sort((a, b) => rankOf(a) - rankOf(b) || a.activeAt - b.activeAt)
      .slice(0, extra)
      .map(one => one.id),
  )
}
