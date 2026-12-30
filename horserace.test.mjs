import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import mod, { cleanupBroadcastArtifacts } from '../index.mjs'
import { createStore, beijingDateKey } from '../db.mjs'
import {
  generateHorses,
  chooseBotHorse,
  assignVirtualPlayers,
  formatBotLine,
  HORSE_NAMES,
  NPC_NAMES,
} from '../matchmaking.mjs'
import { settle } from '../settlement.mjs'
import {
  createRace,
  advanceRound,
  assignRanks,
  finalizeRace,
  ownerLabel,
} from '../race-engine.mjs'

function seededRng(seed = 12345) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'horserace-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'test.sqlite')
}

test('generateHorses: 5 unique horses at slots 1..5', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const horses = generateHorses(seededRng(seed))
    assert.equal(horses.length, 5)
    assert.deepEqual(horses.map((h) => h.slot), [1, 2, 3, 4, 5])
    assert.equal(new Set(horses.map((h) => h.name)).size, 5)
    assert.ok(horses.every((h) => HORSE_NAMES.includes(h.name)))
    assert.ok(horses.every((h) => h.progress === 0 && h.status === 'running' && h.effects.length === 0))
  }
})

test('chooseBotHorse: only from the 4 remaining horses', () => {
  const horses = generateHorses(seededRng(7))
  for (const strategy of ['random', 'first', 'last', 'avoid_user_neighbor']) {
    for (let seed = 1; seed <= 20; seed++) {
      const chosen = chooseBotHorse(horses, 2, strategy, seededRng(seed))
      assert.ok(chosen)
      assert.notEqual(chosen.slot, 2)
      assert.ok(horses.some((h) => h.slot === chosen.slot))
    }
  }
  assert.equal(chooseBotHorse(horses, 3, 'first').slot, 1)
  assert.equal(chooseBotHorse(horses, 3, 'last').slot, 5)
  const avoided = new Set()
  for (let seed = 1; seed <= 20; seed++) {
    avoided.add(chooseBotHorse(horses, 3, 'avoid_user_neighbor', seededRng(seed * 1000003 + 17)).slot)
  }
  assert.deepEqual([...avoided].sort(), [1, 5])
})

test('assignVirtualPlayers: 3 distinct NPCs on exactly the 3 unclaimed horses', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const rng = seededRng(seed)
    const horses = generateHorses(rng)
    const bot = chooseBotHorse(horses, 1, 'random', rng)
    const npcs = assignVirtualPlayers(horses, 1, bot.slot, rng, ['测试用户'])
    assert.equal(npcs.length, 3)
    assert.equal(new Set(npcs.map((n) => n.name)).size, 3)
    assert.deepEqual(npcs.map((n) => n.slot).sort(), [2, 3, 4, 5].filter((s) => s !== bot.slot).sort())
    for (const npc of npcs) {
      assert.ok(NPC_NAMES.includes(npc.name))
      assert.ok(!horses.some((h) => h.name === npc.name))
      assert.notEqual(npc.name, '测试用户')
    }
  }
  assert.match(formatBotLine(3, '闪电', '我选 {slot} 号「{name}」'), /3 号「闪电」/)
})

test('settle: duel compares user vs Bot ranks, with death and draw cases', () => {
  assert.deepEqual(settle({ userRank: 1, botRank: 3, bet: 200 }), {
    outcome: 'win', payout: 400, net: 200, reason: '你第 1 名，鱼鱼 第 3 名',
  })
  assert.deepEqual(settle({ userRank: 4, botRank: 2, bet: 200 }), {
    outcome: 'lose', payout: 0, net: -200, reason: '你第 4 名，鱼鱼 第 2 名',
  })
  assert.deepEqual(settle({ userRank: 2, botRank: 2, bet: 200 }), {
    outcome: 'draw', payout: 200, net: 0, reason: '并列第 2 名',
  })
  assert.equal(settle({ userRank: null, botRank: 2, bet: 100 }).outcome, 'lose')
  assert.equal(settle({ userRank: 2, botRank: null, bet: 100 }).outcome, 'win')
  assert.deepEqual(settle({ userRank: null, botRank: null, bet: 100 }).outcome, 'draw')
  assert.equal(settle({ userRank: 2, botRank: 2, bet: 100, drawRefund: false }).payout, 0)
})

