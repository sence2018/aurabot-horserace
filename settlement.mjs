// 名次判定与金币结算。默认 duel：用户马 vs 鱼鱼（Bot）马比较名次。

export const DEFAULT_RANK_REWARDS = { 1: 2.5, 2: 1.8, 3: 1.2, 4: 0, 5: 0 }

function payoutFor(outcome, bet, winMultiplier, drawRefund, reason) {
  const payout = outcome === 'win'
    ? Math.floor(bet * winMultiplier)
    : outcome === 'draw' && drawRefund ? bet : 0
  return { outcome, payout, net: payout - bet, reason }
}

/**
 * resultMode:
 *   duel        用户马与鱼鱼（Bot）马比名次（默认）
 *   champion    只看冠军；并列第一按平局退还本金
 *   rank_reward 只按传入的用户马名次发奖，不比较对手；鱼鱼单独结算时把自己的名次传入即可
 * rank 为 null 表示死亡/离场，没有有效名次。
 */
export function settle({
  resultMode = 'duel',
  userRank = null,
  botRank = null,
  bet = 0,
  winMultiplier = 2,
  drawRefund = true,
  rankRewards = DEFAULT_RANK_REWARDS,
  botLabel = '鱼鱼',
} = {}) {
  const multiplier = Number.isFinite(Number(winMultiplier)) ? Number(winMultiplier) : 2
  const refund = drawRefund !== false
  const amount = Math.max(0, Math.trunc(bet))

  if (resultMode === 'rank_reward') {
    const rewards = rankRewards && typeof rankRewards === 'object' ? rankRewards : DEFAULT_RANK_REWARDS
    const factor = Number(rewards[userRank] ?? 0)
    const payout = Math.floor(amount * factor)
    return {
      outcome: payout > 0 ? 'win' : 'lose',
      payout,
      net: payout - amount,
      reason: userRank == null ? '你的马离场，无奖励' : `第 ${userRank} 名 ×${factor}`,
    }
  }

  if (resultMode === 'champion') {
    if (userRank === 1 && botRank === 1) return payoutFor('draw', amount, multiplier, refund, '并列冠军')
    if (userRank === 1) return payoutFor('win', amount, multiplier, refund, '你的马夺冠')
    if (botRank === 1) return payoutFor('lose', amount, multiplier, refund, `${botLabel} 的马夺冠`)
    return payoutFor('lose', amount, multiplier, refund, '冠军属于虚拟玩家')
  }

  // 默认 duel
  if (userRank == null && botRank == null) return payoutFor('draw', amount, multiplier, refund, '两匹马都离场')
  if (userRank == null) return payoutFor('lose', amount, multiplier, refund, '你的马离场')
  if (botRank == null) return payoutFor('win', amount, multiplier, refund, `${botLabel} 的马离场`)
  if (userRank < botRank) return payoutFor('win', amount, multiplier, refund, `你第 ${userRank} 名，${botLabel} 第 ${botRank} 名`)
  if (userRank > botRank) return payoutFor('lose', amount, multiplier, refund, `你第 ${userRank} 名，${botLabel} 第 ${botRank} 名`)
  return payoutFor('draw', amount, multiplier, refund, `并列第 ${userRank} 名`)
}
