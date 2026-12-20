import { describe, expect, test } from 'vitest'
import {
  BETA_MONTHLY_LIMIT_SECONDS,
  FREE_TRIAL_SECONDS,
  ensureBetaEntitlement,
  ensureFreeTrialEntitlement,
  getEntitlementSnapshot,
  grantTopupCredits,
  recordSessionUsage,
  revokePolarSubscriptionEntitlement,
} from './service'

// 간단한 인메모리 D1 Mock
function createFakeD1() {
  const entitlements = new Map<string, Record<string, unknown>>()
  const ledger: { id: string; user_id: string; session_id: string | null; delta_seconds: number; reason: string; created_at: number }[] = []
  const sessions = new Map<string, { id: string; billed_seconds: number }>()

  const db = {
    prepare(sql: string) {
      let args: unknown[] = []
      return {
        bind(...params: unknown[]) {
          args = params
          return this
        },
        async first<T>() {
          if (sql.includes('FROM entitlements WHERE user_id = ?')) {
            return (entitlements.get(String(args[0])) as T | undefined) ?? null
          }
          if (sql.includes('SELECT id FROM usage_ledger WHERE id = ?')) {
            const hit = ledger.find(r => r.id === String(args[0]))
            return (hit ? { id: hit.id } : null) as T | null
          }
          if (sql.includes('SUM(delta_seconds)')) {
            const [userId, periodStart] = args
            const used = ledger
              .filter(r => r.user_id === userId && r.reason === 'live_session' && r.created_at >= Number(periodStart))
              .reduce((sum, r) => sum + r.delta_seconds, 0)
            return { used } as T
          }
          if (sql.includes('SELECT billed_seconds FROM live_sessions')) {
            const row = sessions.get(String(args[0]))
            return (row ? { billed_seconds: row.billed_seconds } : null) as T | null
          }
          return null
        },
        async run() {
          if (sql.startsWith('INSERT INTO entitlements')) {
            if (sql.includes("'polar', ?, NULL, 'inactive'")) {
              entitlements.set(String(args[0]), {
                user_id: args[0],
                plan: 'free',
                provider: 'polar',
                external_customer_id: args[1],
                external_subscription_id: null,
                status: 'inactive',
                monthly_seconds_limit: 0,
                topup_seconds_balance: Number(args[2]),
                period_start: args[3],
                period_end: args[4],
                cancel_at_period_end: 0,
                updated_at: args[5],
              })
            } else {
              entitlements.set(String(args[0]), {
                user_id: args[0],
                plan: args[1],
                provider: args[2],
                external_customer_id: args[3],
                external_subscription_id: args[4],
                status: args[5],
                monthly_seconds_limit: args[6],
                topup_seconds_balance: args[7],
                period_start: args[8],
                period_end: args[9],
                cancel_at_period_end: 0,
                updated_at: args[10],
              })
            }
          } else if (sql.includes('UPDATE entitlements SET topup_seconds_balance = ?, updated_at = ?')) {
            const row = entitlements.get(String(args[2]))
            if (row) row.topup_seconds_balance = args[0]
          } else if (sql.includes("SET status = 'canceled', monthly_seconds_limit = 0")) {
            const row = entitlements.get(String(args[1]))
            if (row) {
              row.status = 'canceled'
              row.monthly_seconds_limit = 0
              row.cancel_at_period_end = 0
              row.updated_at = args[0]
            }
          } else if (sql.includes('SET topup_seconds_balance = ?')) {
            const row = entitlements.get(String(args[3]))
            if (row) {
              row.topup_seconds_balance = Number(args[0])
              if (args[1]) row.external_customer_id = args[1]
              row.updated_at = args[2]
            }
          } else if (sql.startsWith('INSERT INTO usage_ledger')) {
            ledger.push({
              id: String(args[0]),
              user_id: String(args[1]),
              session_id: args[2] ? String(args[2]) : null,
              delta_seconds: Number(args[3]),
              reason: 'live_session',
              created_at: Number(args[4]),
            })
          } else if (sql.startsWith('INSERT OR IGNORE INTO usage_ledger')) {
            const id = String(args[0])
            if (!ledger.some(r => r.id === id)) {
              ledger.push({
                id,
                user_id: String(args[1]),
                session_id: null,
                delta_seconds: Number(args[2]),
                reason: 'trial_grant',
                created_at: Number(args[3]),
              })
            }
          } else if (sql.includes('UPDATE live_sessions SET billed_seconds')) {
            const id = String(args[1])
            const prev = sessions.get(id) ?? { id, billed_seconds: 0 }
            prev.billed_seconds += Number(args[0])
            sessions.set(id, prev)
          }
          return { success: true }
        },
      }
    },
  }
  return { db: db as unknown as D1Database, entitlements, ledger, sessions }
}