test('settle: champion and rank_reward modes', () => {
  assert.equal(settle({ resultMode: 'champion', userRank: 1, botRank: 2, bet: 100 }).outcome, 'win')
  assert.equal(settle({ resultMode: 'champion', userRank: 2, botRank: 1, bet: 100 }).reason, '鱼鱼 的马夺冠')
  assert.equal(settle({ resultMode: 'champion', userRank: 3, botRank: 4, bet: 100 }).outcome, 'lose')
  assert.equal(settle({ resultMode: 'champion', userRank: 1, botRank: 1, bet: 100 }).outcome, 'draw')
  assert.equal(settle({ resultMode: 'rank_reward', userRank: 1, botRank: 5, bet: 100 }).payout, 250)
  assert.equal(settle({ resultMode: 'rank_reward', userRank: 2, bet: 100 }).payout, 180)
  assert.equal(settle({ resultMode: 'rank_reward', userRank: 4, bet: 100 }).payout, 0)
})

test('assignRanks: same-round finishers tie and occupy multiple rank slots', () => {
  const horses = [
    { slot: 1, status: 'finished', finishRound: 3, progress: 20 },
    { slot: 2, status: 'finished', finishRound: 3, progress: 20 },
    { slot: 3, status: 'finished', finishRound: 4, progress: 20 },
    { slot: 4, status: 'dead', progress: 9 },
    { slot: 5, status: 'running', progress: 15 },
  ]
  const ordered = assignRanks(horses)
  assert.deepEqual(horses.map((h) => h.rank), [1, 1, 3, null, 4])
  assert.deepEqual(ordered.map((h) => h.slot), [1, 2, 3, 5])
})

test('race engine: a full seeded race ends with ranks for every non-dead horse', () => {
  const rng = seededRng(99)
  const horses = generateHorses(rng)
  const race = createRace({
    chatKey: 'group:1',
    horses,
    userSlot: 1,
    botSlot: 2,
    npcs: assignVirtualPlayers(horses, 1, 2, rng),
    rng,
  })
  let step
  for (let i = 0; i < 100 && !race.ended; i++) step = advanceRound(race)
  assert.ok(race.ended, 'race should end before the safety cap')
  const result = finalizeRace(race)
  assert.ok(result.rounds >= 1)
  assert.ok(result.order.length + horses.filter((h) => h.status === 'dead').length === 5)
  for (const horse of result.order) {
    assert.ok(Number.isInteger(horse.rank) && horse.rank >= 1)
  }
  const ownerTags = result.order.map((horse) => ownerLabel(race, horse))
  assert.ok(ownerTags.includes('你') && ownerTags.includes('鱼鱼'))
})

test('race engine: only one active horse left ends the race early', () => {
  const rng = seededRng(5)
  const horses = generateHorses(rng)
  horses[1].status = 'dead'
  horses[2].status = 'dead'
  horses[3].status = 'dead'
  horses[4].status = 'dead'
  const race = createRace({ horses, userSlot: 1, botSlot: 2, npcs: [], rng, events: { events: [] } })
  const step = advanceRound(race)
  assert.equal(step.ended, true)
  const result = finalizeRace(race)
  assert.equal(result.order.length, 1)
  assert.equal(result.order[0].slot, 1)
  assert.equal(result.order[0].rank, 1)
  assert.equal(result.botRank, null)
})

