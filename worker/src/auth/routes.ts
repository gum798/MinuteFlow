import { getAuthSecret, isBillingEnabled, isDevAuthEcho, type Env } from '../env'
import { generateOtpCode, randomHex, sha256Hex, signJwt, verifyJwt } from './jwt'
import { ensureBetaEntitlement, ensureFreeTrialEntitlement, getEntitlementSnapshot } from '../entitlements/service'

export const SESSION_COOKIE = 'mf_session'
const OAUTH_STATE_COOKIE = 'mf_oauth_state'
const SESSION_TTL_SEC = 30 * 24 * 60 * 60 // 30일
const OTP_TTL_MS = 10 * 60 * 1000 // 10분
const LIVE_TICKET_TTL_SEC = 60

export interface SessionUser {
  userId: string
  email: string
}

interface UserRow {
  id: string
  email: string
  name: string | null
  avatar_url: string | null
  google_sub: string | null
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    if (k) out[k] = decodeURIComponent(v)
  }
  return out
}

function buildCookie(name: string, value: string, maxAgeSec: number, isSecure: boolean): string {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ]
  if (isSecure) attrs.push('Secure')
  return attrs.join('; ')
}

function json(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify(data), { status, headers })
}

export async function extractSessionUser(req: Request, env: Env): Promise<SessionUser | null> {
  const auth = req.headers.get('Authorization')
  let token: string | null = null
  if (auth?.startsWith('Bearer ')) {
    token = auth.slice(7).trim()
  } else {
    const cookies = parseCookies(req.headers.get('Cookie'))
    token = cookies[SESSION_COOKIE] ?? null
  }
  if (!token) return null
  const claims = await verifyJwt(token, getAuthSecret(env))
  if (!claims || claims.typ !== 'session' || !claims.email) return null
  return { userId: claims.sub, email: String(claims.email) }
}

async function issueSession(
  env: Env,
  user: UserRow,
): Promise<{ token: string; cookie: string; entitlement: Awaited<ReturnType<typeof getEntitlementSnapshot>> }> {
  const billingEnabled = isBillingEnabled(env)
  if (billingEnabled) await ensureFreeTrialEntitlement(env.DB, user.id)
  else await ensureBetaEntitlement(env.DB, user.id)
  const entitlement = await getEntitlementSnapshot(env.DB, user.id, billingEnabled)
  const sessionId = crypto.randomUUID()
  const now = Date.now()
  await env.DB
    .prepare('INSERT INTO auth_sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(sessionId, user.id, now + SESSION_TTL_SEC * 1000, now)
    .run()
  const token = await signJwt(
    { sub: user.id, email: user.email, sid: sessionId, typ: 'session' },
    getAuthSecret(env),
    SESSION_TTL_SEC,
    now,
  )
  const isSecure = env.APP_ORIGIN.startsWith('https://')
  return { token, cookie: buildCookie(SESSION_COOKIE, token, SESSION_TTL_SEC, isSecure), entitlement }
}

async function upsertUserByEmail(env: Env, email: string, profile?: { name?: string; avatarUrl?: string; googleSub?: string }): Promise<UserRow> {
  const normalized = email.trim().toLowerCase()
  const existing = await env.DB
    .prepare('SELECT id, email, name, avatar_url, google_sub FROM users WHERE email = ?')
    .bind(normalized)
    .first<UserRow>()

  if (existing) {
    if (profile?.name || profile?.avatarUrl || profile?.googleSub) {
      const nextName = profile.name ?? existing.name
      const nextAvatar = profile.avatarUrl ?? existing.avatar_url
      const nextSub = profile.googleSub ?? existing.google_sub
      await env.DB
        .prepare('UPDATE users SET name = ?, avatar_url = ?, google_sub = ? WHERE id = ?')
        .bind(nextName, nextAvatar, nextSub, existing.id)
        .run()
      return { ...existing, name: nextName, avatar_url: nextAvatar, google_sub: nextSub }
    }
    return existing
  }

  const user: UserRow = {
    id: crypto.randomUUID(),
    email: normalized,
    name: profile?.name ?? normalized.split('@')[0],
    avatar_url: profile?.avatarUrl ?? null,
    google_sub: profile?.googleSub ?? null,
  }
  await env.DB
    .prepare('INSERT INTO users (id, email, name, avatar_url, google_sub, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(user.id, user.email, user.name, user.avatar_url, user.google_sub, Date.now())
    .run()
  return user
}

async function sendOtpEmail(env: Env, email: string, code: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) return false
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.RESEND_FROM_EMAIL || 'MinuteFlow <onboarding@resend.dev>',
        to: [email],
        subject: `[MinuteFlow] 로그인 인증 코드: ${code}`,
        text: `MinuteFlow 로그인 인증 코드는 ${code} 입니다. (10분간 유효)`,
      }),
    })
    return res.ok
  } catch {
    return false
  }
}

