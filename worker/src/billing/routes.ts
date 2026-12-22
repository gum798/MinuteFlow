import { extractSessionUser } from '../auth/routes'
import { isBillingEnabled, isPolarConfigured, type Env } from '../env'
import { isBillingPlanKey, listAvailablePlans } from './catalog'
import { PolarBillingAdapter } from './polarAdapter'

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

export async function handleBillingRoute(req: Request, url: URL, env: Env): Promise<Response | null> {
  const path = url.pathname

  if (path === '/v1/billing/plans' && req.method === 'GET') {
    return json({
      billingEnabled: isBillingEnabled(env),
      polarConfigured: isPolarConfigured(env),
      polarEnv: env.POLAR_ENV === 'production' ? 'production' : 'sandbox',
      plans: listAvailablePlans(env),
    })
  }

  if (path === '/v1/billing/checkout' && req.method === 'POST') {
    const session = await extractSessionUser(req, env)
    if (!session) return json({ error: '로그인이 필요합니다.' }, 401)
    if (!isPolarConfigured(env)) {
      return json({ error: 'Polar 결제가 아직 설정되지 않았습니다.' }, 503)
    }

    const body = (await req.json().catch(() => ({}))) as { plan?: unknown }
    if (!isBillingPlanKey(body.plan)) {
      return json({ error: '유효하지 않은 요금제입니다.' }, 400)
    }

    const appOrigin = env.APP_ORIGIN.replace(/\/+$/, '')
    const adapter = new PolarBillingAdapter(env)
    try {
      const result = await adapter.createCheckout({
        userId: session.userId,
        email: session.email,
        plan: body.plan,
        successUrl: `${appOrigin}/?billing=success&checkout_id={CHECKOUT_ID}#/settings`,
        cancelUrl: `${appOrigin}/?billing=canceled#/settings`,
      })
      return json(result)
    } catch (e) {
      const message = e instanceof Error ? e.message : '결제 세션 생성 실패'
      return json({ error: message }, 502)
    }
  }

  if (path === '/v1/billing/portal' && req.method === 'POST') {
    const session = await extractSessionUser(req, env)
    if (!session) return json({ error: '로그인이 필요합니다.' }, 401)
    if (!env.POLAR_ACCESS_TOKEN) {
      return json({ error: 'Polar 결제가 아직 설정되지 않았습니다.' }, 503)
    }

    const row = await env.DB
      .prepare('SELECT external_customer_id FROM entitlements WHERE user_id = ?')
      .bind(session.userId)
      .first<{ external_customer_id: string | null }>()

    const appOrigin = env.APP_ORIGIN.replace(/\/+$/, '')
    const adapter = new PolarBillingAdapter(env)
    try {
      const portalUrl = await adapter.createCustomerPortalUrl(
        session.userId,
        `${appOrigin}/#/settings`,
        row?.external_customer_id ? { polarCustomerId: row.external_customer_id } : undefined,
      )
      return json({ portalUrl })
    } catch (e) {
      const message = e instanceof Error ? e.message : '고객 포털 세션 생성 실패'
      return json({ error: message }, 502)
    }
  }

  if ((path === '/v1/billing/webhook' || path === '/v1/webhooks/polar') && req.method === 'POST') {
    const adapter = new PolarBillingAdapter(env)
    const result = await adapter.handleWebhook(req, env.DB)
    return json(
      { ok: result.ok, eventType: result.eventType, duplicate: result.duplicate, message: result.message },
      result.status,
    )
  }

  return null
}
