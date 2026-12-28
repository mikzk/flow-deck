// 要約の控え。開いている画面が何枚あっても、同じ会話を 2 度頼まないように、ここで 1 つにそろえる。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 頼んだまま落ちた時に、印を外してよくなるまで。 */
const CLAIM_MS = 4 * 60_000

export const keepDir = (): string => process.env.FLOW_DECK_HOME || path.join(os.homedir(), '.flow-deck')
const fileOf = (name: string): string => path.join(keepDir(), `${name}.json`)

export const load = <T,>(name: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(fileOf(name), 'utf8')) as T
  } catch {
    return undefined
  }
}

export const save = (name: string, value: unknown): void => {
  fs.mkdirSync(keepDir(), { recursive: true })
  // 書きかけを読まれないよう、別の名前で書いてから置き換える。
  const draft = `${fileOf(name)}.${process.pid}`
  fs.writeFileSync(draft, JSON.stringify(value))
  fs.renameSync(draft, fileOf(name))
}

/** 「いま頼んでいる」印。取れたら外す関数、ほかが頼んでいれば undefined。 */
export const claim = (name: string, now = Date.now()): (() => void) | undefined => {
  const file = path.join(keepDir(), `${name}.busy`)
  fs.mkdirSync(keepDir(), { recursive: true })
  try {
    if (now - fs.statSync(file).mtimeMs > CLAIM_MS) fs.rmSync(file, { force: true })
  } catch {
    // 印は無い。
  }
  try {
    fs.closeSync(fs.openSync(file, 'wx'))
  } catch {
    return undefined
  }

  return () => fs.rmSync(file, { force: true })
}

/** 長く使っていない控えを消す。 */
export const sweep = (now = Date.now()): void => {
  try {
    for (const name of fs.readdirSync(keepDir())) {
      if (!/^(?:brief|flow)-[0-9a-f-]+\.json/.test(name)) continue
      const file = path.join(keepDir(), name)
      if (now - fs.statSync(file).mtimeMs > 14 * 86_400_000) fs.rmSync(file, { force: true })
    }
  } catch {
    // フォルダがまだ無い。
  }
}
