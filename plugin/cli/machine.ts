// この PC の CPU とメモリを測る。Node.js が持っている数字だけを使い、ほかのプログラムは呼ばない。
import os from 'node:os'

import type { PcSample } from '../hooks/domain/pc'

export const PC_MS = 5000

export const readPc = (): PcSample => {
  const out: PcSample = { idle: 0, total: 0 }
  for (const { times } of os.cpus()) {
    out.idle += times.idle
    for (const time of Object.values(times)) out.total += time
  }
  // macOS の空きには、すぐ空けられる分が入らず、いつも満杯に見えるので出さない。
  if (process.platform !== 'darwin') {
    out.size = os.totalmem()
    out.used = out.size - os.freemem()
  }

  return out
}
