import { isBillingEnabled, isMockProviders, type Env } from './env'
import { extractSessionUser, handleAuthRoute } from './auth/routes'
import { handleBillingRoute } from './billing/routes'
import { GeminiAiProvider, MockAiProvider } from './copilot/geminiClient'
import { getEntitlementSnapshot } from './entitlements/service'

export { CopilotSessionDO } from './session/CopilotSessionDO'

function corsHeaders(req: Request, env: Env): Headers {
  const origin = req.headers.get('Origin') ?? ''
  const allowed = env.APP_ORIGIN
  const headers = new Headers()
  if (
    origin &&
    (origin === allowed ||
      origin.endsWith('.minuteflow.pages.dev') ||
      origin.startsWith('http://localhost:') ||
      origin.startsWith('http://127.0.0.1:'))
  ) {
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Allow-Credentials', 'true')
    headers.set('Vary', 'Origin')
  } else if (allowed) {
    headers.set('Access-Control-Allow-Origin', allowed)
  }
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  return headers
}

function withCors(res: Response, cors: Headers): Response {
  const next = new Response(res.body, res)
  cors.forEach((v, k) => next.headers.set(k, v))
  return next
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const cors = corsHeaders(request, env)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors })
    }

    if (url.pathname === '/v1/health' && request.method === 'GET') {
      return withCors(
        new Response(
          JSON.stringify({
            ok: true,
            billingEnabled: isBillingEnabled(env),
            mockProviders: isMockProviders(env),
          }),
          { headers: { 'Content-Type': 'application/json; charset=utf-8' } },
        ),
        cors,
      )
    }

    // WebSocket 세션 업그레이드 (브라우저 WS 핸드셰이크는 CORS 헤더를 쓰지 않음)
    if (url.pathname === '/v1/live/session') {
      const upgrade = request.headers.get('Upgrade')
      if (upgrade !== 'websocket') {
        return withCors(new Response('Expected Upgrade: websocket', { status: 426 }), cors)
      }
      const ticket = url.searchParams.get('ticket') ?? ''
      const sidHint = ticket.split('.')[1] ?? crypto.randomUUID()
      const id = env.COPILOT_SESSION.idFromName(sidHint.slice(0, 64))
      return env.COPILOT_SESSION.get(id).fetch(request)
    }

    const authRes = await handleAuthRoute(request, url, env)
    if (authRes) {
      // 302 OAuth 리다이렉트는 그대로 반환 (Set-Cookie 보존)
      if (authRes.status >= 300 && authRes.status < 400) return authRes
      return withCors(authRes, cors)
    }

    const billingRes = await handleBillingRoute(request, url, env)
    if (billingRes) {
      return withCors(billingRes, cors)
    }

    if (url.pathname === '/v1/summarize' && request.method === 'POST') {
      const session = await extractSessionUser(request, env)
      if (!session) {
        return withCors(
          new Response(JSON.stringify({ error: '로그인이 필요합니다.' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }),
          cors,
        )
      }
      const entitlement = await getEntitlementSnapshot(env.DB, session.userId, isBillingEnabled(env))
      if (!entitlement.canStartLive && isBillingEnabled(env)) {
        return withCors(
          new Response(JSON.stringify({ error: '유료 플랜이 필요합니다.' }), {
            status: 402,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }),
          cors,
        )
      }
      const body = (await request.json().catch(() => ({}))) as { prompt?: string }
      if (!body.prompt?.trim()) {
        return withCors(
          new Response(JSON.stringify({ error: 'prompt가 비어 있습니다.' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }),
          cors,
        )
      }
      try {
        const provider = env.GEMINI_API_KEY
          ? new GeminiAiProvider(env.GEMINI_API_KEY)
          : new MockAiProvider()
        const markdown = await provider.summarize(body.prompt)
        return withCors(
          new Response(
            JSON.stringify({
              markdown,
              provider: env.GEMINI_API_KEY ? 'gemini-cloud' : 'mock-cloud',
            }),
            { headers: { 'Content-Type': 'application/json; charset=utf-8' } },
          ),
          cors,
        )
      } catch (e) {
        const message = e instanceof Error ? e.message : '요약 요청 실패'
        return withCors(
          new Response(JSON.stringify({ error: message }), {
            status: 502,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }),
          cors,
        )
      }
    }

    return withCors(new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 }), cors)
  },
}
