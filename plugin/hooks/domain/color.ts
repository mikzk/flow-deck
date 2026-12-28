// 色と動き。動くのは「いま」の光・動いている印・いまの見出しの光だけで、ほかは止めておく。
// `$` は使わない(Claude Code のペインと、単体の画面の両方から使う)。

export type Run = {
  text: string
  color?: string
  isBold?: boolean
  isDim?: boolean
  background?: string
}

type Rgb = readonly [number, number, number]

/** 同じ見た目の文字をまとめる(描く要素の数を抑える)。空白は詰められない空白にする。 */
export const runsOf = (text: string, paint: (index: number) => Omit<Run, 'text'>): Run[] => {
  const runs: Run[] = []
  let i = 0
  for (const ch of text) {
    const style = paint(i++)
    const last = runs.at(-1)
    const glyph = ch === ' ' ? '\u00a0' : ch
    if (
      last !== undefined &&
      last.color === style.color &&
      last.isBold === style.isBold &&
      last.isDim === style.isDim
    ) {
      last.text += glyph
    } else runs.push({ text: glyph, ...style })
  }

  return runs
}

export const hexOf = (rgb: readonly number[]): string =>
  `#${rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`

const blend = (a: Rgb, b: Rgb, k: number): Rgb => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
]

// ── 差し色 ── 左から右への 1 本のグラデーション。
type Accent = { label: string; stops: readonly [Rgb, Rgb, Rgb] }
export const ACCENTS: Record<string, Accent> = {
  aurora: { label: 'オーロラ', stops: [[94, 234, 212], [122, 178, 255], [178, 148, 255]] },
  ocean: { label: '海', stops: [[103, 232, 249], [96, 165, 250], [99, 128, 241]] },
  sakura: { label: '桜', stops: [[253, 186, 200], [244, 143, 190], [196, 150, 255]] },
  mono: { label: '白', stops: [[170, 176, 188], [210, 214, 222], [245, 246, 248]] },
}
export const DEFAULT_ACCENT = 'aurora'
let accentName = DEFAULT_ACCENT

export const currentAccent = (): string => accentName
/** 差し色を切り替える。知らない名前なら何もしない。 */
export const setAccent = (name: string): void => {
  if (Object.hasOwn(ACCENTS, name)) accentName = name
}

const rgbAt = (t: number): Rgb => {
  const [a, b, c] = (ACCENTS[accentName] ?? ACCENTS.aurora!).stops
  const k = Math.min(1, Math.max(0, t))

  return k < 0.5 ? blend(a, b, k * 2) : blend(b, c, k * 2 - 1)
}
/** グラデーションの `t`(0〜1)の色。 */
export const gradientAt = (t: number): string => hexOf(rgbAt(t))

/** 自分の発言の帯(白地に黒)。 */
export const BAND = { background: '#e9ebf1', color: '#14161b' } as const

export const WARN = '#f5b454'
export const DANGER = '#f47174'

// ── 背景 ──
type Palette = { label: string; color: string | undefined }
export const PALETTES: Record<string, Palette> = {
  none: { label: '塗らない', color: undefined },
  sumi: { label: '墨', color: '#141417' },
  navy: { label: '濃紺', color: '#0b1120' },
  mori: { label: '深緑', color: '#071715' },
}
export const DEFAULT_PALETTE = 'none'
export const backgroundOf = (name: string): string | undefined => PALETTES[name]?.color

/** 一覧から 1 つ選ぶ。空なら次のもの、名前か呼び名ならそれ。無ければ undefined。 */
export const pickFrom = (
  table: Record<string, { label: string }>,
  asked: string,
  current: string,
): string | undefined => {
  const names = Object.keys(table)
  if (asked === '') return names[(names.indexOf(current) + 1) % names.length]

  return names.find(name => name === asked || table[name]?.label === asked)
}
export const listOf = (table: Record<string, { label: string }>): string =>
  Object.entries(table).map(([name, one]) => `${name}(${one.label})`).join(' / ')

// ── 動き ── どれも `now`(ミリ秒)だけで決まる。

