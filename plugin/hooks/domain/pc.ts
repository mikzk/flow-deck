// この PC の忙しさ。測るのは cli/machine、ここは前との差から割合を出すだけ。

/** 起動してからの積み重ね(CPU)と、いまの量(メモリ)。分からないものは無い。 */
export type PcSample = { idle: number; total: number; used?: number; size?: number }
export type Pc = { cpu?: number; memory?: number }

/** 前の値と新しい測りから、いまの割合(%)。一瞬の跳ねで数字が踊らないよう、前の値と半分ずつ混ぜる。 */
export const nextPc = (before: (Pc & { sample: PcSample }) | undefined, sample: PcSample): Pc & { sample: PcSample } => {
  const memory = sample.used === undefined || !sample.size ? undefined : (sample.used / sample.size) * 100
  const total = sample.total - (before?.sample.total ?? sample.total)
  const idle = sample.idle - (before?.sample.idle ?? sample.idle)
  if (total <= 0 || idle < 0) return { cpu: before?.cpu, memory, sample }
  const cpu = Math.min(100, Math.max(0, (1 - idle / total) * 100))

  return { cpu: before?.cpu === undefined ? cpu : (before.cpu + cpu) / 2, memory, sample }
}
