export const BETA_MONTHLY_LIMIT_SECONDS = 36_000 // 월 10시간 (600분)
export const FREE_TRIAL_SECONDS = 1_800 // 무료 체험 30분
export const PRO_MONTHLY_LIMIT_SECONDS = 43_200 // Pro 월 12시간 (720분)

export interface EntitlementRow {
  user_id: string
  plan: string
  provider: string
  external_customer_id: string | null
  external_subscription_id: string | null
  status: string
  monthly_seconds_limit: number
  topup_seconds_balance: number
  period_start: number
  period_end: number
  cancel_at_period_end?: number
  updated_at: number
}

export interface EntitlementSnapshot {
  plan: string
  provider: string
  status: string
  billingEnabled: boolean
  monthlyLimitSec: number
  usedThisPeriodSec: number
  topupRemainingSec: number
  remainingSec: number
  canStartLive: boolean
  periodEnd: number
  cancelAtPeriodEnd: boolean
  hasCustomerPortal: boolean
}

export function currentMonthWindow(nowMs = Date.now()): { periodStart: number; periodEnd: number } {
  const d = new Date(nowMs)
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
  return { periodStart: start, periodEnd: end }
}

async function getUsedThisPeriod(db: D1Database, userId: string, periodStart: number): Promise<number> {
  const usageAgg = await db
    .prepare(
      `SELECT COALESCE(SUM(delta_seconds), 0) AS used
       FROM usage_ledger
       WHERE user_id = ? AND reason = 'live_session' AND created_at >= ?`,
    )
    .bind(userId, periodStart)
    .first<{ used: number }>()
  return Math.max(0, Number(usageAgg?.used ?? 0))
}

