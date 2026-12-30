// AuraBot 五马赛马模块：用户 vs 鱼鱼（Bot，同为玩家，有独立金币账户）+ 3 名虚拟玩家。
// 仅使用 AuraBot 模块 API 3：api.on('message') / api.sendText / api.later / api.onDispose / api.dataDir。
// 比赛状态只放在本模块闭包的 Map 里，不挂 globalThis；重载后旧比赛自然终止。

import { join } from 'node:path'
import { existsSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs'
import { Schema } from 'aurabot'
import { createStore, beijingDateKey } from './db.mjs'
import {
  generateHorses,
  chooseBotHorse,
  assignVirtualPlayers,
  formatBotLine,
} from './matchmaking.mjs'
import {
  createRace,
  advanceRound,
  finalizeRace,
  formatRoundReport,
  ownerLabel,
} from './race-engine.mjs'
import { settle } from './settlement.mjs'

const DEFAULTS = {
  defaultBet: 100,
  minBet: 10,
  maxBet: 10000,
  betTimeout: 90,
  betTimeoutNotice: true,
  botStrategy: 'random',
  botName: '鱼鱼',
  botBetEnabled: true,
  botBetMultiplier: 1,
  botBetFixed: 0,
  botLineEnabled: true,
  botLine: '我选 {slot} 号「{name}」，赛场上见。',
  resultMode: 'rank_reward',
  rankRewardSettlementMigrated: false,
  winMultiplier: 2,
  drawRefund: true,
  rank1Multiplier: 2.5,
  rank2Multiplier: 1.8,
  rank3Multiplier: 1.2,
  reliefThreshold: 100,
  reliefAmount: 300,
  roundIntervalMin: 8,
  roundIntervalMax: 10,
  longEventExtra: 2,
  compactMode: true,
  eventRatePercent: 15,
  quickMode: true,
  strongKeepPercent: 5,
  deathKeepPercent: 85,
  sprintAfter: 8,
  trackLength: 20,
  baseMoveMin: 1,
  baseMoveMax: 3,
  maxRounds: 12,
}

const SETTINGS = [
  { key: 'defaultBet', label: '默认下注', type: 'number', min: 1, max: 1000000, step: 1, hint: '只写「押1」时扣多少金' },
  { key: 'minBet', label: '最小下注', type: 'number', min: 1, max: 1000000, step: 1 },
  { key: 'maxBet', label: '最大下注', type: 'number', min: 1, max: 100000000, step: 1 },
  { key: 'betTimeout', label: '下注超时（秒）', type: 'number', min: 5, max: 3600, step: 1 },
  { key: 'betTimeoutNotice', label: '超时发送提示', type: 'switch' },
  { key: 'botName', label: 'Bot 显示名', type: 'text', hint: '播报中代替“Bot”，默认鱼鱼' },
  { key: 'botBetEnabled', label: '鱼鱼参与下注', type: 'switch' },
  { key: 'botBetMultiplier', label: '鱼鱼跟注倍数', type: 'number', min: 0.1, max: 100, step: 0.1, hint: '用户下注额 × 倍数；固定下注 >0 时忽略' },
  { key: 'botBetFixed', label: '鱼鱼固定下注', type: 'number', min: 0, max: 1000000, step: 1, hint: '>0 时每局固定下注；0 = 按倍数跟注' },
  { key: 'botStrategy', label: '鱼鱼选马策略', type: 'select', options: [
    { value: 'random', label: '随机（默认）' },
    { value: 'first', label: '最小马位' },
    { value: 'last', label: '最大马位' },
    { value: 'avoid_user_neighbor', label: '避开用户相邻马位' },
  ] },
  { key: 'botLineEnabled', label: '鱼鱼开场台词', type: 'switch' },
  { key: 'botLine', label: '鱼鱼台词模板', type: 'text', hint: '可用 {slot} 与 {name}' },
  { key: 'resultMode', label: '结果模式', type: 'select', options: [
    { value: 'duel', label: '用户 vs 鱼鱼 名次' },
    { value: 'champion', label: '只看冠军' },
    { value: 'rank_reward', label: '按名次发奖（默认）' },
  ] },
  { key: 'rankRewardSettlementMigrated', label: '结算模式迁移标记', type: 'switch', hint: '内部标记，请勿手动修改' },
  { key: 'winMultiplier', label: '获胜返还倍数', type: 'number', min: 0.1, max: 100, step: 0.1, hint: '含本金，2.0 即净赚 1 倍' },
  { key: 'drawRefund', label: '平局退还本金', type: 'switch' },
  { key: 'rank1Multiplier', label: '第 1 名倍率（rank_reward）', type: 'number', min: 0, max: 100, step: 0.1 },
  { key: 'rank2Multiplier', label: '第 2 名倍率（rank_reward）', type: 'number', min: 0, max: 100, step: 0.1 },
  { key: 'rank3Multiplier', label: '第 3 名倍率（rank_reward）', type: 'number', min: 0, max: 100, step: 0.1 },
  { key: 'reliefThreshold', label: '救助金余额门槛', type: 'number', min: 0, max: 100000, step: 1 },
  { key: 'reliefAmount', label: '救助金金额', type: 'number', min: 0, max: 100000, step: 1 },
  { key: 'roundIntervalMin', label: '回合间隔下限（秒）', type: 'number', min: 1, max: 120, step: 1 },
  { key: 'roundIntervalMax', label: '回合间隔上限（秒）', type: 'number', min: 1, max: 120, step: 1 },
  { key: 'longEventExtra', label: '长事件额外间隔（秒）', type: 'number', min: 0, max: 60, step: 1 },
  { key: 'compactMode', label: '合并短事件播报', type: 'switch' },
  { key: 'eventRatePercent', label: '事件触发率（%）', type: 'number', min: 0, max: 100, step: 1, hint: '每匹有效马每回合的概率' },
  { key: 'quickMode', label: '快速模式', type: 'switch', hint: '开启后只播报开赛与赛果，不逐回合播报（默认开启）' },
  { key: 'strongKeepPercent', label: '强事件保持原强度（%）', type: 'number', min: 0, max: 100, step: 1 },
  { key: 'deathKeepPercent', label: '死亡效果保留（%）', type: 'number', min: 0, max: 100, step: 1 },
  { key: 'sprintAfter', label: '冲刺起始回合', type: 'number', min: 1, max: 12, step: 1, hint: '此回合之后不再触发普通事件；赛程最多 12 回合' },
  { key: 'trackLength', label: '赛道长度', type: 'number', min: 5, max: 500, step: 1 },
  { key: 'baseMoveMin', label: '基础前进下限', type: 'number', min: 1, max: 100, step: 1 },
  { key: 'baseMoveMax', label: '基础前进上限', type: 'number', min: 1, max: 100, step: 1 },
  { key: 'maxRounds', label: '最大回合数', type: 'number', min: 5, max: 60, step: 1, hint: '比赛在本地一次性模拟完成，实际最多播报 12 回合（超过 12 按 12 处理），之后由 Bot 依次播报。' },
]

/** @type {import('../aurabot').AurabotModule} */
const horserace = {
  id: 'horserace',
  name: '五马赛马',
  api: 3,
  description: '五马赛马小游戏：你 vs 鱼鱼（Bot 玩家）+ 3 名虚拟玩家，下注后自动播报到结算。',

  defaults: DEFAULTS,
  settings: SETTINGS,

  async setup(api) {
    const store = await createStore(join(api.dataDir(), 'horserace.sqlite'))
    api.log.info(`[horserace] 金币库已就绪（${store.driver}）`)

    // 一次性迁移：把旧的对战结算切换为按名次倍率结算，并记住已完成，避免覆盖用户后续选择。
    try {
      const raw = api.settings() ?? {}
      if (raw.resultMode !== 'rank_reward' && raw.rankRewardSettlementMigrated !== true) {
        api.saveSettings({ resultMode: 'rank_reward', rankRewardSettlementMigrated: true })
        api.log.info(`[horserace] 结算模式已由 ${raw.resultMode ?? 'duel'} 切换为按名次发奖`)
      }
    } catch (err) {
      api.log.error(`[horserace] 切换结算模式失败: ${err?.message ?? err}`)
    }

    const STATES = new Map() // chatId -> { phase, ... }
    const cleanups = []
    let disposed = false
    const BOT_PLATFORM = 'bot'
    const BOT_USER_ID = 'horserace-bot'

    function botName(s = currentSettings()) {
      return String(s.botName || '鱼鱼')
    }

    function botBalance() {
      return store.getBalance(BOT_PLATFORM, BOT_USER_ID)
    }

    function send(chatId, text) {
      if (disposed || !chatId || !text) return
      try {
        const fn = typeof api.sendText === 'function' ? api.sendText : api.send
        fn.call(api, chatId, String(text))
      } catch (err) {
        api.log.error(`[horserace] 发送失败: ${err?.message ?? err}`)
      }
    }

    function num(value, fallback) {
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : fallback
    }

    function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value))
    }

    function currentSettings() {
      try {
        return { ...DEFAULTS, ...(api.settings() ?? {}) }
      } catch {
        return { ...DEFAULTS }
      }
    }

    function platformOf(chatId) {
      const head = String(chatId ?? '').split(':')[0]
      return head || 'qq'
    }

    function engineConfig(s) {
      const baseMin = Math.max(1, Math.trunc(num(s.baseMoveMin, 1)))
      const baseMax = Math.max(baseMin, Math.trunc(num(s.baseMoveMax, 3)))
      return {
        trackLength: Math.max(5, Math.trunc(num(s.trackLength, 20))),
        baseStepMin: baseMin,
        baseStepMax: baseMax,
        sprintAfter: Math.min(12, Math.max(1, Math.trunc(num(s.sprintAfter, 8)))),
        sprintStepBonus: 0,
        eventRate: clamp(num(s.eventRatePercent, 15) / 100, 0, 1),
        strongKeepChance: clamp(num(s.strongKeepPercent, 5) / 100, 0, 1),
        deathKeepChance: clamp(num(s.deathKeepPercent, 85) / 100, 0, 1),
        maxRounds: Math.min(12, Math.max(5, Math.trunc(num(s.maxRounds, 12)))),
      }
    }

    /** 去掉 AuraBot 全局命令前缀（模块内不硬编码特定前缀）。 */
    function normalizeCommand(text) {
      return String(text ?? '')
        .trim()
        .replace(/^[\/!！.。、,，#＃>》~～]+/, '')
    }

    function parseBet(body) {
      const rest = body.slice(1).trim()
      if (!rest) return { target: '', amount: null }
      const parts = rest.split(/\s+/)
      const target = parts[0]
      if (parts.length === 1) return { target, amount: null }
      if (parts.length !== 2 || !/^\d+$/.test(parts[1])) return { invalid: true }
      return { target, amount: Number(parts[1]) }
    }

    function resolveHorse(target, horses) {
      if (!target) return null
      const slotMatch = /^(\d+)(?:号|号马)?$/.exec(target)
      if (slotMatch) return horses.find((horse) => horse.slot === Number(slotMatch[1])) ?? null
      return horses.find((horse) => horse.name === target) ?? null
    }

    function horseList(state) {
      return state.horses
        .map((horse) => `${horse.slot} 号「${horse.name}」`)
        .join('  ')
    }

    function cancelTimer(state) {
      if (state?.timerOff) {
        try { state.timerOff() } catch { /* 已取消 */ }
        state.timerOff = null
      }
    }

    function clearState(chatId, state) {
      if (STATES.get(chatId) === state) STATES.delete(chatId)
    }

    function startRace(msg, chatId, userId) {
      const s = currentSettings()
      const botLabel = botName(s)
      const existing = STATES.get(chatId)
      if (existing?.phase === 'racing') {
        send(chatId, '本群（本聊）比赛正在进行中，请用「赛马状态」查看进度。')
        return
      }
      if (existing?.phase === 'preparing') {
        if (existing.userId !== userId) {
          send(chatId, `已有 ${existing.nickname || existing.userId} 的下注展示，请等待 TA 下注或发送「赛马重置」。`)
          return
        }
        cancelTimer(existing)
        clearState(chatId, existing)
        send(chatId, '已覆盖上一局未下注的展示。')
      }

      const horses = generateHorses()
      const timeoutSeconds = Math.max(5, Math.trunc(num(s.betTimeout, 90)))
      const state = {
        phase: 'preparing',
        chatId,
        userId,
        nickname: msg.nickname || userId,
        horses,
        userSlot: null,
        botSlot: null,
        npcs: [],
        bet: 0,
        bettor: null,
        botBet: 0,
        botLabel,
        race: null,
        timerOff: null,
        deadlineAt: Date.now() + timeoutSeconds * 1000,
      }
      STATES.set(chatId, state)

      send(chatId, [
        '🏇 五马赛马 · 准备下注',
        horseList(state),
        `发送「押 <马位或马名> [金额]」认领，默认 ${Math.trunc(num(s.defaultBet, 100))} 金；${timeoutSeconds} 秒内有效。`,
        s.botBetEnabled !== false ? `${botLabel}也会作为玩家下注，与你的下注同步开始。` : '',
      ].filter(Boolean).join('\n'))

      state.timerOff = api.later(timeoutSeconds * 1000, () => {
        if (disposed || STATES.get(chatId) !== state || state.phase !== 'preparing') return
        STATES.delete(chatId)
        state.timerOff = null
        if (s.betTimeoutNotice !== false) send(chatId, '下注时间到，本局展示已取消（未扣款）。')
      })
    }

    /** 下注 → 扣款 → 鱼鱼选马并跟注 → 虚拟玩家分配 → 开赛，全部在同一同步流程内完成。 */
    function placeBet(msg, chatId, userId, body) {
      const state = STATES.get(chatId)
      if (!state) return false
      if (state.phase !== 'preparing') {
        send(chatId, '比赛已经开始，不能重复下注。')
        return true
      }
      if (state.userId !== userId) {
        send(chatId, `这局由 ${state.nickname || state.userId} 下注，请等待 TA 选择。`)
        return true
      }

      const s = currentSettings()
      const botLabel = botName(s)
      const parsed = parseBet(body)
      if (parsed.invalid) {
        send(chatId, '金额格式不对：请用「押 1 200」这种写法，金额必须是正整数。')
        return true
      }
      const horse = resolveHorse(parsed.target, state.horses)
      if (!horse) {
        send(chatId, `没有找到「${parsed.target || '空'}」这匹马。可发送「赛马状态」查看马位与马名。`)
        return true
      }

      const defaultBet = Math.max(1, Math.trunc(num(s.defaultBet, 100)))
      const amount = parsed.amount == null ? defaultBet : Math.trunc(parsed.amount)
      const minBet = Math.max(1, Math.trunc(num(s.minBet, 10)))
      const maxBet = Math.max(minBet, Math.trunc(num(s.maxBet, 10000)))
      if (!Number.isSafeInteger(amount) || amount < minBet || amount > maxBet) {
        send(chatId, `下注金额需在 ${minBet}～${maxBet} 金之间。`)
        return true
      }

      const platform = platformOf(chatId)
      const balance = store.getBalance(platform, userId)
      if (balance < amount) {
        send(chatId, `余额不足：当前 ${balance} 金，需要 ${amount} 金。余额低于 ${Math.trunc(num(s.reliefThreshold, 100))} 金可领「救助金」。`)
        return true
      }

      // 原子扣款；失败时不改变任何比赛状态。
      const debited = store.placeBet(platform, userId, amount)
      if (!debited.ok) {
        send(chatId, '扣款失败，请重试或查询「余额」。')
        return true
      }

      cancelTimer(state)
      state.userSlot = horse.slot
      state.bet = amount
      state.bettor = { platform, userId, nickname: msg.nickname || userId }

      const botHorse = chooseBotHorse(state.horses, state.userSlot, String(s.botStrategy ?? 'random'))
      if (!botHorse) {
        // 理论上不会发生（已排除用户马后仍有 4 匹）。
        store.credit(platform, userId, amount)
        STATES.delete(chatId)
        send(chatId, '赛前分配失败，下注已退还。')
        return true
      }
      state.botSlot = botHorse.slot
      api.log.info(`[horserace] ${botLabel} 选马：${botHorse.slot} 号「${botHorse.name}」（策略 ${s.botStrategy || 'random'}）`)

      // 鱼鱼作为玩家下注：优先固定额，否则按用户下注倍数跟注；余额不足时尽量all-in。
      state.botBet = 0
      if (s.botBetEnabled !== false) {
        const fixed = Math.max(0, Math.trunc(num(s.botBetFixed, 0)))
        const ratio = Math.max(0, num(s.botBetMultiplier, 1))
        const wanted = fixed > 0 ? fixed : Math.max(1, Math.floor(amount * ratio))
        const target = clamp(wanted, minBet, maxBet)
        const affordable = Math.min(target, botBalance())
        if (affordable >= minBet) {
          const botDebit = store.placeBet(BOT_PLATFORM, BOT_USER_ID, affordable)
          if (botDebit.ok) state.botBet = affordable
        }
        api.log.info(`[horserace] ${botLabel} 下注 ${state.botBet} 金，余额 ${botBalance()} 金`)
      }

      try {
        state.npcs = assignVirtualPlayers(
          state.horses,
          state.userSlot,
          state.botSlot,
          Math.random,
          [msg.nickname, userId],
        )
      } catch (err) {
        store.credit(platform, userId, amount)
        STATES.delete(chatId)
        api.log.error(`[horserace] 虚拟玩家分配失败: ${err?.message ?? err}`)
        send(chatId, '赛前分配失败，下注已退还。')
        return true
      }
      api.log.info(`[horserace] 虚拟玩家：${state.npcs.map((npc) => `${npc.slot}=${npc.name}`).join(', ')}`)

      state.race = createRace({
        chatKey: chatId,
        horses: state.horses,
        userSlot: state.userSlot,
        botSlot: state.botSlot,
        npcs: state.npcs,
        bet: amount,
        bettor: state.bettor,
        botLabel: state.botLabel,
        config: engineConfig(s),
      })
      state.phase = 'racing'

      // 赛马进程跑在本地：一次性把整场比赛（最多 12 回合）算完并留存每一回合播报，
      // 之后 Bot 只负责按顺序把已生成的播报发送给用户。
      try {
        simulateRace(state, s)
      } catch (err) {
        store.credit(platform, userId, amount)
        STATES.delete(chatId)
        api.log.error(`[horserace] 本地赛程生成失败: ${err?.stack ?? err}`)
        send(chatId, '赛程生成失败，下注已退还。')
        return true
      }

      const lineup = state.horses.map((item) => `${item.slot} 号「${item.name}」— ${ownerLabel(state.race, item)}`).join('\n')
      const lines = [`🏁 开赛！你押 ${amount} 金在 ${state.userSlot} 号「${horse.name}」`, lineup]
      if (s.botLineEnabled !== false) {
        lines.push(`${botLabel}：${formatBotLine(state.botSlot, botHorse.name, s.botLine)}`)
      }
      lines.push(state.botBet > 0
        ? `${botLabel}跟注 ${state.botBet} 金，当前余额 ${botBalance()} 金。`
        : `${botLabel}余额不足，本局未下注（仍参与赛马）。`)
      state.quickMode = s.quickMode !== false
      if (state.quickMode) {
        lines.push('⚡ 快速模式：开赛后只播报赛果。')
        send(chatId, lines.join('\n'))
        scheduleResult(state, s)
      } else {
        lines.push(`赛果已在本地生成（共 ${state.rounds.length} 回合），Bot 将依次播报直到比赛结束。`)
        send(chatId, lines.join('\n'))
        scheduleNext(state, s, [], '首条播报')
      }
      return true
    }

    /** 本地一次性跑完整场比赛，缓存全部回合播报与结果；不再依赖定时器推进赛程。 */
    function simulateRace(state, s) {
      const compact = s.compactMode !== false
      const rounds = []
      let guard = 0
      while (!state.race.ended && guard++ < 12) {
        const step = advanceRound(state.race)
        for (const report of step.reports) {
          api.log.info(`[horserace] 本地预生成 R${step.round} ${report.owner}/${report.name}: ${report.text}`)
        }
        rounds.push({
          round: step.round,
          sprint: step.sprint,
          reports: step.reports,
          text: formatRoundReport(state.race, step.round, step.sprint, step.reports, compact),
        })
        if (step.ended) break
      }
      state.rounds = rounds
      state.roundIndex = 0
      state.result = finalizeRace(state.race)
      api.log.info(`[horserace] 本地赛程完成：${rounds.length} 回合，共 ${state.result.rounds} 回合`)
    }

    function nextDelay(s, reports) {
      // 配置单位是秒；必须先在同一单位下比较上下限，再统一换算成毫秒。
      // 旧写法把已乘 1000 的 min 与秒值比较，导致间隔变成数百万毫秒（数小时）。
      const minSec = Math.min(120, Math.max(1, num(s.roundIntervalMin, 8)))
      const maxSec = Math.min(120, Math.max(minSec, num(s.roundIntervalMax, 10)))
      let delay = (minSec + Math.random() * (maxSec - minSec)) * 1000
      const long = reports.some((report) => report.kind === 'death' || report.kind === 'finish' || String(report.text).length > 40)
      if (long) delay += Math.max(0, num(s.longEventExtra, 2)) * 1000
      return delay
    }

    function scheduleNext(state, s, reports = [], label = '下一条播报') {
      cancelTimer(state)
      const delay = nextDelay(s, reports)
      api.log.info(`[horserace] 调度${label}：${Math.round(delay)}ms 后发送（播报进度 ${state.roundIndex}/${state.rounds.length}）`)
      state.timerOff = api.later(delay, () => {
        api.log.info(`[horserace] ${label}定时器已触发（播报进度 ${state.roundIndex}/${state.rounds.length}）`)
        if (disposed || STATES.get(state.chatId) !== state || state.phase !== 'racing') return
        state.timerOff = null
        tick(state)
      })
    }

    /** 快速模式：开赛消息已经发过，只再安排一次赛果播报。 */
    function scheduleResult(state, s) {
      cancelTimer(state)
      api.log.info('[horserace] 快速模式：跳过中间回合，1 秒后播报赛果')
      state.timerOff = api.later(1000, () => {
        if (disposed || STATES.get(state.chatId) !== state || state.phase !== 'racing') return
        state.timerOff = null
        finish(state, currentSettings())
      })
    }

    function tick(state) {
      const s = currentSettings()
      const item = state.rounds?.[state.roundIndex]
      if (!item) {
        finish(state, s)
        return
      }
      for (const report of item.reports) {
        api.log.info(`[horserace] 发送 R${item.round} ${report.owner}/${report.name}: ${report.text}`)
      }
      send(state.chatId, item.text)
      state.roundIndex += 1

      if (state.roundIndex >= state.rounds.length) {
        finish(state, s)
        return
      }
      scheduleNext(state, s, item.reports, `第 ${state.roundIndex + 1} 回合播报`)
    }

    function finish(state, s) {
      try {
        const removed = cleanupBroadcastArtifacts(api.dataDir())
        if (removed > 0) api.log.info(`[horserace] 已清理上一局残留播报文件 ${removed} 个`)
      } catch (err) {
        api.log.error(`[horserace] 清理播报文件失败: ${err?.message ?? err}`)
      }
      const result = state.result ?? finalizeRace(state.race)
      const botLabel = state.botLabel || botName(s)
      const rankRewards = {
        1: num(s.rank1Multiplier, 2.5),
        2: num(s.rank2Multiplier, 1.8),
        3: num(s.rank3Multiplier, 1.2),
        4: 0,
        5: 0,
      }
      const verdict = settle({
        resultMode: String(s.resultMode ?? 'duel'),
        userRank: result.userRank,
        botRank: result.botRank,
        bet: state.bet,
        winMultiplier: num(s.winMultiplier, 2),
        drawRefund: s.drawRefund !== false,
        rankRewards,
        botLabel,
      })

      if (verdict.payout > 0) store.credit(state.bettor.platform, state.bettor.userId, verdict.payout)
      const balance = store.getBalance(state.bettor.platform, state.bettor.userId)

      // 鱼鱼作为玩家单独结算：交换主客名次即可复用同一套规则。
      const botVerdict = settle({
        resultMode: String(s.resultMode ?? 'duel'),
        userRank: result.botRank,
        botRank: result.userRank,
        bet: state.botBet,
        winMultiplier: num(s.winMultiplier, 2),
        drawRefund: s.drawRefund !== false,
        rankRewards,
        botLabel: '对手',
      })
      if (state.botBet > 0 && botVerdict.payout > 0) {
        store.credit(BOT_PLATFORM, BOT_USER_ID, botVerdict.payout)
      }
      const botBalanceNow = botBalance()
      STATES.delete(state.chatId)

      const table = [...state.horses].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || a.slot - b.slot).map((horse) => {
        const rankText = horse.rank == null ? '离场' : `第 ${horse.rank} 名`
        return `${rankText} ｜ ${horse.slot} 号「${horse.name}」｜ ${ownerLabel(state.race, horse)}${horse.status === 'dead' ? '（离场）' : ''}`
      }).join('\n')

      const label = verdict.outcome === 'win' ? '🎉 你赢了' : verdict.outcome === 'draw' ? '🤝 平局' : `💸 ${botLabel} 获胜`
      const change = verdict.net > 0 ? `+${verdict.net}` : String(verdict.net)
      send(state.chatId, [
        `🏁 比赛结束（共 ${result.rounds} 回合）`,
        table,
        `你的马：${result.userRank == null ? '离场' : `第 ${result.userRank} 名`}；${botLabel} 的马：${result.botRank == null ? '离场' : `第 ${result.botRank} 名`}`,
        `${label}｜${verdict.reason}`,
        `下注 ${state.bet} 金，返还 ${verdict.payout} 金，净变化 ${change} 金；当前余额 ${balance} 金。`,
        `${botLabel}作为玩家：下注 ${state.botBet} 金，返还 ${botVerdict.payout} 金，净变化 ${botVerdict.net > 0 ? '+' : ''}${botVerdict.net} 金；当前余额 ${botBalanceNow} 金。`,
      ].join('\n'))
    }

    function showStatus(chatId) {
      const state = STATES.get(chatId)
      if (!state) {
        send(chatId, '当前没有进行中的比赛，发送「赛马」开始一局。')
        return
      }
      if (state.phase === 'preparing') {
        const seconds = Math.max(0, Math.ceil((state.deadlineAt - Date.now()) / 1000))
        send(chatId, `准备阶段：${horseList(state)}\n等待 ${state.nickname} 下注，剩余约 ${seconds} 秒。`)
        return
      }
      const race = state.race
      const lines = state.horses.map((horse) => {
        const progress = horse.status === 'dead'
          ? '离场'
          : `${Math.min(100, Math.round((horse.progress / race.config.trackLength) * 100))}%`
        return `${horse.slot} 号「${horse.name}」｜ ${progress} ｜ ${ownerLabel(race, horse)}`
      })
      lines.push(`${state.botLabel || botName()}：押 ${state.botBet} 金，当前余额 ${botBalance()} 金`)
      const total = state.rounds?.length ?? 0
      const sent = state.roundIndex ?? 0
      const progress = state.quickMode
        ? '快速模式：只播报开赛与赛果，赛果将在开赛后播报'
        : `播报中·第 ${Math.min(sent + 1, total)}/${total} 条（赛果已在本地生成，Bot 依次发送）`
      send(chatId, `${progress}\n${lines.join('\n')}`)
    }

    function showBalance(msg, chatId, userId) {
      const balance = store.getBalance(platformOf(chatId), userId)
      const s = currentSettings()
      const tip = balance < num(s.reliefThreshold, 100) ? '；余额不足，可发送「救助金」领取补助。' : ''
      send(chatId, `当前余额：${balance} 金${tip}`)
    }

    function claimReliefFor(chatId, platform, userId, who) {
      const s = currentSettings()
      const threshold = num(s.reliefThreshold, 100)
      const amount = Math.max(1, Math.trunc(num(s.reliefAmount, 300)))
      const balance = store.getBalance(platform, userId)
      if (balance >= threshold) {
        send(chatId, `${who}余额 ${balance} 金，达到 ${threshold} 金门槛，不能领取救助金。`)
        return
      }
      const dateKey = beijingDateKey()
      const result = store.claimRelief(platform, userId, amount, dateKey)
      if (!result.ok) {
        send(chatId, `${who}今天已经领过救助金了，北京时间明天再来。`)
        return
      }
      send(chatId, `${who}救助金 +${amount} 金领取成功，当前余额 ${result.balance} 金（每日一次，按北京时间）。`)
    }

    function claimRelief(msg, chatId, userId) {
      claimReliefFor(chatId, platformOf(chatId), userId, '')
    }

    function botRelief(chatId) {
      claimReliefFor(chatId, BOT_PLATFORM, BOT_USER_ID, `${botName()}：`)
    }

    function showBotBalance(chatId) {
      const label = botName()
      send(chatId, `${label}当前余额：${botBalance()} 金；可发送「${label}救助金」领取每日补助。`)
    }

    function resetRace(msg, chatId, userId) {
      const state = STATES.get(chatId)
      if (!state) {
        send(chatId, '当前没有可重置的展示。')
        return
      }
      if (state.phase === 'racing') {
        send(chatId, '比赛进行中，不能重置；本局结束会自动回到空闲。')
        return
      }
      if (state.userId !== userId) {
        send(chatId, '只能由发起展示的用户取消。')
        return
      }
      cancelTimer(state)
      STATES.delete(chatId)
      send(chatId, '已取消本局展示，未扣款。')
    }

    async function route(msg) {
      if (disposed || !msg || typeof msg.text !== 'string') return false
      const chatId = msg.chatId
      if (!chatId) return false
      const userId = String(msg.userId ?? '')
      const body = normalizeCommand(msg.text)
      if (!body) return false

      if (body === '赛马状态') { showStatus(chatId); return true }
      if (body === '余额' || body === '赛马余额') { showBalance(msg, chatId, userId); return true }
      if (body === '救助金') { claimRelief(msg, chatId, userId); return true }
      const botLabel = botName()
      if (body === `${botLabel}余额` || body === '鱼鱼余额' || body === 'Bot余额') { showBotBalance(chatId); return true }
      if (body === `${botLabel}救助金` || body === '鱼鱼救助金' || body === 'Bot救助金') { botRelief(chatId); return true }
      if (body === '赛马重置') { resetRace(msg, chatId, userId); return true }
      if (body === '赛马' || body === '赛马开始') { startRace(msg, chatId, userId); return true }
      if (body.startsWith('押')) return placeBet(msg, chatId, userId, body)
      return false
    }

    const offMessage = api.on('message', async (msg) => {
      try {
        return await route(msg)
      } catch (err) {
        api.log.error(`[horserace] 消息处理异常: ${err?.stack ?? err}`)
        return false
      }
    })
    cleanups.push(offMessage)

    api.onDispose(() => {
      disposed = true
      for (const off of cleanups.splice(0)) {
        try { off() } catch { /* 已移除 */ }
      }
      for (const state of STATES.values()) cancelTimer(state)
      STATES.clear()
      try { store.close() } catch { /* 已关闭 */ }
      api.log.info('[horserace] 已清理定时器、监听与比赛状态')
    })

  return { store }
  },
}

