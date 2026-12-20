import { getPolarApiVersion, getPolarBaseUrl, type Env } from '../env'
import {
  grantTopupCredits,
  revokePolarSubscriptionEntitlement,
  upsertPolarSubscriptionEntitlement,
} from '../entitlements/service'
import { PLAN_CATALOG, isBillingPlanKey, resolvePlanByProductId, resolveProductId } from './catalog'
import type { BillingAdapter, CheckoutRequest, CheckoutResult, WebhookHandleResult } from './types'
import { verifyPolarWebhookSignature } from './webhookVerify'

interface PolarWebhookPayload {
  type?: string
  data?: {
    id?: string
    status?: string
    product_id?: string | null
    customer_id?: string | null
    current_period_start?: string | number | null
    current_period_end?: string | number | null
    cancel_at_period_end?: boolean
    customer?: {
      id?: string
      external_id?: string | null
      email?: string | null
    } | null
    metadata?: Record<string, unknown> | null
  }
}

function parseTimestampMs(value: string | number | null | undefined, fallbackMs: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallbackMs
}

function mapPolarSubscriptionStatus(
  rawStatus: string | undefined,
  cancelAtPeriodEnd: boolean,
  periodEndMs: number,
  nowMs: number,
): string {
  const s = (rawStatus ?? '').toLowerCase()
  if (s === 'active' || s === 'trialing') return 'active'
  if (s === 'canceled' && cancelAtPeriodEnd && periodEndMs > nowMs) return 'active'
  if (s === 'past_due' || s === 'unpaid' || s === 'canceled') return s
  return 'inactive'
}

export class PolarBillingAdapter implements BillingAdapter {
  readonly provider = 'polar' as const
  private env: Env
  private fetchFn: typeof fetch