test('db: atomic bet, insufficient balance, credit and once-per-day relief', async (t) => {
  const store = await createStore(tempDb(t))
  assert.equal(store.driver === 'better-sqlite3' || store.driver === 'node:sqlite', true)
  assert.equal(store.getBalance('qq', '1'), 1000)
  assert.equal(store.placeBet('qq', '1', 200).ok, true)
  assert.equal(store.getBalance('qq', '1'), 800)
  assert.deepEqual(store.placeBet('qq', '1', 900), { ok: false, reason: 'insufficient' })
  assert.equal(store.getBalance('qq', '1'), 800)
  assert.equal(store.credit('qq', '1', 50), 850)
  const day = beijingDateKey()
  assert.equal(store.claimRelief('qq', '1', 300, day).ok, true)
  assert.equal(store.getBalance('qq', '1'), 1150)
  assert.deepEqual(store.claimRelief('qq', '1', 300, day), { ok: false, reason: 'already_claimed' })
  assert.equal(store.claimRelief('qq', '1', 300, '1999-01-01').ok, true)
  assert.equal(store.getBalance('qq', '1'), 1450)
  // Beijing day boundary: 16:00 UTC is 00:00 next day in UTC+8.
  assert.equal(beijingDateKey(Date.parse('2026-01-01T16:00:00Z')), '2026-01-02')
  store.close()
})

test('index: full 赛马 → 押1 200 → race → settlement flow with a fake AuraBot API', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'horserace-mod-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const messages = []
  const jobs = []
  const log = { info() {}, warn() {}, error() {}, debug() {} }
  let handler = null
  const api = {
    dataDir: () => dir,
    settings: () => ({ ...mod.defaults, compactMode: true }),
    config: () => ({}),
    log,
    sendText: (chatId, text) => { messages.push({ chatId, text }); return true },
    send: (chatId, text) => { messages.push({ chatId, text }); return true },
    on: (event, fn) => { if (event === 'message') handler = fn; return () => { handler = null } },
    later: (_ms, fn) => {
      const job = { fn, cancelled: false }
      jobs.push(job)
      return () => { job.cancelled = true }
    },
    onDispose: (fn) => { disposers.push(fn); return () => {} },
  }
  const disposers = []
  const exposed = await mod.setup(api)
  assert.ok(handler)

  const sender = { chatId: 'group:1001', userId: '55', nickname: '测试玩家' }
  const sendMessage = async (text) => {
    const handled = await handler({ ...sender, text })
    assert.equal(handled, true, `message should be handled: ${text}`)
  }

  await sendMessage('赛马')
  assert.ok(messages.some((m) => m.text.includes('准备下注')))
  assert.equal(exposed.store.getBalance('group', '55'), 1000)

  await sendMessage('押1 200')
  assert.equal(exposed.store.getBalance('group', '55'), 800)
  assert.ok(messages.some((m) => m.text.includes('开赛')))

  for (let i = 0; i < 200; i++) {
    const pending = jobs.find((job) => !job.cancelled)
    if (!pending) break
    pending.cancelled = true
    pending.fn()
  }

  const final = [...messages].reverse().find((m) => m.text.includes('比赛结束'))
  assert.ok(final, 'a final ranking message must be sent')
  const returned = Number(/返还 (\d+) 金/.exec(final.text)?.[1])
  assert.ok(Number.isInteger(returned))
  assert.equal(exposed.store.getBalance('group', '55'), 800 + returned)

  for (const fn of disposers) fn()
  assert.equal(handler, null)
  exposed.store.close()
})