// 旧版本曾把每回合播报写成临时文件；现在播报全部在内存里完成。
// 这里在每局结束时顺手清掉可能残留的播报文件，避免下一局误读旧内容。
const BROADCAST_ARTIFACT = /^(?:horserace[-_]?)?(?:broadcast|播报|race[-_]?round|round[-_]?report)(?:[-_].*)?\.(?:txt|json|tmp|log|md)$/i
const ROUND_ARTIFACT = /^(?:r\d+|round[-_]?\d+)\.(?:txt|json|tmp|log|md)$/i
const BROADCAST_DIRS = ['broadcasts', '播报', 'horserace-broadcasts']

/** 删除数据目录里残留的播报文件，返回删除数量；不会影响金币数据库等其它文件。 */
export function cleanupBroadcastArtifacts(dir) {
  if (!dir || !existsSync(dir)) return 0
  let removed = 0
  const folders = [dir, ...BROADCAST_DIRS.map((name) => join(dir, name)).filter((path) => existsSync(path))]
  for (const folder of folders) {
    let entries = []
    try { entries = readdirSync(folder, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!BROADCAST_ARTIFACT.test(entry.name) && !ROUND_ARTIFACT.test(entry.name)) continue
      try { unlinkSync(join(folder, entry.name)); removed += 1 } catch { /* 文件可能已被清理 */ }
    }
    if (folder !== dir) {
      try { if (readdirSync(folder).length === 0) rmdirSync(folder) } catch { /* 目录非空或已移除 */ }
    }
  }
  return removed
}

