import { describe, expect, test, vi, afterEach } from 'vitest'
import { handleBillingRoute } from './routes'
import { signJwt } from '../auth/jwt'
import type { Env } from '../env'

const AUTH_SECRET = 'test-auth-secret-32-bytes-minimum'

function makeEnv(): Env {
  return {
    DB: {
      prepare() {
        return {
          bind() { return this },
          async first() { return { external_customer_id: 'cus_hash_1' } },
        }
      },
    } as unknown as D1Database,
    COPILOT_SESSION: {} as DurableObjectNamespace,
    APP_ORIGIN: 'https://minuteflow.pages.dev/',
    AUTH_SECRET,
    BILLING_ENABLED: 'true',
    POLAR_ENV: 'sandbox',
    POLAR_ACCESS_TOKEN: 'polar_oat_test',
    POLAR_WEBHOOK_SECRET: `whsec_${btoa('polar-test-secret-bytes-12345678')}`,
    POLAR_PRODUCT_PRO_ID: 'prod_pro',
    POLAR_PRODUCT_TOPUP_5H_ID: 'prod_5h',
    POLAR_PRODUCT_TOPUP_20H_ID: 'prod_20h',
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('billing routes HashRouter return URLs', () => {
  test('/v1/billing/checkout passes HashRouter success/cancel URLs to Polar', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ id: 'chk_1', url: 'https://sandbox.polar.sh/checkout/chk_1' }), { status: 201 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const token = await signJwt({ sub: 'u1', email: 'u1@example.com', sid: 's1', typ: 'session' }, AUTH_SECRET, 3600)
    const req = new Request('https://minuteflow-api.gum798.workers.dev/v1/billing/checkout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ plan: 'pro' }),
    })

    const res = await handleBillingRoute(req, new URL(req.url), makeEnv())
    expect(res?.status).toBe(200)
    const sentBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(sentBody.success_url).toBe('https://minuteflow.pages.dev/?billing=success&checkout_id={CHECKOUT_ID}#/settings')
    expect(sentBody.return_url).toBe('https://minuteflow.pages.dev/?billing=canceled#/settings')
  })

  test('/v1/billing/portal passes HashRouter return URL to Polar', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ customer_portal_url: 'https://sandbox.polar.sh/portal/tok' }), { status: 201 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const token = await signJwt({ sub: 'u1', email: 'u1@example.com', sid: 's1', typ: 'session' }, AUTH_SECRET, 3600)
    const req = new Request('https://minuteflow-api.gum798.workers.dev/v1/billing/portal', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })

    const res = await handleBillingRoute(req, new URL(req.url), makeEnv())
    expect(res?.status).toBe(200)
    const sentBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(sentBody.return_url).toBe('https://minuteflow.pages.dev/#/settings')
  })
})
