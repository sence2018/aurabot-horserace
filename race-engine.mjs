// 五马赛马随机事件引擎：逐回合推进、并列名次、提前结束、最终名次计算。
// 行为蓝本：FlandreSatori/astrbot_plugin_horserace（MIT）。文案见 events.json（本项目原创）。

import { readFileSync } from 'node:fs'

export const DEFAULT_ENGINE_CONFIG = {
  trackLength: 20,        // 终点线（与参考实现 setting_track_length 一致）
  baseStepMin: 1,         // 每回合基础前进下限（参考 base_move_min）
  baseStepMax: 3,         // 每回合基础前进上限（参考 base_move_max）
  sprintAfter: 12,        // 前 12 回合可触发普通事件；之后进入冲刺阶段
  sprintStepBonus: 0,     // 冲刺阶段不额外加速，但基础前进至少 +1
  eventRate: 0.15,        // 每匹有效马每回合触发事件的概率（参考 event_rate=150‰）
  strongKeepChance: 0.05, // 强事件保持原强度的概率（参考 rare_percent=5，其余 95% 轻量）
  deathKeepChance: 0.85,  // 死亡事件保持死亡效果的概率（参考 death_percent=85）
  maxRounds: 60,          // 安全上限，防止无限回合
}

export function loadEventPool() {
  const raw = readFileSync(new URL('./events.json', import.meta.url), 'utf8')
  return JSON.parse(raw)
}

function findEvent(pool, id) {
  return (pool.events ?? []).find((event) => event.id === id) ?? null
}

function randomInt(rng, min, max) {
  const lo = Math.ceil(Number(min) || 0)
  const hi = Math.max(lo, Math.ceil(Number(max) || lo))
  return lo + Math.floor(rng() * (hi - lo + 1))
}

function weightedPick(pool, rng) {
  const events = pool.events ?? []
  if (!events.length) return null
  const total = events.reduce((sum, event) => sum + Math.max(0, Number(event.weight) || 0), 0)
  if (total <= 0) return events[Math.floor(rng() * events.length)]
  let roll = rng() * total
  for (const event of events) {
    roll -= Math.max(0, Number(event.weight) || 0)
    if (roll < 0) return event
  }
  return events[events.length - 1]
}

function fill(text, values) {
  return String(text ?? '').replace(/\{(\w+)\}/g, (match, key) => (
    Object.hasOwn(values, key) ? String(values[key]) : match
  ))
}

export function createRace({
  chatKey,
  horses,
  userSlot,
  botSlot,
  npcs = [],
  bet = 0,
  bettor = null,
  botLabel = '鱼鱼',
  config = {},
  rng = Math.random,
  events = null,
} = {}) {
  return {
    chatKey,
    horses,
    userSlot,
    botSlot,
    npcs,
    bet,
    bettor,
    botLabel: String(botLabel || '鱼鱼'),
    round: 0,
    ended: false,
    rng,
    events: events ?? loadEventPool(),
    config: { ...DEFAULT_ENGINE_CONFIG, ...config },
    delayed: [],
  }
}

/** 某匹马当前的认领者展示名。 */
export function ownerLabel(state, horse) {
  if (horse.slot === state.userSlot) return '你'
  if (horse.slot === state.botSlot) return state.botLabel || '鱼鱼'
  const npc = state.npcs.find((entry) => entry.slot === horse.slot)
  return npc ? npc.name : `${horse.slot} 号马`
}

function applyEvent(state, horse, event, reports, depth = 0) {
  if (!event || depth > 2 || horse.status !== 'running') return { stall: false }
  const cfg = state.config
  const rng = state.rng
  const kind = event.kind
  const values = { name: horse.name }

  if (kind === 'forward' || kind === 'backward' || kind === 'boost' || kind === 'slow') {
    // 参考实现的 soften()：强事件仅 5% 保持原强度，其余按轻量效果（下限）结算。
    const full = randomInt(rng, event.min, event.max)
    const keepFull = event.strong && rng() < cfg.strongKeepChance
    const delta = event.strong
      ? (keepFull ? Math.ceil(Number(event.max) || full) : Math.max(1, Math.ceil(Number(event.min) || 1)))
      : full
    values.delta = delta
    if (kind === 'forward') horse.progress += delta
    if (kind === 'backward') horse.progress -= delta
    if (kind === 'boost' || kind === 'slow') {
      const rounds = Math.max(1, Math.trunc(Number(event.rounds) || 1))
      horse.effects.push({ kind, strength: delta, rounds, initialRounds: rounds })
      values.rounds = rounds
    }
  } else if (kind === 'stall') {
    values.delta = 0
  } else if (kind === 'death') {
    if (rng() < cfg.deathKeepChance) {
      horse.status = 'dead'
      horse.progress = Math.max(0, horse.progress - randomInt(rng, 2, 5))
    } else {
      // 15% 概率降级为轻量后退（move=-1），而不是直接离场
      horse.progress -= 1
      values.delta = 1
      values.name = horse.name
    }
  } else if (kind === 'swap') {
    const others = state.horses.filter((other) => other !== horse && other.status === 'running')
    if (others.length) {
      const other = others[Math.floor(rng() * others.length)]
      const tmp = horse.progress
      horse.progress = other.progress
      other.progress = tmp
      values.other = other.name
    } else {
      values.other = '赛道'
    }
  } else if (kind === 'delay') {
    const after = Math.max(1, Math.trunc(Number(event.after) || 1))
    state.delayed.push({ round: state.round + after, slot: horse.slot, eventId: event.event })
    values.after = after
  }

  horse.progress = Math.max(0, horse.progress)
  reports.push({
    slot: horse.slot,
    owner: ownerLabel(state, horse),
    name: horse.name,
    kind,
    text: fill(event.text, values),
  })
  return { stall: kind === 'stall' || horse.status === 'dead' }
}

