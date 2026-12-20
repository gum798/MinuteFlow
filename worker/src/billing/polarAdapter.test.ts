import { describe, expect, test, vi } from 'vitest'
import { PolarBillingAdapter } from './polarAdapter'
import { signPolarWebhook } from './webhookVerify'
import { PRO_MONTHLY_LIMIT_SECONDS } from '../entitlements/service'
import type { Env } from '../env'

const SECRET = `whsec_${btoa('polar-test-secret-bytes-12345678')}`

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    COPILOT_SESSION: {} as DurableObjectNamespace,
    APP_ORIGIN: 'https://minuteflow.pages.dev',
    BILLING_ENABLED: 'true',
    POLAR_ENV: 'sandbox',
    POLAR_ACCESS_TOKEN: 'polar_oat_test',
    POLAR_WEBHOOK_SECRET: SECRET,
    POLAR_PRODUCT_PRO_ID: 'prod_pro',
    POLAR_PRODUCT_TOPUP_5H_ID: 'prod_5h',
    POLAR_PRODUCT_TOPUP_20H_ID: 'prod_20h',
    ...overrides,
  }
}

function createFakeBillingD1() {
  const entitlements = new Map<string, Record<string, unknown>>()
  const ledger = new Map<string, Record<string, unknown>>()
  const webhookEvents = new Map<string, { webhook_id: string; event_type: string; processed_at: number }>()
  const users = new Map<string, { id: string; email: string }>()

  const db = {
    prepare(sql: string) {
      let args: unknown[] = []
      return {
        bind(...params: unknown[]) {
          args = params
          return this
        },
        async first<T>() {
          if (sql.includes('FROM billing_webhook_events WHERE webhook_id = ?')) {
            return (webhookEvents.get(String(args[0])) as T | undefined) ?? null
          }
          if (sql.includes('FROM entitlements WHERE user_id = ?')) {
            return (entitlements.get(String(args[0])) as T | undefined) ?? null
          }
          if (sql.includes('FROM entitlements WHERE external_customer_id = ?')) {
            for (const row of entitlements.values()) {
              if (row.external_customer_id === args[0]) return { user_id: row.user_id } as T
            }
            return null
          }
          if (sql.includes('FROM users WHERE email = ?')) {
            for (const u of users.values()) {
              if (u.email === args[0]) return { id: u.id } as T
            }
            return null
          }
          if (sql.includes('SELECT id FROM usage_ledger WHERE id = ?')) {
            const found = ledger.get(String(args[0]))
            return (found ? { id: found.id } : null) as T | null
          }
          return null
        },
        async run() {
          if (sql.includes('INSERT OR IGNORE INTO billing_webhook_events')) {
            const id = String(args[0])
            if (!webhookEvents.has(id)) {
              webhookEvents.set(id, { webhook_id: id, event_type: String(args[1]), processed_at: Number(args[2]) })
            }
          } else if (sql.startsWith('INSERT INTO entitlements')) {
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
                provider: 'polar',
                external_customer_id: args[2],
                external_subscription_id: args[3],
                status: args[4],
                monthly_seconds_limit: Number(args[5]),
                topup_seconds_balance: Number(args[6]),
                period_start: args[7],
                period_end: args[8],
                cancel_at_period_end: args[9],
                updated_at: args[10],
              })
            }
          } else if (sql.includes("UPDATE entitlements") && sql.includes("provider = 'polar'")) {
            const userId = String(args[10])
            const prev = entitlements.get(userId) ?? {}
            entitlements.set(userId, {
              ...prev,
              user_id: userId,
              plan: args[0],
              provider: 'polar',
              external_customer_id: args[1],
              external_subscription_id: args[2],
              status: args[3],
              monthly_seconds_limit: Number(args[4]),
              topup_seconds_balance: Number(args[5]),
              period_start: args[6],
              period_end: args[7],
              cancel_at_period_end: args[8],
              updated_at: args[9],
            })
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
            ledger.set(String(args[0]), {
              id: args[0],
              user_id: args[1],
              delta_seconds: Number(args[2]),
              reason: 'topup_grant',
              created_at: args[3],
            })
          }
          return { success: true }
        },
      }
    },
  }

  return { db: db as unknown as D1Database, entitlements, ledger, webhookEvents, users }
}

async function signedWebhookRequest(webhookId: string, body: unknown, secret = SECRET): Promise<Request> {
  const raw = JSON.stringify(body)
  const nowSec = Math.floor(Date.now() / 1000)
  const headers = await signPolarWebhook(webhookId, nowSec, raw, secret, 'standard')
  return new Request('http://localhost:8787/v1/billing/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: raw,
  })
}

