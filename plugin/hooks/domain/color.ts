// 色と動き。動くのは「いま」の波・動いている印・いまの見出しの光だけで、ほかは止めておく。
// `$` は使わない(Claude Code のペインと、単体の画面の両方から使う)。

export type Run = {
  text: string
  color?: string
  isBold?: boolean
  isDim?: boolean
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

const DOTS = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
] as const
/**
 * 細い波の線。点字の点(1 文字が横 2・縦 4)で描くので、棒の波形より滑らかに見える。
 * `rows` 行を使って上下に振れる(1 行で 4 段、2 行で 8 段)。両端は振れを抑え、色も地に溶かす。
 */
export const ripple = (width: number, now: number, rows = 2): Run[][] => {
  const cellsAcross = Math.max(0, width)
  const across = Math.max(1, cellsAcross * 2 - 1)
  const top = rows * 4 - 1
  const t = now / 1000
  const bits = Array.from({ length: rows }, () => new Array<number>(cellsAcross).fill(0))
  const levelAt = (x: number): number => {
    const swell = Math.sin((Math.PI * Math.min(across, Math.max(0, x))) / across) ** 0.6
    const y = Math.sin(x * 0.19 - t * 2.4) * 0.72 + Math.sin(x * 0.083 - t * 1.3) * 0.28

    return Math.min(top, Math.max(0, Math.round(((1 - y * swell) * top) / 2)))
  }
  for (let x = 0; x < cellsAcross * 2; x++) {
    // 隣の点と縦に離れたら、間を埋めて線をつなぐ。
    const here = levelAt(x)
    const next = x === cellsAcross * 2 - 1 ? here : levelAt(x + 1)
    const [from, to] = next > here + 1 ? [here, next - 1] : next < here - 1 ? [next + 1, here] : [here, here]
    for (let level = from; level <= to; level++) {
      const line = bits[Math.floor(level / 4)]!
      const cell = Math.floor(x / 2)
      line[cell] = (line[cell] ?? 0) | (DOTS[x % 2 === 0 ? 0 : 1][level % 4] ?? 0)
    }
  }

  return bits.map(line =>
    runsOf(line.map(bit => String.fromCodePoint(0x2800 + bit)).join(''), i => {
      // 色は 16 段に丸めて、要素を増やさない。
      const step = Math.round((width <= 1 ? 0 : i / (width - 1)) * 16) / 16
      const edge = Math.min(1, Math.min(step, 1 - step) * 4 + 0.25)

      return { color: hexOf(blend([44, 50, 62], rgbAt(step), edge)) }
    }),
  )
}