test('index: 鱼鱼作为玩家下注，押注后自动播报到结算，播报名统一为鱼鱼', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'horserace-bot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const messages = []
  const jobs = []
  const log = { info() {}, warn() {}, error() {}, debug() {} }
  let handler = null
  const disposers = []
  const api = {
    dataDir: () => dir,
    settings: () => ({ ...mod.defaults, botBetFixed: 100, botBetEnabled: true, compactMode: true, quickMode: false }),
    log,
    sendText: (chatId, text) => { messages.push({ chatId, text }); return true },
    on: (_event, fn) => { handler = fn; return () => { handler = null } },
    later: (_ms, fn) => {
      const job = { fn, cancelled: false }
      jobs.push(job)
      return () => { job.cancelled = true }
    },
    onDispose: (fn) => { disposers.push(fn); return () => {} },
  }
  const exposed = await mod.setup(api)
  const sender = { chatId: 'group:2002', userId: '66', nickname: '测试玩家' }

  await handler({ ...sender, text: '赛马' })
  assert.match(messages.at(-1).text, /鱼鱼也会作为玩家下注/)
  assert.equal(exposed.store.getBalance('bot', 'horserace-bot'), 1000)

  await handler({ ...sender, text: '押1 200' })
  const raceStart = messages.at(-1).text
  assert.equal(exposed.store.getBalance('bot', 'horserace-bot'), 900)
  assert.match(raceStart, /鱼鱼：/)
  assert.match(raceStart, /鱼鱼跟注 100 金/)
  assert.match(raceStart, /赛果已在本地生成/)
  assert.match(raceStart, /Bot 将依次播报/)
  assert.ok(!raceStart.includes('Bot：'))
  assert.ok(!messages.some((m) => /^【第 \d+ 回合/.test(m.text)), '下注后应先本地模拟，不立即发送回合播报')

  for (let i = 0; i < 200; i++) {
    const pending = jobs.find((job) => !job.cancelled)
    if (!pending) break
    pending.cancelled = true
    pending.fn()
  }

  const rounds = messages.filter((m) => /^【第 \d+ 回合/.test(m.text))
  assert.ok(rounds.length >= 1, '下注后应自动播报每个回合')
  assert.ok(rounds.length <= 12, `比赛必须在 12 回合内出结果，实际 ${rounds.length} 回合`)
  const final = [...messages].reverse().find((m) => m.text.includes('比赛结束'))
  assert.ok(final, '播报必须持续到比赛结果出现')
  assert.match(final.text, /鱼鱼作为玩家：下注 100 金，返还 \d+ 金/)
  assert.ok(!final.text.includes('Bot 获胜'))
  const reportedBotBalance = Number(/鱼鱼作为玩家：.*当前余额 (\d+) 金/.exec(final.text)?.[1])
  assert.equal(reportedBotBalance, exposed.store.getBalance('bot', 'horserace-bot'))

  // 鱼鱼同样拥有每日救助金账户。
  const before = exposed.store.getBalance('bot', 'horserace-bot')
  exposed.store.credit('bot', 'horserace-bot', 50 - before)
  await handler({ ...sender, text: '鱼鱼救助金' })
  assert.equal(exposed.store.getBalance('bot', 'horserace-bot'), 350)

  for (const fn of disposers) fn()
  exposed.store.close()
})

test('index: invalid bet and insufficient balance are rejected without side effects', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'horserace-mod2-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const messages = []
  let handler = null
  const api = {
    dataDir: () => dir,
    settings: () => ({ ...mod.defaults }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
    sendText: (_chatId, text) => { messages.push(text) },
    on: (_event, fn) => { handler = fn; return () => {} },
    later: () => () => {},
    onDispose: () => {},
  }
  const exposed = await mod.setup(api)
  const sender = { chatId: 'private:88', userId: '88', nickname: '小明' }
  const sendMessage = async (text) => handler({ ...sender, text })
  await sendMessage('赛马')
  await sendMessage('押1 abc')
  assert.ok(messages.some((m) => m.includes('金额格式不对')))
  await sendMessage('押9 100')
  assert.ok(messages.some((m) => m.includes('没有找到')))
  assert.equal(exposed.store.getBalance('private', '88'), 1000)

  exposed.store.placeBet('private', '88', 950)
  await sendMessage('押1 100')
  assert.ok(messages.some((m) => m.includes('余额不足')))
  assert.equal(exposed.store.getBalance('private', '88'), 50)
  exposed.store.close()
})