describe('PolarBillingAdapter', () => {
  test('createCheckout sends sandbox API request and returns checkoutUrl', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ id: 'chk_123', url: 'https://sandbox.polar.sh/checkout/chk_123' }), { status: 201 }))
    const adapter = new PolarBillingAdapter(makeEnv(), fetchMock as typeof fetch)
    const res = await adapter.createCheckout({
      userId: 'u1',
      email: 'u1@example.com',
      plan: 'pro',
      successUrl: 'https://app/settings?billing=success',
      cancelUrl: 'https://app/settings?billing=canceled',
    })
    expect(res).toEqual({ externalId: 'chk_123', checkoutUrl: 'https://sandbox.polar.sh/checkout/chk_123' })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://sandbox-api.polar.sh/v1/checkouts/',
      expect.objectContaining({ method: 'POST' }),
    )
    const sentHeaders = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>
    expect(sentHeaders['Polar-Version']).toBe('2026-10')
    expect(sentHeaders.Authorization).toBe('Bearer polar_oat_test')
  })

  test('createCustomerPortalUrl prefers polarCustomerId when provided', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ customer_portal_url: 'https://sandbox.polar.sh/portal/tok' }), { status: 201 }))
    const adapter = new PolarBillingAdapter(makeEnv(), fetchMock as typeof fetch)
    const url = await adapter.createCustomerPortalUrl('u1', 'https://app/settings', { polarCustomerId: 'cus_9' })
    expect(url).toBe('https://sandbox.polar.sh/portal/tok')
    const sentBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(sentBody).toEqual({ customer_id: 'cus_9', return_url: 'https://app/settings' })
  })

  test('잘못된 웹훅 서명은 403 반환', async () => {
    const { db } = createFakeBillingD1()
    const adapter = new PolarBillingAdapter(makeEnv())
    const req = new Request('http://localhost:8787/v1/billing/webhook', {
      method: 'POST',
      headers: {
        'webhook-id': 'wh_bad',
        'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
        'webhook-signature': 'v1,aW52YWxpZA==',
      },
      body: JSON.stringify({ type: 'order.paid' }),
    })
    const res = await adapter.handleWebhook(req, db)
    expect(res.ok).toBe(false)
    expect(res.status).toBe(403)
  })

  test('subscription.active → canceled(유지) → revoked(월 한도 해제·충전 보존) 흐름', async () => {
    const { db, entitlements } = createFakeBillingD1()
    const adapter = new PolarBillingAdapter(makeEnv())
    const future = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()

    // 먼저 충전 크레딧 부여
    const topupReq = await signedWebhookRequest('wh_topup_1', {
      type: 'order.paid',
      data: {
        id: 'ord_1',
        product_id: 'prod_5h',
        customer_id: 'cus_1',
        customer: { external_id: 'u1' },
      },
    })
    await adapter.handleWebhook(topupReq, db)
    expect(entitlements.get('u1')?.topup_seconds_balance).toBe(5 * 3600)

    // 구독 활성화
    const activeReq = await signedWebhookRequest('wh_sub_1', {
      type: 'subscription.active',
      data: {
        id: 'sub_1',
        status: 'active',
        product_id: 'prod_pro',
        customer_id: 'cus_1',
        current_period_start: new Date().toISOString(),
        current_period_end: future,
        cancel_at_period_end: false,
        customer: { external_id: 'u1' },
      },
    })
    await adapter.handleWebhook(activeReq, db)
    expect(entitlements.get('u1')?.plan).toBe('pro')
    expect(entitlements.get('u1')?.status).toBe('active')
    expect(entitlements.get('u1')?.monthly_seconds_limit).toBe(PRO_MONTHLY_LIMIT_SECONDS)
    expect(entitlements.get('u1')?.topup_seconds_balance).toBe(5 * 3600)

    // 기간 말 해지 예약 — 만료 전까지 active 유지 + cancel_at_period_end=1
    const cancelReq = await signedWebhookRequest('wh_sub_2', {
      type: 'subscription.canceled',
      data: {
        id: 'sub_1',
        status: 'canceled',
        product_id: 'prod_pro',
        customer_id: 'cus_1',
        current_period_end: future,
        cancel_at_period_end: true,
        customer: { external_id: 'u1' },
      },
    })
    await adapter.handleWebhook(cancelReq, db)
    expect(entitlements.get('u1')?.status).toBe('active')
    expect(entitlements.get('u1')?.cancel_at_period_end).toBe(1)

    // 최종 해지 — 월 한도만 0으로 해제, 충전 크레딧 보존!
    const revokeReq = await signedWebhookRequest('wh_sub_3', {
      type: 'subscription.revoked',
      data: { id: 'sub_1', customer_id: 'cus_1', customer: { external_id: 'u1' } },
    })
    await adapter.handleWebhook(revokeReq, db)
    expect(entitlements.get('u1')?.status).toBe('canceled')
    expect(entitlements.get('u1')?.monthly_seconds_limit).toBe(0)
    expect(entitlements.get('u1')?.topup_seconds_balance).toBe(5 * 3600)
  })

  test('order.paid 중복 웹훅(동일 webhook_id 및 다른 webhook_id 동일 order.id) 이중 멱등성 보장', async () => {
    const { db, entitlements } = createFakeBillingD1()
    const adapter = new PolarBillingAdapter(makeEnv())
    const payload = {
      type: 'order.paid',
      data: {
        id: 'ord_dup',
        product_id: 'prod_20h',
        customer_id: 'cus_2',
        customer: { external_id: 'u2' },
      },
    }

    const r1 = await adapter.handleWebhook(await signedWebhookRequest('wh_a', payload), db)
    expect(r1.ok).toBe(true)
    expect(entitlements.get('u2')?.topup_seconds_balance).toBe(20 * 3600)

    // 동일 webhook_id 재전송
    const r2 = await adapter.handleWebhook(await signedWebhookRequest('wh_a', payload), db)
    expect(r2.duplicate).toBe(true)
    expect(entitlements.get('u2')?.topup_seconds_balance).toBe(20 * 3600)

    // 다른 webhook_id지만 동일 order.id
    const r3 = await adapter.handleWebhook(await signedWebhookRequest('wh_b', payload), db)
    expect(r3.ok).toBe(true)
    expect(entitlements.get('u2')?.topup_seconds_balance).toBe(20 * 3600)
  })
})