export async function handleAuthRoute(req: Request, url: URL, env: Env): Promise<Response | null> {
  const path = url.pathname

  if (path === '/v1/auth/me' && req.method === 'GET') {
    const billingEnabled = isBillingEnabled(env)
    const session = await extractSessionUser(req, env)
    if (!session) return json({ authenticated: false, billingEnabled, googleEnabled: Boolean(env.GOOGLE_CLIENT_ID) })
    const user = await env.DB
      .prepare('SELECT id, email, name, avatar_url FROM users WHERE id = ?')
      .bind(session.userId)
      .first<Omit<UserRow, 'google_sub'>>()
    if (!user) return json({ authenticated: false, billingEnabled, googleEnabled: Boolean(env.GOOGLE_CLIENT_ID) })
    const entitlement = await getEntitlementSnapshot(env.DB, user.id, billingEnabled)
    return json({
      authenticated: true,
      billingEnabled,
      googleEnabled: Boolean(env.GOOGLE_CLIENT_ID),
      user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url },
      entitlement,
    })
  }

  if (path === '/v1/auth/email/request' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { email?: string }
    const email = (body.email ?? '').trim().toLowerCase()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: '올바른 이메일 주소를 입력해주세요.' }, 400)
    }
    const code = generateOtpCode()
    const codeHash = await sha256Hex(`${email}:${code}:${getAuthSecret(env)}`)
    const now = Date.now()
    await env.DB
      .prepare('INSERT INTO email_otps (id, email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .bind(crypto.randomUUID(), email, codeHash, now + OTP_TTL_MS, now)
      .run()

    const sent = await sendOtpEmail(env, email, code)
    const echo = isDevAuthEcho(env)
    if (!sent && !echo) {
      return json({ error: '인증 메일을 발송하지 못했습니다. RESEND_API_KEY 또는 DEV_AUTH_ECHO 설정을 확인해주세요.' }, 500)
    }
    return json({ ok: true, email, ...(echo ? { devCode: code } : {}) })
  }

  if (path === '/v1/auth/email/verify' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { email?: string; code?: string }
    const email = (body.email ?? '').trim().toLowerCase()
    const code = (body.code ?? '').trim()
    if (!email || !/^\d{6}$/.test(code)) {
      return json({ error: '이메일과 6자리 인증 코드를 입력해주세요.' }, 400)
    }

    const row = await env.DB
      .prepare(
        `SELECT id, code_hash, expires_at, attempts
         FROM email_otps
         WHERE email = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .bind(email)
      .first<{ id: string; code_hash: string; expires_at: number; attempts: number }>()

    if (!row || row.expires_at < Date.now()) {
      return json({ error: '인증 코드가 만료되었거나 존재하지 않습니다.' }, 400)
    }
    if (row.attempts >= 5) {
      return json({ error: '입력 시도가 너무 많습니다. 새 코드를 요청해주세요.' }, 429)
    }

    const expected = await sha256Hex(`${email}:${code}:${getAuthSecret(env)}`)
    if (expected !== row.code_hash) {
      await env.DB.prepare('UPDATE email_otps SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run()
      return json({ error: '인증 코드가 일치하지 않습니다.' }, 400)
    }

    await env.DB.prepare('DELETE FROM email_otps WHERE email = ?').bind(email).run()
    const user = await upsertUserByEmail(env, email)
    const { token, cookie, entitlement } = await issueSession(env, user)
    return json(
      {
        token,
        user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url },
        entitlement,
      },
      200,
      { 'Set-Cookie': cookie },
    )
  }

  if (path === '/v1/auth/google/start' && req.method === 'GET') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return json({ error: 'Google OAuth가 아직 설정되지 않았습니다. 이메일 코드 로그인을 이용해주세요.' }, 501)
    }
    const state = randomHex(16)
    const redirectUri = `${url.origin}/v1/auth/google/callback`
    const googleUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    googleUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID)
    googleUrl.searchParams.set('redirect_uri', redirectUri)
    googleUrl.searchParams.set('response_type', 'code')
    googleUrl.searchParams.set('scope', 'openid email profile')
    googleUrl.searchParams.set('state', state)
    googleUrl.searchParams.set('prompt', 'select_account')
    const isSecure = url.protocol === 'https:'
    return new Response(null, {
      status: 302,
      headers: {
        Location: googleUrl.toString(),
        'Set-Cookie': buildCookie(OAUTH_STATE_COOKIE, state, 600, isSecure),
      },
    })
  }

  if (path === '/v1/auth/google/callback' && req.method === 'GET') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return json({ error: 'Google OAuth가 설정되지 않았습니다.' }, 501)
    }
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const cookies = parseCookies(req.headers.get('Cookie'))
    if (!code || !state || cookies[OAUTH_STATE_COOKIE] !== state) {
      return json({ error: '잘못된 OAuth 요청입니다.' }, 400)
    }
    const redirectUri = `${url.origin}/v1/auth/google/callback`
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    })
    if (!tokenRes.ok) return json({ error: 'Google 토큰 교환에 실패했습니다.' }, 502)
    const tokenJson = (await tokenRes.json()) as { access_token?: string }
    if (!tokenJson.access_token) return json({ error: 'Google access_token이 없습니다.' }, 502)

    const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    })
    if (!userRes.ok) return json({ error: 'Google 사용자 정보를 가져오지 못했습니다.' }, 502)
    const profile = (await userRes.json()) as { sub?: string; email?: string; name?: string; picture?: string }
    if (!profile.email) return json({ error: 'Google 계정의 이메일을 확인할 수 없습니다.' }, 400)

    const user = await upsertUserByEmail(env, profile.email, {
      name: profile.name,
      avatarUrl: profile.picture,
      googleSub: profile.sub,
    })
    const { token, cookie } = await issueSession(env, user)
    const headers = new Headers({
      Location: `${env.APP_ORIGIN.replace(/\/+$/, '')}/#/settings?auth_token=${encodeURIComponent(token)}`,
    })
    headers.append('Set-Cookie', cookie)
    headers.append('Set-Cookie', buildCookie(OAUTH_STATE_COOKIE, '', 0, url.protocol === 'https:'))
    return new Response(null, { status: 302, headers })
  }

  if (path === '/v1/auth/logout' && req.method === 'POST') {
    const isSecure = env.APP_ORIGIN.startsWith('https://')
    return json({ ok: true }, 200, { 'Set-Cookie': buildCookie(SESSION_COOKIE, '', 0, isSecure) })
  }

  if (path === '/v1/live/ticket' && req.method === 'POST') {
    const session = await extractSessionUser(req, env)
    if (!session) return json({ error: '로그인이 필요합니다.' }, 401)
    const entitlement = await getEntitlementSnapshot(env.DB, session.userId, isBillingEnabled(env))
    if (!entitlement.canStartLive) {
      return json({ error: '사용 가능한 실시간 AI 시간이 없습니다.', entitlement }, 402)
    }
    const sid = crypto.randomUUID()
    const ticket = await signJwt(
      { sub: session.userId, email: session.email, sid, typ: 'live_ticket' },
      getAuthSecret(env),
      LIVE_TICKET_TTL_SEC,
    )
    return json({ ticket, sessionId: sid, remainingSec: entitlement.remainingSec })
  }

  return null
}