test('cleanupBroadcastArtifacts: only removes broadcast leftovers', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'horserace-cleanup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'broadcast-1.txt'), 'old')
  writeFileSync(join(dir, 'race-round-3.json'), 'old')
  writeFileSync(join(dir, '播报_2.txt'), 'old')
  writeFileSync(join(dir, 'R5.txt'), 'old')
  writeFileSync(join(dir, 'horserace.sqlite'), 'db')
  writeFileSync(join(dir, 'notes.txt'), 'keep')
  mkdirSync(join(dir, 'broadcasts'))
  writeFileSync(join(dir, 'broadcasts', 'round-1.txt'), 'old')

  assert.equal(cleanupBroadcastArtifacts(dir), 5)
  for (const name of ['broadcast-1.txt', 'race-round-3.json', '播报_2.txt', 'R5.txt']) {
    assert.equal(existsSync(join(dir, name)), false, `${name} should be removed`)
  }
  assert.equal(existsSync(join(dir, 'broadcasts')), false)
  assert.equal(existsSync(join(dir, 'horserace.sqlite')), true)
  assert.equal(existsSync(join(dir, 'notes.txt')), true)
})

async function runBroadcastMode(t, settings) {
  const dir = mkdtempSync(join(tmpdir(), 'horserace-mode-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const messages = []
  const jobs = []
  let handler = null
  const api = {
    dataDir: () => dir,
    settings: () => ({ ...mod.defaults, ...settings }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
    sendText: (_chatId, text) => { messages.push(text) },
    on: (_event, fn) => { handler = fn; return () => {} },
    later: (_ms, fn) => {
      const job = { fn, cancelled: false }
      jobs.push(job)
      return () => { job.cancelled = true }
    },
    onDispose: () => {},
  }
  const exposed = await mod.setup(api)
  const sender = { chatId: 'group:3003', userId: '77', nickname: '玩家' }
  await handler({ ...sender, text: '赛马' })
  await handler({ ...sender, text: '押1 100' })

  // 下注后、结算前塞入一份残留播报文件，验证结算时会清理。
  writeFileSync(join(dir, 'broadcast-leftover.txt'), 'old')

  const pendingAtBet = jobs.filter((job) => !job.cancelled).length
  let guard = 0
  while (guard++ < 300) {
    const job = jobs.find((item) => !item.cancelled)
    if (!job) break
    job.cancelled = true
    job.fn()
  }
  return { messages, jobs, pendingAtBet, dir, exposed }
}

test('index: 快速模式默认开启，只播报开赛与赛果并清理残留文件', async (t) => {
  const { messages, jobs, pendingAtBet, dir, exposed } = await runBroadcastMode(t, {})
  assert.equal(pendingAtBet, 1, 'quick mode should schedule only the result')
  assert.equal(jobs.length, 2, 'quick mode should create no round timers')
  assert.ok(messages.some((text) => text.includes('开赛')))
  assert.ok(messages.some((text) => text.includes('比赛结束')))
  assert.equal(messages.some((text) => text.includes('【第 ')), false, 'no round-by-round broadcasts in quick mode')
  assert.equal(existsSync(join(dir, 'broadcast-leftover.txt')), false)
  exposed.store.close()
})

test('index: 关闭快速模式后仍逐回合播报', async (t) => {
  const { messages, jobs, pendingAtBet, dir, exposed } = await runBroadcastMode(t, { quickMode: false })
  assert.equal(pendingAtBet, 1)
  assert.ok(jobs.length > 1, 'normal mode should schedule round broadcasts')
  assert.ok(messages.some((text) => text.includes('【第 ')), 'round broadcasts should be sent')
  assert.ok(messages.some((text) => text.includes('比赛结束')))
  assert.equal(existsSync(join(dir, 'broadcast-leftover.txt')), false)
  exposed.store.close()
})