export default horserace

/* ---- AuraBot API 3 入口（命名导出，供宿主加载）---- */
export const name = 'horserace'
export const version = '1.0.0'
export const description = '五马赛马：你 vs 鱼鱼（Bot 玩家）+ 3 位虚拟玩家，赛程本地一次性生成（≤12 回合）；默认快速模式只播报开赛与赛果。'
export const usage = [
  '发送「赛马」开始展示，90 秒内发送「押1」或「押3 200」认领并下注。',
  '鱼鱼（Bot）也会以自己的金币账户跟注，选一匹剩余马；另外三匹分给虚拟玩家。',
  '下注后比赛在本地一次性算完（最多 12 回合）；快速模式默认开启，只播报开赛与赛果。关闭「快速模式」后按回合间隔依次发送每轮播报。',
  '其它指令：赛马状态、余额、鱼鱼余额、救助金、鱼鱼救助金（均每日一次）、赛马重置。',
].join('\n')

function buildConfigSchema() {
  const fields = {}
  for (const item of SETTINGS) {
    let field
    if (item.type === 'switch') {
      field = Schema.boolean().default(DEFAULTS[item.key] === true)
    } else if (item.type === 'number') {
      field = Schema.number().default(DEFAULTS[item.key])
      if (item.min != null) field = field.min(item.min)
      if (item.max != null) field = field.max(item.max)
    } else if (item.type === 'select') {
      field = Schema.union(item.options.map((option) => option.value)).default(DEFAULTS[item.key])
    } else {
      field = Schema.string().default(String(DEFAULTS[item.key] ?? ''))
    }
    field = field.title(item.label)
    if (item.hint) field = field.description(item.hint)
    fields[item.key] = field
  }
  return Schema.object(fields)
}