  constructor(env: Env, fetchFn: typeof fetch = fetch) {
    this.env = env
    this.fetchFn = fetchFn
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.env.POLAR_ACCESS_TOKEN ?? ''}`,
      'Polar-Version': getPolarApiVersion(this.env),
      'Content-Type': 'application/json',
    }
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    if (!this.env.POLAR_ACCESS_TOKEN) {
      throw new Error('POLAR_ACCESS_TOKEN이 설정되지 않았습니다.')
    }
    const productId = resolveProductId(this.env, req.plan)
    if (!productId) {
      throw new Error(`상품 ID가 설정되지 않았습니다 (${req.plan}).`)
    }

    const res = await this.fetchFn(`${getPolarBaseUrl(this.env)}/v1/checkouts/`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        products: [productId],
        external_customer_id: req.userId,
        customer_email: req.email,
        success_url: req.successUrl,
        return_url: req.cancelUrl,
        metadata: { user_id: req.userId, plan: req.plan },
      }),
    })

    const data = (await res.json().catch(() => ({}))) as { id?: string; url?: string; detail?: unknown }
    if (!res.ok || !data.id || !data.url) {
      throw new Error(`Polar 체크아웃 생성 실패 (${res.status})`)
    }
    return { checkoutUrl: data.url, externalId: data.id }
  }

  async createCustomerPortalUrl(
    externalCustomerId: string,
    returnUrl: string,
    opts?: { polarCustomerId?: string },
  ): Promise<string> {
    if (!this.env.POLAR_ACCESS_TOKEN) {
      throw new Error('POLAR_ACCESS_TOKEN이 설정되지 않았습니다.')
    }

    const payload = opts?.polarCustomerId
      ? { customer_id: opts.polarCustomerId, return_url: returnUrl }
      : { external_customer_id: externalCustomerId, return_url: returnUrl }

    const res = await this.fetchFn(`${getPolarBaseUrl(this.env)}/v1/customer-sessions/`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(payload),
    })

    const data = (await res.json().catch(() => ({}))) as { customer_portal_url?: string }
    if (!res.ok || !data.customer_portal_url) {
      throw new Error(`Polar 고객 포털 생성 실패 (${res.status})`)
    }
    return data.customer_portal_url
  }

  private async resolveUserId(db: D1Database, data: NonNullable<PolarWebhookPayload['data']>): Promise<string | null> {
    const extId = data.customer?.external_id?.trim()
    if (extId) return extId

    const metaUserId = typeof data.metadata?.user_id === 'string' ? data.metadata.user_id.trim() : ''
    if (metaUserId) return metaUserId

    const polarCustomerId = data.customer_id?.trim() || data.customer?.id?.trim()
    if (polarCustomerId) {
      const byCust = await db
        .prepare('SELECT user_id FROM entitlements WHERE external_customer_id = ?')
        .bind(polarCustomerId)
        .first<{ user_id: string }>()
      if (byCust?.user_id) return byCust.user_id
    }

    const email = data.customer?.email?.trim().toLowerCase()
    if (email) {
      const byEmail = await db
        .prepare('SELECT id FROM users WHERE email = ?')
        .bind(email)
        .first<{ id: string }>()
      if (byEmail?.id) return byEmail.id
    }

    return null
  }

  async handleWebhook(request: Request, db: D1Database): Promise<WebhookHandleResult> {
    const secret = this.env.POLAR_WEBHOOK_SECRET?.trim() ?? ''
    if (!secret) {
      return { ok: false, status: 503, message: 'POLAR_WEBHOOK_SECRET이 설정되지 않았습니다.' }
    }

    // 반드시 raw body 문자열 그대로 서명 검증해야 함
    const rawBody = await request.text()
    const verification = await verifyPolarWebhookSignature(rawBody, request.headers, secret)
    if (!verification.ok || !verification.webhookId) {
      return { ok: false, status: 403, message: `웹훅 서명 검증 실패 (${verification.reason ?? 'invalid'})` }
    }

    const webhookId = verification.webhookId
    const seen = await db
      .prepare('SELECT webhook_id FROM billing_webhook_events WHERE webhook_id = ?')
      .bind(webhookId)
      .first<{ webhook_id: string }>()
    if (seen) {
      return { ok: true, status: 202, duplicate: true }
    }

    let payload: PolarWebhookPayload
    try {
      payload = JSON.parse(rawBody) as PolarWebhookPayload
    } catch {
      return { ok: false, status: 400, message: '유효하지 않은 JSON 본문입니다.' }
    }

    const eventType = payload.type ?? ''
    const data = payload.data ?? {}
    const nowMs = Date.now()
    const userId = await this.resolveUserId(db, data)

    if (userId) {
      const polarCustomerId = data.customer_id ?? data.customer?.id ?? null

      if (
        eventType === 'subscription.created' ||
        eventType === 'subscription.active' ||
        eventType === 'subscription.updated' ||
        eventType === 'subscription.canceled'
      ) {
        const periodStart = parseTimestampMs(data.current_period_start, nowMs)
        const periodEnd = parseTimestampMs(data.current_period_end, nowMs + 30 * 24 * 60 * 60 * 1000)
        const cancelAtPeriodEnd = eventType === 'subscription.canceled' ? true : Boolean(data.cancel_at_period_end)
        const mappedStatus = mapPolarSubscriptionStatus(data.status, cancelAtPeriodEnd, periodEnd, nowMs)
        const monthlySecondsLimit = mappedStatus === 'active' ? PLAN_CATALOG.pro.seconds : 0

        await upsertPolarSubscriptionEntitlement(db, {
          userId,
          plan: 'pro',
          status: mappedStatus,
          monthlySecondsLimit,
          externalCustomerId: polarCustomerId,
          externalSubscriptionId: data.id ?? null,
          periodStart,
          periodEnd,
          cancelAtPeriodEnd,
          nowMs,
        })
      } else if (eventType === 'subscription.revoked') {
        await revokePolarSubscriptionEntitlement(db, userId, nowMs)
      } else if (eventType === 'order.paid' && data.id) {
        const metaPlan = isBillingPlanKey(data.metadata?.plan) ? data.metadata.plan : null
        const matchedPlan = resolvePlanByProductId(this.env, data.product_id) ?? metaPlan
        if (matchedPlan === 'topup_5h' || matchedPlan === 'topup_20h') {
          await grantTopupCredits(db, {
            userId,
            seconds: PLAN_CATALOG[matchedPlan].seconds,
            ledgerId: `polar_order:${data.id}`,
            externalCustomerId: polarCustomerId,
            nowMs,
          })
        }
      }
    }

    await db
      .prepare('INSERT OR IGNORE INTO billing_webhook_events (webhook_id, event_type, processed_at) VALUES (?, ?, ?)')
      .bind(webhookId, eventType, nowMs)
      .run()

    return { ok: true, status: 202, eventType }
  }
}
