// 赛前认领：生成 5 匹马、Bot 从剩余 4 匹中选 1 匹、剩余 3 匹分配给虚拟玩家。
// 本文件只决定「谁认领哪匹马」，绝不改动比赛引擎的概率或马匹初始进度。

export const HORSE_NAMES = [
  '闪电', '赤兔', '追风', '乌骓', '踏雪', '飞燕', '烈焰', '疾风',
  '黑翼', '流星', '白骏', '奔雷', '云骢', '紫燕', '绝影', '的卢',
  '风驰', '逐日', '惊鸿', '踏云',
]

export const NPC_NAMES = [
  '小明', '小红', '阿强', '老王', '小李', '阿珍', '大壮', '小美',
  '阿飞', '张三', '李四', '阿宝', '小芳', '老赵', '阿明', '小虎',
  '阿兰', '小宇', '大刘', '阿伟',
]

function shuffle(items, rng) {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function pickUnique(pool, count, rng, exclude = new Set()) {
  const candidates = shuffle(pool.filter((item) => !exclude.has(item)), rng)
  if (candidates.length < count) {
    throw new Error(`名称池不足：需要 ${count} 个不重复的名称`)
  }
  return candidates.slice(0, count)
}

/** 生成 5 匹马：马位固定 1～5，马名从池中不重复抽取，进度归零。 */
export function generateHorses(rng = Math.random) {
  const names = pickUnique(HORSE_NAMES, 5, rng)
  return names.map((name, index) => ({
    slot: index + 1,
    name,
    owner: null,
    progress: 0,
    status: 'running',
    finishRound: null,
    rank: null,
    effects: [],
  }))
}

/**
 * Bot 从剩余 4 匹中选 1 匹。策略只影响选谁，不影响比赛引擎。
 * random（默认）/ first / last / avoid_user_neighbor。
 */
export function chooseBotHorse(horses, userSlot, strategy = 'random', rng = Math.random) {
  const remaining = horses.filter((horse) => horse.slot !== userSlot && horse.status === 'running')
  if (!remaining.length) return null

  let chosen
  if (strategy === 'first') {
    chosen = [...remaining].sort((a, b) => a.slot - b.slot)[0]
  } else if (strategy === 'last') {
    chosen = [...remaining].sort((a, b) => b.slot - a.slot)[0]
  } else if (strategy === 'avoid_user_neighbor') {
    const safe = remaining.filter((horse) => Math.abs(horse.slot - userSlot) !== 1)
    const pool = safe.length ? safe : remaining
    chosen = pool[Math.floor(rng() * pool.length)]
  } else {
    chosen = remaining[Math.floor(rng() * remaining.length)]
  }
  return chosen ?? null
}

/**
 * 剩余 3 匹马随机洗牌后，与随机抽取的 3 个虚拟玩家名一一对应。
 * 虚拟玩家名互不相同，并排除马名、用户昵称等外部名称。
 */
export function assignVirtualPlayers(horses, userSlot, botSlot, rng = Math.random, extraExcludes = []) {
  const remaining = horses.filter((horse) => (
    horse.slot !== userSlot && horse.slot !== botSlot && horse.status === 'running'
  ))
  const exclude = new Set([
    ...horses.map((horse) => horse.name),
    ...extraExcludes.filter(Boolean).map((name) => String(name)),
  ])
  const names = pickUnique(NPC_NAMES, 3, rng, exclude)
  const slots = shuffle(remaining.map((horse) => horse.slot), rng)
  if (slots.length !== 3) {
    throw new Error(`虚拟玩家分配需要 3 匹剩余马，实际得到 ${slots.length} 匹`)
  }
  return slots.map((slot, index) => ({ slot, name: names[index] }))
}

/** Bot 台词模板：支持 {slot} 与 {name} 占位符。 */
export function formatBotLine(slot, name, template) {
  const fallback = '我选 {slot} 号「{name}」，赛场上见。'
  return String(template ?? fallback)
    .replaceAll('{slot}', String(slot))
    .replaceAll('{name}', String(name))
}
