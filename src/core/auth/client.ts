import { loadSettings } from '../settings'

const TOKEN_STORAGE_KEY = 'minuteflow.auth.token'

export interface AuthUser {
  id: string
  email: string
  name: string | null
  avatarUrl: string | null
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
  cancelAtPeriodEnd?: boolean
  hasCustomerPortal?: boolean
}

export interface AuthState {
  checked: boolean
  loading: boolean
  authenticated: boolean
  billingEnabled: boolean
  googleEnabled: boolean
  user: AuthUser | null
  entitlement: EntitlementSnapshot | null
  error: string | null
}

const INITIAL: AuthState = {
  checked: false,
  loading: false,
  authenticated: false,
  billingEnabled: false,
  googleEnabled: false,
  user: null,
  entitlement: null,
  error: null,
}

let state: AuthState = INITIAL
const listeners = new Set<() => void>()

function emit(patch: Partial<AuthState>): void {
  state = { ...state, ...patch }
  for (const l of [...listeners]) l()
}

export function subscribeAuth(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function getAuthState(): AuthState {
  return state
}

export function getApiBaseUrl(): string {
  const configured = loadSettings().copilotApiUrl?.trim() ?? ''
  const fallback = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? ''
  return (configured || fallback).replace(/\/+$/, '')
}

function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY)
  } catch {
    return null
  }
}

function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token)
    else localStorage.removeItem(TOKEN_STORAGE_KEY)
  } catch {
    // ignore storage failures
  }
}

export function getAuthHeaders(): Record<string, string> {
  const token = getStoredToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export function consumeAuthHashToken(): boolean {
  if (typeof window === 'undefined') return false
  const hash = window.location.hash

  // 1) Hash-route query: #/settings?auth_token=<jwt>
  if (hash && hash.includes('?')) {
    const qIdx = hash.indexOf('?')
    const hashPath = hash.slice(0, qIdx)
    const hashParams = new URLSearchParams(hash.slice(qIdx + 1))
    const token = hashParams.get('auth_token')
    if (token) {
      setStoredToken(token)
      hashParams.delete('auth_token')
      const nextQs = hashParams.toString()
      const nextHash = nextQs ? `${hashPath}?${nextQs}` : hashPath
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`)
      return true
    }
  }

  // 2) Legacy bare hash: #auth_token=<jwt>
  if (hash && !hash.startsWith('#/') && hash.includes('auth_token=')) {
    const params = new URLSearchParams(hash.replace(/^#/, ''))
    const token = params.get('auth_token')
    if (token) {
      setStoredToken(token)
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/settings`)
      return true
    }
  }

  // 3) Query-string fallback: ?auth_token=<jwt>
  if (window.location.search && window.location.search.includes('auth_token=')) {
    const searchParams = new URLSearchParams(window.location.search)
    const token = searchParams.get('auth_token')
    if (token) {
      setStoredToken(token)
      searchParams.delete('auth_token')
      const nextSearch = searchParams.toString()
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`,
      )
      return true
    }
  }

  return false
}

export async function refreshAuth(): Promise<AuthState> {
  const base = getApiBaseUrl()
  if (!base) {
    emit({ checked: true, loading: false, authenticated: false, user: null, entitlement: null, error: null })
    return state
  }
  emit({ loading: true, error: null })
  try {
    const res = await fetch(`${base}/v1/auth/me`, {
      credentials: 'include',
      headers: getAuthHeaders(),
    })
    if (!res.ok) {
      emit({ checked: true, loading: false, authenticated: false, user: null, entitlement: null, error: `서버 응답 오류 (${res.status})` })
      return state
    }
    const data = (await res.json()) as {
      authenticated?: boolean
      billingEnabled?: boolean
      googleEnabled?: boolean
      user?: AuthUser
      entitlement?: EntitlementSnapshot
    }
    emit({
      checked: true,
      loading: false,
      authenticated: Boolean(data.authenticated && data.user),
      billingEnabled: Boolean(data.billingEnabled),
      googleEnabled: Boolean(data.googleEnabled),
      user: data.user ?? null,
      entitlement: data.entitlement ?? null,
      error: null,
    })
  } catch {
    emit({ checked: true, loading: false, error: '실시간 AI 서버에 연결하지 못했습니다.' })
  }
  return state
}

export async function requestEmailOtp(email: string): Promise<{ ok: boolean; devCode?: string; error?: string }> {
  const base = getApiBaseUrl()
  if (!base) return { ok: false, error: '백엔드 API 주소가 설정되지 않았습니다. (설정 → 고급 설정)' }
  try {
    const res = await fetch(`${base}/v1/auth/email/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; devCode?: string; error?: string }
    if (!res.ok) return { ok: false, error: data.error ?? `요청 실패 (${res.status})` }
    return { ok: true, devCode: data.devCode }
  } catch {
    return { ok: false, error: '서버에 연결하지 못했습니다.' }
  }
}

export async function verifyEmailOtp(email: string, code: string): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBaseUrl()
  if (!base) return { ok: false, error: '백엔드 API 주소가 설정되지 않았습니다.' }
  try {
    const res = await fetch(`${base}/v1/auth/email/verify`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code }),
    })
    const data = (await res.json().catch(() => ({}))) as {
      token?: string
      user?: AuthUser
      entitlement?: EntitlementSnapshot
      error?: string
    }
    if (!res.ok || !data.user) {
      return { ok: false, error: data.error ?? `인증 실패 (${res.status})` }
    }
    if (data.token) setStoredToken(data.token)
    emit({
      checked: true,
      loading: false,
      authenticated: true,
      user: data.user,
      entitlement: data.entitlement ?? null,
      error: null,
    })
    return { ok: true }
  } catch {
    return { ok: false, error: '서버에 연결하지 못했습니다.' }
  }
}

export function startGoogleLogin(): void {
  const base = getApiBaseUrl()
  if (!base) return
  window.location.href = `${base}/v1/auth/google/start`
}

export async function logout(): Promise<void> {
  const base = getApiBaseUrl()
  setStoredToken(null)
  if (base) {
    try {
      await fetch(`${base}/v1/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders(),
      })
    } catch {
      // ignore network error on logout
    }
  }
  emit({ authenticated: false, user: null, entitlement: null, error: null })
}

export function updateEntitlementRemaining(remainingSec: number): void {
  if (!state.entitlement) return
  emit({
    entitlement: {
      ...state.entitlement,
      remainingSec,
      canStartLive: state.entitlement.status === 'active' && remainingSec > 0,
    },
  })
}

export function __resetAuthForTests(): void {
  state = INITIAL
  listeners.clear()
}
