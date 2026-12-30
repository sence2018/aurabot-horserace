import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import mod, { name, version, config, apply, usage } from '../index.mjs'
import { createStore } from '../db.mjs'

function fakeCtx(dir) {
  const timers = new Map()
  const middlewares = []
  const disposeFns = []
  const sent = []
  let nextId = 1

  return {
    sent,
    timers,
    dataDir: () => dir,
    logger: { info() {}, error() {} },
    config: {},
    bots: {
      get() {
        return { sendMessage(_id, text) { sent.push(text); return Promise.resolve() } }
      },
    },
    setTimeout(fn, _ms) {
      const id = nextId++
      timers.set(id, fn)
      return () => timers.delete(id)
    },
    middleware(fn, _opts) {
      middlewares.push(fn)
      return () => {
        const index = middlewares.indexOf(fn)
        if (index >= 0) middlewares.splice(index, 1)
      }
    },
    on(event, fn) {
      if (event === 'dispose') disposeFns.push(fn)
      return () => {}
    },
    async dispatch(text, userId = 'u1') {
      const session = {
        platform: 'qq',
        channelId: '12345',
        userId,
        userName: '测试用户',
        content: text,
        target: { platform: 'qq', botId: 'bot-1', type: 'private', id: '12345' },
        send(content) { sent.push(content); return Promise.resolve() },
      }
      for (const fn of [...middlewares]) {
        const result = await fn(session, () => 'next')
        if (result && typeof result === 'object' && result.handled) break
      }
    },
    runTimers() {
      let guard = 0
      while (timers.size > 0 && guard++ < 300) {
        const [id, fn] = timers.entries().next().value
        timers.delete(id)
        fn()
      }
      assert.ok(guard < 300, 'timer chain did not settle')
    },
    dispose() {
      for (const fn of disposeFns) fn()
      assert.equal(timers.size, 0)
    },
  }
}

test('API3 命名导出与 config Schema 完整', () => {
  assert.equal(name, 'horserace')
  assert.equal(version, '1.0.0')
  assert.match(usage, /赛马/)
  assert.equal(typeof apply, 'function')
  assert.equal(mod.id, 'horserace') // 旧契约默认导出保持不变
  assert.equal(mod.api, 3)
  assert.equal(mod.defaults.defaultBet, 100)
  assert.equal(config.type, 'object')
  const keys = Object.keys(config.dict || {})
  assert.equal(keys.length, mod.settings.length)
  assert.ok(keys.includes('botStrategy') && keys.includes('maxRounds'))
})

test('API3 apply: 通过 ctx 跑通 赛马 → 押1 → 结算 → dispose', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'horserace-api3-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const ctx = fakeCtx(dir)
  await apply(ctx, { minBet: 10, defaultBet: 100 })

  await ctx.dispatch('赛马')
  assert.ok(ctx.sent.some((text) => text.includes('准备下注')), 'start text missing')

  await ctx.dispatch('押1 100')
  assert.ok(ctx.sent.some((text) => text.includes('开赛')), 'race start text missing')

  ctx.runTimers()
  assert.ok(ctx.sent.some((text) => text.includes('比赛结束')), 'settlement text missing')

  ctx.dispose()
  const beforeGhost = ctx.sent.length
  await ctx.dispatch('赛马')
  assert.equal(ctx.sent.length, beforeGhost, 'messages should be ignored after dispose')

  assert.ok(ctx.sent.some((text) => text.includes('返还')), 'payout text missing')
  const store = await createStore(join(dir, 'horserace.sqlite'))
  const balance = store.getBalance('qq', 'u1')
  // rank_reward（默认）：100 金下注按名次倍率返还 250/180/120/0；旧 duel 模式为 200。
  assert.ok([900, 1000, 1020, 1080, 1100, 1150].includes(balance), `unexpected balance ${balance}`)
  store.close()
})
