#!/usr/bin/env node
// 入口。ペインと同じ .ts をそのまま読むので、組み立て(build)は要らない。
import { existsSync } from 'node:fs'
import * as nodeModule from 'node:module'
import { fileURLToPath } from 'node:url'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 23 || (major === 23 && minor < 6)) {
  console.error(`flow-deck は Node.js 23.6 以上で動きます(いまは ${process.versions.node})。`)
  process.exit(1)
}
// 拡張子の無い import(ペインの側の書き方)を .ts に読み替える。
nodeModule.registerHooks({
  resolve(specifier, context, next) {
    if (/^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/.test(specifier) && context.parentURL) {
      const url = new URL(`${specifier}.ts`, context.parentURL)
      if (existsSync(fileURLToPath(url))) return next(url.href, context)
    }

    return next(specifier, context)
  },
})
const { main } = await import('./main.ts')
process.exitCode = await main(process.argv.slice(2))
