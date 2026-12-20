import { getApiBaseUrl, getAuthHeaders } from '../auth/client'

export type BillingPlanKey = 'pro' | 'topup_5h' | 'topup_20h'

export interface BillingPlanInfo {
  key: BillingPlanKey
  name: string
  kind: 'subscription' | 'topup'
  priceUsd: number
  intervalLabel: string
  seconds: number
  description: string
  available: boolean
}

export interface BillingPlansResponse {
  billingEnabled: boolean
  polarConfigured: boolean
  polarEnv: 'sandbox' | 'production'
  plans: BillingPlanInfo[]
}

export const FALLBACK_PLANS: BillingPlanInfo[] = [
  {
    key: 'pro',
    name: 'Pro 월 구독',
    kind: 'subscription',
    priceUsd: 12,
    intervalLabel: '월',
    seconds: 12 * 3600,
    description: '월 12시간 실시간 AI STT · 팩트체크 · 대화 도움 · 클라우드 요약',
    available: false,
  },
  {
    key: 'topup_5h',
    name: '+5시간 충전 팩',
    kind: 'topup',
    priceUsd: 6,
    intervalLabel: '1회',
    seconds: 5 * 3600,
    description: '구독 상태와 무관하게 누적되는 5시간 추가 크레딧',
    available: false,
  },
  {
    key: 'topup_20h',
    name: '+20시간 충전 팩',
    kind: 'topup',
    priceUsd: 19,
    intervalLabel: '1회',
    seconds: 20 * 3600,
    description: '구독 상태와 무관하게 누적되는 20시간 대용량 크레딧',
    available: false,
  },
]

export async function fetchBillingPlans(fetchFn: typeof fetch = fetch): Promise<BillingPlansResponse | null> {
  const base = getApiBaseUrl()
  if (!base) return null
  try {
    const res = await fetchFn(`${base}/v1/billing/plans`)
    if (!res.ok) return null
    return (await res.json()) as BillingPlansResponse
  } catch {
    return null
  }
}

export async function createPolarCheckout(
  plan: BillingPlanKey,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; checkoutUrl?: string; error?: string }> {
  const base = getApiBaseUrl()
  if (!base) return { ok: false, error: '백엔드 API 주소가 설정되지 않았습니다.' }
  try {
    const res = await fetchFn(`${base}/v1/billing/checkout`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ plan }),
    })
    const data = (await res.json().catch(() => ({}))) as { checkoutUrl?: string; error?: string }
    if (!res.ok || !data.checkoutUrl) {
      return { ok: false, error: data.error ?? `체크아웃을 생성하지 못했습니다 (${res.status}).` }
    }
    return { ok: true, checkoutUrl: data.checkoutUrl }
  } catch {
    return { ok: false, error: '결제 서버에 연결하지 못했습니다.' }
  }
}

export async function createCustomerPortal(
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; portalUrl?: string; error?: string }> {
  const base = getApiBaseUrl()
  if (!base) return { ok: false, error: '백엔드 API 주소가 설정되지 않았습니다.' }
  try {
    const res = await fetchFn(`${base}/v1/billing/portal`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
    })
    const data = (await res.json().catch(() => ({}))) as { portalUrl?: string; error?: string }
    if (!res.ok || !data.portalUrl) {
      return { ok: false, error: data.error ?? `결제 관리 페이지를 열지 못했습니다 (${res.status}).` }
    }
    return { ok: true, portalUrl: data.portalUrl }
  } catch {
    return { ok: false, error: '결제 서버에 연결하지 못했습니다.' }
  }
}
