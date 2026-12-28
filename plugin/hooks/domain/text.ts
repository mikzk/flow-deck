// 文字列の整形:セル幅・切り詰め・折り返し・時刻・トークン数・モデル名・ツール呼び出しの 1 行。
// `$` は使わない(純粋な関数だけ)。

/** 端末のセル幅(全角は 2)。 */
export const cells = (text: string): number => {
  let n = 0
  for (const ch of text) n += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1

  return n
}

export const clip = (text: string, max: number): string => {
  if (cells(text) <= max) return text
  let out = ''
  let n = 0
  for (const ch of text) {
    const w = (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
    if (n + w > max - 1) break
    out += ch
    n += w
  }

  return `${out}…`
}

/** セル幅で折り返す。`maxLines` を超える分は最後の行を … で切る。 */
export const wrapCells = (text: string, width: number, maxLines: number): string[] => {
  const lines: string[] = []
  let line = ''
  let n = 0
  for (const ch of text) {
    const w = (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
    if (n + w > width) {
      lines.push(line)
      line = ''
      n = 0
    }
    line += ch
    n += w
  }
  if (line !== '' || lines.length === 0) lines.push(line)
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] = clip(`${kept[maxLines - 1] ?? ''}……`, width)

  return kept
}

export const oneLine = (text: string): string =>
  text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/\[Request interrupted by user[^\]]*\]/g, ' ')
    // 制御文字は落とす(記録の中のエスケープ列で、端末の表示を乱されないように)。
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim()

/** 発言の頭。トランスクリプトの行を探す手がかりにする。 */
export const anchorOf = (text: string): string => oneLine(text).slice(0, 80)

export const formatTokens = (n: number): string =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`
      : String(n)

/** `/model` の表示を、名前と添え書き(例: 1M context)に分ける。 */
export const modelName = (raw: string): { name: string; extra: string } => {
  const split = /^(.*?)\s*[([](.+)[)\]]\s*$/.exec(raw)
  let name = (split?.[1] ?? raw).trim().replace(/^claude-/, '')
  if (/^[a-z0-9-]+$/.test(name)) {
    name = name
      .replace(/-\d{8}$/, '')
      .replace(/-/g, ' ')
      .replace(/(\d+) (\d+)/, '$1.$2')
  }

  return { name, extra: split?.[2]?.trim() ?? '' }
}

export const clock = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60

  return `${m}:${String(s).padStart(2, '0')}`
}

/** ツールの名前(MCP の前置きは落とす)。 */
export const toolName = (tool: string): string =>
  String(tool).replace(/^mcp__.*__/, '')

/** ツール呼び出しの 1 行。 */
export const actionOf = (e: { tool: string }): string => {
  const tool = toolName(e.tool)
  const input = e as Record<string, unknown>
  const detail =
    input.description ??
    input.file_path ??
    input.pattern ??
    input.query ??
    input.url ??
    input.skill ??
    input.command
  if (typeof detail !== 'string' || detail === '') return tool
  // パスは末尾のほうが意味を持つ。
  const short = /^([~/.]|[A-Za-z]:[\\/])/.test(detail) && detail === input.file_path
    ? detail.split(/[\\/]/).slice(-2).join('/')
    : detail

  return `${tool} ${clip(oneLine(short), 60)}`
}

/** Markdown の飾りを落とした、中身のある行。 */
const plainLines = (text: string): string[] =>
  text
    .split('\n')
    .map(one => oneLine(one.replace(/^\s*(?:[#>*-]+|\d+\.)\s+/, '').replace(/\*\*|`/g, '')))
    .filter(one => /[\p{L}\p{N}]/u.test(one))

/** 返事の頭の 200 字ほど(流れの説明に使う)。 */
export const gist = (text: string): string => plainLines(text).join(' ').slice(0, 200)

/** 返事の頭の 1 文(一覧に使う)。 */
export const headline = (text: string): string => {
  const line = plainLines(text)[0] ?? ''

  return /^.*?。/.exec(line)?.[0] ?? line
}

/**
 * ターミナルの短い名前。最初の依頼文がそのまま名前になった会話は、担当の言葉だけを取る
 * (「あなたはコード2担当。…」→「コード2」)。
 */
export const shortName = (name: string): string => {
  if (cells(name) <= 14) return name

  return /(?:計画|コード|監査|plan|code|audit) ?[0-9０-９]*/i.exec(name)?.[0].trim() ?? name
}

/** 「何分前」。1 分たっていなければ「たった今」。 */
export const ago = (ms: number): string => {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'たった今'
  if (minutes < 60) return `${minutes}分前`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}時間前`

  return `${Math.floor(minutes / 60 / 24)}日前`
}

/** 経過時間。1 時間を超えたら時も出す。 */
export const elapsed = (ms: number): string => {
  const hours = Math.floor(ms / 3_600_000)

  return hours < 1 ? clock(ms) : `${hours}:${clock(ms - hours * 3_600_000).padStart(5, '0')}`
}

const RELAYED =
  /^\s*(?:<|Another Claude session|(?:独立)?(?:計画|コード|監査|plan|code|audit)\s?[0-9０-９]*\s?(?:から|より|担当|・|本番)|藤波さん|あなたは.{0,12}(?:計画|コード|監査)|優先割込|担当確定)/i
const hasSha = (text: string): boolean =>
  (text.match(/\b[0-9a-f]{7,40}\b/g) ?? []).some(word => /[a-f]/.test(word) && /[0-9]/.test(word))

/**
 * 1 通の文のうち、人が打った部分。ほかのターミナルから届いた文なら空。
 * Codex の記録では届いた文も人の文と同じ形なので、書き出し(「計画から」など)と、報告に付く SHA で見分ける。
 * 打っている途中の入力欄に報告が差し込まれて 1 通になることがあるので、その時は手前の、人が打った分だけを取る。
 */
export const ownPart = (text: string): string => {
  const line = oneLine(text)
  if (RELAYED.test(line)) return ''
  if (!hasSha(line)) return line
  const typed = (/^(.*?)(?:(?:監査|優先|コード[0-9０-９]*)\s*)?#\d+/.exec(line)?.[1] ?? '').trim()

  return [...typed].length >= 10 && !hasSha(typed) ? typed : ''
}
