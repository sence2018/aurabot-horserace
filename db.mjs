// 用户金币与救助金的 SQLite 持久化。
// 优先使用 better-sqlite3；未安装时回退到 Node 22+ 内置的 node:sqlite（DatabaseSync），
// 两者 API 兼容（prepare().get/run、exec、close），便于在没有原生依赖的环境里测试。

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  platform TEXT NOT NULL,
  user_id TEXT NOT NULL,
  balance INTEGER NOT NULL DEFAULT 1000,
  last_relief_date TEXT,
  PRIMARY KEY (platform, user_id)
);
`

/** 北京时间（UTC+8）自然日，格式 YYYY-MM-DD。 */
export function beijingDateKey(at = Date.now()) {
  return new Date(at + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

async function openDriver(file) {
  try {
    const mod = await import('better-sqlite3')
    const Candidate = mod.default ?? mod.BetterSqlite3
    const db = new Candidate(file)
    return { name: 'better-sqlite3', db }
  } catch {
    const { DatabaseSync } = await import('node:sqlite')
    return { name: 'node:sqlite', db: new DatabaseSync(file) }
  }
}

/**
 * 打开（或创建）金币数据库，返回一组同步操作。
 * Bot 与虚拟玩家没有金币账户，读写都以 (platform, userId) 为键。
 */
export async function createStore(file) {
  const { name, db } = await openDriver(file)
  db.exec(SCHEMA)

  const findUser = db.prepare(
    'SELECT balance, last_relief_date AS lastReliefDate FROM users WHERE platform = ? AND user_id = ?',
  )
  const insertUser = db.prepare(
    'INSERT INTO users (platform, user_id, balance, last_relief_date) VALUES (?, ?, 1000, NULL) ON CONFLICT(platform, user_id) DO NOTHING',
  )
  const withdraw = db.prepare(
    'UPDATE users SET balance = balance - ? WHERE platform = ? AND user_id = ? AND balance >= ?',
  )
  const deposit = db.prepare(
    'UPDATE users SET balance = balance + ? WHERE platform = ? AND user_id = ?',
  )
  const claim = db.prepare(
    'UPDATE users SET balance = balance + ?, last_relief_date = ? WHERE platform = ? AND user_id = ? AND (last_relief_date IS NULL OR last_relief_date <> ?)',
  )
  let closed = false

  function ensure(platform, userId) {
    insertUser.run(String(platform), String(userId))
    return findUser.get(String(platform), String(userId))
  }

  return {
    driver: name,

    getBalance(platform, userId) {
      return ensure(platform, userId).balance
    },

    getReliefDate(platform, userId) {
      return ensure(platform, userId).lastReliefDate ?? null
    },

    /** 原子扣款：余额不足时不改变数据并返回 ok:false。 */
    placeBet(platform, userId, amount) {
      ensure(platform, userId)
      const value = Math.trunc(amount)
      const info = withdraw.run(value, String(platform), String(userId), value)
      if (info.changes !== 1) return { ok: false, reason: 'insufficient' }
      return { ok: true, balance: findUser.get(String(platform), String(userId)).balance }
    },

    /** 返还/奖励入账，返回新余额。 */
    credit(platform, userId, amount) {
      ensure(platform, userId)
      deposit.run(Math.trunc(amount), String(platform), String(userId))
      return findUser.get(String(platform), String(userId)).balance
    },

    /** 每个北京时间自然日限领一次；dateKey 由 beijingDateKey() 生成。 */
    claimRelief(platform, userId, amount, dateKey) {
      ensure(platform, userId)
      const info = claim.run(
        Math.trunc(amount),
        dateKey,
        String(platform),
        String(userId),
        dateKey,
      )
      if (info.changes !== 1) return { ok: false, reason: 'already_claimed' }
      return { ok: true, balance: findUser.get(String(platform), String(userId)).balance }
    },

    close() {
      if (!closed) {
        closed = true
        db.close()
      }
    },
  }
}