/** ゆっくり息をする印の色(約 2.4 秒で 1 往復)。 */
export const breathe = (now: number, t = 0): string => {
  const k = (Math.sin((now / 2400) * Math.PI * 2) + 1) / 2

  return hexOf(blend([70, 78, 92], rgbAt(t), 0.45 + 0.55 * k))
}

const SHEEN_MS = 3600
/** 明るい文字の上を、差し色の光がゆっくり 1 回ずつ通る。段を 6 つに丸めて要素を増やさない。 */
export const sheen = (text: string, now: number): Run[] => {
  const length = [...text].length
  const center = ((now % SHEEN_MS) / SHEEN_MS) * (length + 24) - 12

  return runsOf(text, i => {
    const near = Math.exp(-(((i - center) / 5) ** 2))
    const k = Math.round(near * 5) / 5

    return { color: hexOf(blend([232, 234, 240], rgbAt(0.35), k)), isBold: true }
  })
}

/** 差し色で塗った文字。左から右へのグラデーションの上を、白い光がゆっくり通る。 */
export const tinted = (text: string, now: number): Run[] => {
  const length = [...text].length
  const center = ((now % SHEEN_MS) / SHEEN_MS) * (length + 24) - 12

  return runsOf(text, i => {
    const k = Math.round(Math.exp(-(((i - center) / 4) ** 2)) * 5) / 5

    return { color: hexOf(blend(rgbAt(Math.round((i / Math.max(1, length - 1)) * 8) / 8), [255, 255, 255], k * 0.7)), isBold: true }
  })
}

const GLIDE_MS = 3800
/** 線の地の色。光が無い所は、ほとんど見えないくらいに沈める。 */
const HAIRLINE: Rgb = [38, 43, 54]

/**
 * 1 本の線の上を、光が左から右へすっと流れる。
 * 文字の形は変えず色の濃淡だけで動かすので、1 桁より細かくなめらかに見える。
 * 前は短く、後ろは長く尾を引き、端で静かに消えてから次が来る。
 */
export const glide = (width: number, now: number): Run[] => {
  const tail = Math.max(8, width * 0.42)
  const t = (now % GLIDE_MS) / GLIDE_MS
  // ゆっくり出て、中ほどで伸び、ゆっくり抜ける。
  const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
  const head = -4 + eased * (width + tail + 8)

  return runsOf('─'.repeat(Math.max(0, width)), i => {
    const behind = head - i
    const light = behind < 0 ? Math.exp(-((behind / 1.6) ** 2)) : Math.exp(-((behind / tail) ** 2) * 4)
    const core = Math.exp(-((behind / 2.2) ** 2)) * 0.55
    // 24 段に丸めて、描く要素を増やさない。
    const k = Math.round(light * 24) / 24
    const hue = Math.round((width <= 1 ? 0 : i / (width - 1)) * 16) / 16

    return { color: hexOf(blend(blend(HAIRLINE, rgbAt(hue), k), [255, 255, 255], Math.round(core * 8) / 8)) }
  })
}

const GLINT_MS = 1700
/**
 * 進み具合の線。`now` を渡すと(動いている間)、線の上を光が勢いよく走る。
 * 終わった分は白く光り、残りの分は差し色で照らされる。`phase` は行ごとのずれ(ミリ秒)。
 */
export const progressBar = (filled: number, width: number, now?: number, phase = 0): Run[] => {
  const at = (i: number): Rgb => rgbAt(i / Math.max(1, width - 1))
  const t = now === undefined ? 0 : (((now - phase) % GLINT_MS) + GLINT_MS) % GLINT_MS / GLINT_MS
  // 溜めてから一気に抜ける。
  const head = -3 + (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2) * (width + 11)
  const lightAt = (i: number): number => {
    if (now === undefined) return 0
    const behind = head - i

    return Math.round(Math.exp(-((behind / (behind < 0 ? 1.2 : 4)) ** 2)) * 12) / 12
  }

  return [
    ...runsOf('━'.repeat(filled), i => ({ color: hexOf(blend(at(i), [255, 255, 255], lightAt(i) * 0.85)) })),
    ...(now === undefined
      ? [{ text: '─'.repeat(width - filled), isDim: true }]
      : runsOf('─'.repeat(width - filled), i => ({
          color: hexOf(blend([74, 81, 96], at(filled + i), lightAt(filled + i))),
        }))),
  ]
}