describe('entitlements & usage metering', () => {
  test('ensureBetaEntitlement는 월 10시간 베타 권한을 부여한다', async () => {
    const { db } = createFakeD1()
    const now = Date.UTC(2026, 11, 19)
    const row = await ensureBetaEntitlement(db, 'u1', now)
    expect(row.plan).toBe('beta_pro')
    expect(row.monthly_seconds_limit).toBe(BETA_MONTHLY_LIMIT_SECONDS)
    expect(row.status).toBe('active')
  })

  test('recordSessionUsage는 원장에 누적하고 남은 시간을 차감한다', async () => {
    const { db, sessions } = createFakeD1()
    const now = Date.UTC(2026, 11, 19)
    await ensureBetaEntitlement(db, 'u1', now)
    sessions.set('s1', { id: 's1', billed_seconds: 0 })

    const res = await recordSessionUsage(db, 'u1', 's1', 120, now, false)
    expect(res.billedSec).toBe(120)
    expect(res.remainingSec).toBe(BETA_MONTHLY_LIMIT_SECONDS - 120)

    const snap = await getEntitlementSnapshot(db, 'u1', false, now)
    expect(snap.usedThisPeriodSec).toBe(120)
    expect(snap.canStartLive).toBe(true)
  })

  test('billingEnabled=true일 때 신규 유저는 30분 무료 체험을 부여받는다', async () => {
    const { db } = createFakeD1()
    const now = Date.UTC(2026, 11, 19)
    const snap = await getEntitlementSnapshot(db, 'u-free', true, now)
    expect(snap.plan).toBe('free_trial')
    expect(snap.topupRemainingSec).toBe(FREE_TRIAL_SECONDS)
    expect(snap.remainingSec).toBe(FREE_TRIAL_SECONDS)
    expect(snap.canStartLive).toBe(true)
    expect(snap.billingEnabled).toBe(true)
  })

  test('구독 해지 후에도 충전 크레딧이 남아 있으면 사용 가능하고 차감된다', async () => {
    const { db, sessions } = createFakeD1()
    const now = Date.UTC(2026, 11, 19)
    await ensureFreeTrialEntitlement(db, 'u-sub', now)
    await grantTopupCredits(db, { userId: 'u-sub', seconds: 3600, ledgerId: 'polar_order:o1', nowMs: now })
    await revokePolarSubscriptionEntitlement(db, 'u-sub', now)

    const before = await getEntitlementSnapshot(db, 'u-sub', true, now)
    expect(before.status).toBe('canceled')
    expect(before.canStartLive).toBe(true)
    expect(before.remainingSec).toBe(FREE_TRIAL_SECONDS + 3600)

    sessions.set('s2', { id: 's2', billed_seconds: 0 })
    const after = await recordSessionUsage(db, 'u-sub', 's2', 600, now, true)
    expect(after.remainingSec).toBe(FREE_TRIAL_SECONDS + 3000)
  })

  test('월 한도 초과 시 topup_seconds_balance에서 초과분을 차감한다', async () => {
    const { db, entitlements, sessions } = createFakeD1()
    const now = Date.UTC(2026, 11, 19)
    await ensureBetaEntitlement(db, 'u1', now)
    const row = entitlements.get('u1')!
    row.monthly_seconds_limit = 100
    row.topup_seconds_balance = 500
    sessions.set('s1', { id: 's1', billed_seconds: 0 })

    const res = await recordSessionUsage(db, 'u1', 's1', 180, now, false)
    expect(row.topup_seconds_balance).toBe(420)
    expect(res.remainingSec).toBe(420)
  })
})
