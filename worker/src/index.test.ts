import { describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    env: unknown
    ctx: unknown
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx
      this.env = env
    }
  },
}))

import worker from './index'
import type { Env } from './env'

function makeEnv(): Env {
  return {
    DB: {} as D1Database,
    COPILOT_SESSION: {} as DurableObjectNamespace,
    APP_ORIGIN: 'http://localhost:5173',
    BILLING_ENABLED: 'false',
    DEV_AUTH_ECHO: 'true',
    DEV_MOCK_PROVIDERS: 'true',
  }
}

describe('worker HTTP router', () => {
  test('GET /v1/health returns ok and flags', async () => {
    const req = new Request('http://localhost:8787/v1/health', {
      headers: { Origin: 'http://localhost:5173' },
    })
    const res = await worker.fetch(req, makeEnv())
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173')
    const json = (await res.json()) as { ok: boolean; billingEnabled: boolean; mockProviders: boolean }
    expect(json).toEqual({ ok: true, billingEnabled: false, mockProviders: true })
  })

  test('OPTIONS preflight returns 204 with CORS headers', async () => {
    const req = new Request('http://localhost:8787/v1/auth/me', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173' },
    })
    const res = await worker.fetch(req, makeEnv())
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true')
  })

  test('GET /v1/auth/me returns unauthenticated without cookie/token', async () => {
    const req = new Request('http://localhost:8787/v1/auth/me')
    const res = await worker.fetch(req, makeEnv())
    expect(res.status).toBe(200)
    const json = (await res.json()) as { authenticated: boolean; billingEnabled: boolean }
    expect(json.authenticated).toBe(false)
    expect(json.billingEnabled).toBe(false)
  })

  test('POST /v1/live/ticket without auth returns 401', async () => {
    const req = new Request('http://localhost:8787/v1/live/ticket', { method: 'POST' })
    const res = await worker.fetch(req, makeEnv())
    expect(res.status).toBe(401)
  })

  test('GET /v1/live/session without websocket upgrade returns 426', async () => {
    const req = new Request('http://localhost:8787/v1/live/session')
    const res = await worker.fetch(req, makeEnv())
    expect(res.status).toBe(426)
  })

  test('GET /v1/billing/plans returns catalog and Polar flags', async () => {
    const req = new Request('http://localhost:8787/v1/billing/plans')
    const res = await worker.fetch(req, makeEnv())
    expect(res.status).toBe(200)
    const json = (await res.json()) as { polarConfigured: boolean; polarEnv: string; plans: { key: string }[] }
    expect(json.polarConfigured).toBe(false)
    expect(json.polarEnv).toBe('sandbox')
    expect(json.plans.map(p => p.key)).toEqual(['pro', 'topup_5h', 'topup_20h'])
  })

  test('POST /v1/billing/checkout and /portal without auth return 401', async () => {
    const r1 = await worker.fetch(new Request('http://localhost:8787/v1/billing/checkout', { method: 'POST' }), makeEnv())
    const r2 = await worker.fetch(new Request('http://localhost:8787/v1/billing/portal', { method: 'POST' }), makeEnv())
    expect(r1.status).toBe(401)
    expect(r2.status).toBe(401)
  })

  test('POST /v1/billing/webhook returns 503 when secret missing, 403 when signature invalid', async () => {
    const r503 = await worker.fetch(
      new Request('http://localhost:8787/v1/billing/webhook', { method: 'POST', body: '{}' }),
      makeEnv(),
    )
    expect(r503.status).toBe(503)

    const envWithSecret = { ...makeEnv(), POLAR_WEBHOOK_SECRET: `whsec_${btoa('0123456789abcdef0123456789abcdef')}` }
    const r403 = await worker.fetch(
      new Request('http://localhost:8787/v1/billing/webhook', {
        method: 'POST',
        headers: {
          'webhook-id': 'wh_1',
          'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
          'webhook-signature': 'v1,aW52YWxpZA==',
        },
        body: '{}',
      }),
      envWithSecret,
    )
    expect(r403.status).toBe(403)
  })
})
