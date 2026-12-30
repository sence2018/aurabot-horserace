// 从入口的 config Schema 生成 package.json 的 aurabot.settings 静态元数据，
// 让插件在未启用时也能在 AuraBot 面板显示完整设置表单。
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { config } from '../index.mjs'
import { schemaToSettings } from 'aurabot'

const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
const pkg = JSON.parse(readFileSync(file, 'utf8'))
pkg.name = '@onese/horserace'
pkg.aurabot.settings = schemaToSettings(config)
writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n')
console.log(`[horserace] 清单已更新：${pkg.aurabot.settings.length} 项设置`)