export const config = buildConfigSchema()

/** 把 API 3 的 ctx 适配成 setup(api) 所期望的模块 API。 */
export function apply(ctx, pluginConfig = {}) {
  const sessions = new Map() // chatId -> session
  const keyOf = (session) => `${session.platform || 'unknown'}:${session.channelId}`

  const api = {
    dataDir: () => ctx.dataDir(),
    log: {
      info: (...args) => ctx.logger.info(...args),
      error: (...args) => ctx.logger.error(...args),
    },
    settings: () => ({ ...DEFAULTS, ...pluginConfig, ...(ctx.config || {}) }),
    saveSettings(patch) {
      if (typeof ctx.updateConfig === 'function') return ctx.updateConfig(patch)
      if (typeof ctx.setConfig === 'function') return ctx.setConfig(patch)
      throw new Error('宿主不支持保存模块设置')
    },
    sendText(chatId, text) {
      const entry = sessions.get(chatId)
      if (entry?.session?.send) return entry.session.send(text)
      const bot = entry?.target ? ctx.bots.get(entry.target.botId, entry.target.platform) : ctx.bots[0]
      if (bot && entry?.target) return bot.sendMessage(entry.target.id, text)
      return Promise.resolve()
    },
    later(ms, fn) {
      const delay = Math.max(1, Number(ms) || 1)
      let done = false
      const run = () => {
        if (done) return
        done = true
        try {
          fn()
        } catch (err) {
          ctx.logger.error(`[horserace] 定时任务回调异常: ${err?.stack ?? err}`)
        }
      }
      // 主路径走宿主 ctx 定时器；同时挂一个不阻塞事件循环的本地兜底，
      // 防止宿主定时调度异常时比赛卡住。done 保证回调只执行一次。
      const offCtx = ctx.setTimeout(run, delay)
      const fallback = setTimeout(() => {
        if (!done) ctx.logger.warn(`[horserace] 宿主定时器未触发，使用本地兜底定时器`)
        run()
      }, delay + 200)
      fallback.unref?.()
      return () => {
        done = true
        try { offCtx?.() } catch { /* 已取消 */ }
        clearTimeout(fallback)
      }
    },
    on(event, fn) {
      if (event !== 'message') return () => {}
      return ctx.middleware(async (session, next) => {
        if (typeof session.content !== 'string') return next()
        const chatId = keyOf(session)
        sessions.set(chatId, { session, target: session.target })
        const handled = await fn({
          text: session.content,
          chatId,
          userId: session.userId,
          nickname: session.userName || session.author?.name || session.userId,
        })
        return handled === true ? { handled: true, by: 'middleware' } : next()
      }, { name: 'horserace/commands' })
    },
    onDispose(fn) {
      return ctx.on('dispose', () => {
        sessions.clear()
        fn()
      })
    },
  }

  return horserace.setup(api)
}