export async function ensureBetaEntitlement(
  db: D1Database,
  userId: string,
  nowMs = Date.now(),
): Promise<EntitlementRow> {
  const existing = await db
    .prepare('SELECT * FROM entitlements WHERE user_id = ?')
    .bind(userId)
    .first<EntitlementRow>()
  if (existing) {
    // 베타 계정의 월 주기가 지났으면 자동 갱신한다.
    if (existing.provider === 'beta' && existing.period_end <= nowMs) {
      const { periodStart, periodEnd } = currentMonthWindow(nowMs)
      await db
        .prepare('UPDATE entitlements SET period_start = ?, period_end = ?, updated_at = ? WHERE user_id = ?')
        .bind(periodStart, periodEnd, nowMs, userId)
        .run()
      return { ...existing, period_start: periodStart, period_end: periodEnd, updated_at: nowMs }
    }
    return existing
  }

  const { periodStart, periodEnd } = currentMonthWindow(nowMs)
  const row: EntitlementRow = {
    user_id: userId,
    plan: 'beta_pro',
    provider: 'beta',
    external_customer_id: null,
    external_subscription_id: null,
    status: 'active',
    monthly_seconds_limit: BETA_MONTHLY_LIMIT_SECONDS,
    topup_seconds_balance: 0,
    period_start: periodStart,
    period_end: periodEnd,
    cancel_at_period_end: 0,
    updated_at: nowMs,
  }
  await db
    .prepare(
      `INSERT INTO entitlements (
        user_id, plan, provider, external_customer_id, external_subscription_id,
        status, monthly_seconds_limit, topup_seconds_balance, period_start, period_end, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.user_id,
      row.plan,
      row.provider,
      row.external_customer_id,
      row.external_subscription_id,
      row.status,
      row.monthly_seconds_limit,
      row.topup_seconds_balance,
      row.period_start,
      row.period_end,
      row.updated_at,
    )
    .run()
  return row
}

export async function ensureFreeTrialEntitlement(
  db: D1Database,
  userId: string,
  nowMs = Date.now(),
): Promise<EntitlementRow> {
  const existing = await db
    .prepare('SELECT * FROM entitlements WHERE user_id = ?')
    .bind(userId)
    .first<EntitlementRow>()
  if (existing) return existing

  const { periodStart, periodEnd } = currentMonthWindow(nowMs)
  const row: EntitlementRow = {
    user_id: userId,
    plan: 'free_trial',
    provider: 'trial',
    external_customer_id: null,
    external_subscription_id: null,
    status: 'active',
    monthly_seconds_limit: 0,
    topup_seconds_balance: FREE_TRIAL_SECONDS,
    period_start: periodStart,
    period_end: periodEnd,
    cancel_at_period_end: 0,
    updated_at: nowMs,
  }
  await db
    .prepare(
      `INSERT INTO entitlements (
        user_id, plan, provider, external_customer_id, external_subscription_id,
        status, monthly_seconds_limit, topup_seconds_balance, period_start, period_end, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.user_id,
      row.plan,
      row.provider,
      row.external_customer_id,
      row.external_subscription_id,
      row.status,
      row.monthly_seconds_limit,
      row.topup_seconds_balance,
      row.period_start,
      row.period_end,
      row.updated_at,
    )
    .run()
  await db
    .prepare(
      `INSERT OR IGNORE INTO usage_ledger (id, user_id, session_id, delta_seconds, reason, created_at)
       VALUES (?, ?, NULL, ?, 'trial_grant', ?)`,
    )
    .bind(`trial:${userId}`, userId, FREE_TRIAL_SECONDS, nowMs)
    .run()
  return row
}

export async function getEntitlementSnapshot(
  db: D1Database,
  userId: string,
  billingEnabled: boolean,
  nowMs = Date.now(),
): Promise<EntitlementSnapshot> {
  let row = await db
    .prepare('SELECT * FROM entitlements WHERE user_id = ?')
    .bind(userId)
    .first<EntitlementRow>()

  if (!row) {
    row = billingEnabled
      ? await ensureFreeTrialEntitlement(db, userId, nowMs)
      : await ensureBetaEntitlement(db, userId, nowMs)
  } else if (row.provider === 'beta' && row.period_end <= nowMs && !billingEnabled) {
    row = await ensureBetaEntitlement(db, userId, nowMs)
  }

  const usedThisPeriodSec = await getUsedThisPeriod(db, userId, row.period_start)
  const monthlyActive = row.status === 'active' && row.period_end > nowMs
  const monthlyRemaining = monthlyActive
    ? Math.max(0, row.monthly_seconds_limit - usedThisPeriodSec)
    : 0
  const topupRemainingSec = Math.max(0, row.topup_seconds_balance)
  const remainingSec = monthlyRemaining + topupRemainingSec
  const canStartLive = remainingSec > 0

  return {
    plan: row.plan,
    provider: row.provider,
    status: row.status,
    billingEnabled,
    monthlyLimitSec: row.monthly_seconds_limit,
    usedThisPeriodSec,
    topupRemainingSec,
    remainingSec,
    canStartLive,
    periodEnd: row.period_end,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    hasCustomerPortal: row.provider === 'polar' || Boolean(row.external_customer_id),
  }
}

export async function recordSessionUsage(
  db: D1Database,
  userId: string,
  sessionId: string,
  deltaSec: number,
  nowMs = Date.now(),
  billingEnabled = false,
): Promise<{ billedSec: number; remainingSec: number }> {
  const safeDelta = Math.max(0, Math.round(deltaSec))
  const row = await db
    .prepare('SELECT * FROM entitlements WHERE user_id = ?')
    .bind(userId)
    .first<EntitlementRow>()

  if (safeDelta > 0 && row) {
    const usedBefore = await getUsedThisPeriod(db, userId, row.period_start)
    const monthlyActive = row.status === 'active' && row.period_end > nowMs
    const monthlyRemainingBefore = monthlyActive
      ? Math.max(0, row.monthly_seconds_limit - usedBefore)
      : 0
    const overflow = Math.max(0, safeDelta - monthlyRemainingBefore)

    const ledgerId = crypto.randomUUID()
    await db
      .prepare(
        `INSERT INTO usage_ledger (id, user_id, session_id, delta_seconds, reason, created_at)
         VALUES (?, ?, ?, ?, 'live_session', ?)`,
      )
      .bind(ledgerId, userId, sessionId, safeDelta, nowMs)
      .run()

    if (overflow > 0 && row.topup_seconds_balance > 0) {
      const nextTopup = Math.max(0, row.topup_seconds_balance - overflow)
      await db
        .prepare('UPDATE entitlements SET topup_seconds_balance = ?, updated_at = ? WHERE user_id = ?')
        .bind(nextTopup, nowMs, userId)
        .run()
    }

    await db
      .prepare('UPDATE live_sessions SET billed_seconds = billed_seconds + ? WHERE id = ?')
      .bind(safeDelta, sessionId)
      .run()
  }

  const sessionRow = await db
    .prepare('SELECT billed_seconds FROM live_sessions WHERE id = ?')
    .bind(sessionId)
    .first<{ billed_seconds: number }>()
  const snapshot = await getEntitlementSnapshot(db, userId, billingEnabled, nowMs)
  return {
    billedSec: Number(sessionRow?.billed_seconds ?? 0),
    remainingSec: snapshot.remainingSec,
  }
}

export interface UpsertPolarSubscriptionParams {
  userId: string
  plan: string
  status: string
  monthlySecondsLimit: number
  externalCustomerId: string | null
  externalSubscriptionId: string | null
  periodStart: number
  periodEnd: number
  cancelAtPeriodEnd: boolean
  nowMs?: number
}

export async function upsertPolarSubscriptionEntitlement(
  db: D1Database,
  params: UpsertPolarSubscriptionParams,
): Promise<void> {
  const nowMs = params.nowMs ?? Date.now()
  const existing = await db
    .prepare('SELECT * FROM entitlements WHERE user_id = ?')
    .bind(params.userId)
    .first<EntitlementRow>()

  const preservedTopup = existing?.topup_seconds_balance ?? 0
  const cancelFlag = params.cancelAtPeriodEnd ? 1 : 0

  if (existing) {
    await db
      .prepare(
        `UPDATE entitlements
         SET plan = ?, provider = 'polar', external_customer_id = ?, external_subscription_id = ?,
             status = ?, monthly_seconds_limit = ?, topup_seconds_balance = ?,
             period_start = ?, period_end = ?, cancel_at_period_end = ?, updated_at = ?
         WHERE user_id = ?`,
      )
      .bind(
        params.plan,
        params.externalCustomerId ?? existing.external_customer_id,
        params.externalSubscriptionId ?? existing.external_subscription_id,
        params.status,
        params.monthlySecondsLimit,
        preservedTopup,
        params.periodStart,
        params.periodEnd,
        cancelFlag,
        nowMs,
        params.userId,
      )
      .run()
    return
  }

  await db
    .prepare(
      `INSERT INTO entitlements (
        user_id, plan, provider, external_customer_id, external_subscription_id,
        status, monthly_seconds_limit, topup_seconds_balance, period_start, period_end,
        cancel_at_period_end, updated_at
      ) VALUES (?, ?, 'polar', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.userId,
      params.plan,
      params.externalCustomerId,
      params.externalSubscriptionId,
      params.status,
      params.monthlySecondsLimit,
      preservedTopup,
      params.periodStart,
      params.periodEnd,
      cancelFlag,
      nowMs,
    )
    .run()
}

export async function revokePolarSubscriptionEntitlement(
  db: D1Database,
  userId: string,
  nowMs = Date.now(),
): Promise<void> {
  // 충전/체험 크레딧(topup_seconds_balance)은 절대 차감하지 않고 월 구독 한도만 회수한다.
  await db
    .prepare(
      `UPDATE entitlements
       SET status = 'canceled', monthly_seconds_limit = 0, cancel_at_period_end = 0, updated_at = ?
       WHERE user_id = ?`,
    )
    .bind(nowMs, userId)
    .run()
}

export async function grantTopupCredits(
  db: D1Database,
  params: {
    userId: string
    seconds: number
    ledgerId: string
    externalCustomerId?: string | null
    nowMs?: number
  },
): Promise<{ granted: boolean; topupRemainingSec: number }> {
  const nowMs = params.nowMs ?? Date.now()
  const safeSeconds = Math.max(0, Math.round(params.seconds))

  const dup = await db
    .prepare('SELECT id FROM usage_ledger WHERE id = ?')
    .bind(params.ledgerId)
    .first<{ id: string }>()
  if (dup) {
    const row = await db
      .prepare('SELECT topup_seconds_balance FROM entitlements WHERE user_id = ?')
      .bind(params.userId)
      .first<{ topup_seconds_balance: number }>()
    return { granted: false, topupRemainingSec: Math.max(0, Number(row?.topup_seconds_balance ?? 0)) }
  }

  await db
    .prepare(
      `INSERT INTO usage_ledger (id, user_id, session_id, delta_seconds, reason, created_at)
       VALUES (?, ?, NULL, ?, 'topup_grant', ?)`,
    )
    .bind(params.ledgerId, params.userId, safeSeconds, nowMs)
    .run()

  const existing = await db
    .prepare('SELECT * FROM entitlements WHERE user_id = ?')
    .bind(params.userId)
    .first<EntitlementRow>()

  if (!existing) {
    const { periodStart, periodEnd } = currentMonthWindow(nowMs)
    await db
      .prepare(
        `INSERT INTO entitlements (
          user_id, plan, provider, external_customer_id, external_subscription_id,
          status, monthly_seconds_limit, topup_seconds_balance, period_start, period_end,
          cancel_at_period_end, updated_at
        ) VALUES (?, 'free', 'polar', ?, NULL, 'inactive', 0, ?, ?, ?, 0, ?)`,
      )
      .bind(params.userId, params.externalCustomerId ?? null, safeSeconds, periodStart, periodEnd, nowMs)
      .run()
    return { granted: true, topupRemainingSec: safeSeconds }
  }

  const nextBalance = Math.max(0, existing.topup_seconds_balance) + safeSeconds
  await db
    .prepare(
      `UPDATE entitlements
       SET topup_seconds_balance = ?,
           external_customer_id = COALESCE(?, external_customer_id),
           updated_at = ?
       WHERE user_id = ?`,
    )
    .bind(nextBalance, params.externalCustomerId ?? null, nowMs, params.userId)
    .run()

  return { granted: true, topupRemainingSec: nextBalance }
}