/** 推进一个回合，返回本回合的事件播报与是否结束。 */
export function advanceRound(state) {
  if (state.ended) return { round: state.round, sprint: false, reports: [], ended: true }
  const cfg = state.config
  const rng = state.rng
  state.round += 1
  const round = state.round
  const sprint = round > cfg.sprintAfter
  const reports = []

  const due = state.delayed.filter((entry) => entry.round <= round)
  state.delayed = state.delayed.filter((entry) => entry.round > round)
  for (const entry of due) {
    const horse = state.horses.find((item) => item.slot === entry.slot)
    const event = findEvent(state.events, entry.eventId)
    if (horse && horse.status === 'running' && event) applyEvent(state, horse, event, reports, 1)
  }

  for (const horse of state.horses) {
    if (horse.status !== 'running') continue

    let delta = randomInt(rng, cfg.baseStepMin, cfg.baseStepMax)
    if (sprint) delta += Math.trunc(Number(cfg.sprintStepBonus) || 0)

    const kept = []
    for (const effect of horse.effects) {
      let strength = effect.strength
      if (effect.rounds < effect.initialRounds && rng() >= cfg.strongKeepChance) {
        strength = Math.max(1, Math.floor(strength / 2))
      }
      delta += effect.kind === 'slow' ? -strength : strength
      effect.strength = strength
      effect.rounds -= 1
      if (effect.rounds > 0) kept.push(effect)
    }
    horse.effects = kept

    let stall = false
    if (!sprint && rng() < cfg.eventRate) {
      const event = weightedPick(state.events, rng)
      if (event) stall = applyEvent(state, horse, event, reports).stall
    }

    if (!stall && horse.status === 'running') {
      horse.progress += delta
    }
    horse.progress = Math.max(0, Math.min(cfg.trackLength, horse.progress))

    if (horse.status === 'running' && horse.progress >= cfg.trackLength) {
      horse.status = 'finished'
      horse.finishRound = round
      reports.push({
        slot: horse.slot,
        owner: ownerLabel(state, horse),
        name: horse.name,
        kind: 'finish',
        text: `${ownerLabel(state, horse)}的「${horse.name}」冲过终点线！`,
      })
    }
  }

  const running = state.horses.filter((horse) => horse.status === 'running')
  if (running.length <= 1 || round >= cfg.maxRounds) state.ended = true

  return { round, sprint, reports, ended: state.ended }
}

/**
 * 按冲线回合计算并列名次：同回合冲线者并列，并占用多个名次位。
 * 未冲线者按进度排在完成者之后；死亡/离场者不获得名次（rank = null）。
 */
export function assignRanks(horses) {
  const finished = horses
    .filter((horse) => horse.status === 'finished')
    .sort((a, b) => a.finishRound - b.finishRound || b.progress - a.progress)
  const running = horses
    .filter((horse) => horse.status === 'running')
    .sort((a, b) => b.progress - a.progress)
  const ordered = [...finished, ...running]

  ordered.forEach((horse, index) => {
    if (index === 0) {
      horse.rank = 1
      return
    }
    const previous = ordered[index - 1]
    const tied = horse.status === previous.status && (
      horse.status === 'finished'
        ? horse.finishRound === previous.finishRound
        : horse.progress === previous.progress
    )
    horse.rank = tied ? previous.rank : index + 1
  })
  for (const horse of horses) {
    if (horse.status === 'dead') horse.rank = null
  }
  return ordered
}

export function finalizeRace(state) {
  state.ended = true
  const ordered = assignRanks(state.horses)
  const userHorse = state.horses.find((horse) => horse.slot === state.userSlot)
  const botHorse = state.horses.find((horse) => horse.slot === state.botSlot)
  return {
    rounds: state.round,
    order: ordered,
    userRank: userHorse?.rank ?? null,
    botRank: botHorse?.rank ?? null,
    userDead: userHorse?.status === 'dead',
    botDead: botHorse?.status === 'dead',
  }
}

/** 单回合的文字播报，compactMode 为 true 时合并为一个短段落。 */
export function formatRoundReport(state, round, sprint, reports, compactMode = true) {
  const header = `【第 ${round} 回合${sprint ? '·冲刺' : ''}】`
  const lines = reports.map((report) => `${report.owner}的「${report.name}」：${report.text}`)
  const progress = state.horses
    .map((horse) => {
      const percent = Math.round((horse.progress / state.config.trackLength) * 100)
      return `${horse.slot}号${horse.status === 'dead' ? '✗' : `${Math.min(100, percent)}%`}`
    })
    .join(' ')
  if (compactMode) return `${header} ${lines.join(' ')} ｜ ${progress}`
  return [header, ...lines, `进度：${progress}`].join('\n')
}
