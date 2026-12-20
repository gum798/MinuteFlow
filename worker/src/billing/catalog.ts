import { PRO_MONTHLY_LIMIT_SECONDS } from '../entitlements/service'
import type { Env } from '../env'
import type { BillingPlanKey } from './types'

export interface PlanDefinition {
  key: BillingPlanKey
  name: string
  kind: 'subscription' | 'topup'
  priceUsd: number
  intervalLabel: string
  seconds: number
  description: string
}

export const PLAN_CATALOG: Record<BillingPlanKey, PlanDefinition> = {
  pro: {
    key: 'pro',
    name: 'Pro 월 구독',
    kind: 'subscription',
    priceUsd: 12,
    intervalLabel: '월',
    seconds: PRO_MONTHLY_LIMIT_SECONDS,
    description: '월 12시간 실시간 AI STT · 팩트체크 · 대화 도움 · 클라우드 요약',
  },
  topup_5h: {
    key: 'topup_5h',
    name: '+5시간 충전 팩',
    kind: 'topup',
    priceUsd: 6,
    intervalLabel: '1회',
    seconds: 5 * 3600,
    description: '구독 상태와 무관하게 누적되는 5시간 추가 크레딧',
  },
  topup_20h: {
    key: 'topup_20h',
    name: '+20시간 충전 팩',
    kind: 'topup',
    priceUsd: 19,
    intervalLabel: '1회',
    seconds: 20 * 3600,
    description: '구독 상태와 무관하게 누적되는 20시간 대용량 크레딧',
  },
}

export function isBillingPlanKey(value: unknown): value is BillingPlanKey {
  return value === 'pro' || value === 'topup_5h' || value === 'topup_20h'
}

export function resolveProductId(env: Env, plan: BillingPlanKey): string | null {
  switch (plan) {
    case 'pro':
      return env.POLAR_PRODUCT_PRO_ID?.trim() || null
    case 'topup_5h':
      return env.POLAR_PRODUCT_TOPUP_5H_ID?.trim() || null
    case 'topup_20h':
      return env.POLAR_PRODUCT_TOPUP_20H_ID?.trim() || null
  }
}

export function resolvePlanByProductId(env: Env, productId: string | null | undefined): BillingPlanKey | null {
  if (!productId) return null
  if (env.POLAR_PRODUCT_PRO_ID && productId === env.POLAR_PRODUCT_PRO_ID.trim()) return 'pro'
  if (env.POLAR_PRODUCT_TOPUP_5H_ID && productId === env.POLAR_PRODUCT_TOPUP_5H_ID.trim()) return 'topup_5h'
  if (env.POLAR_PRODUCT_TOPUP_20H_ID && productId === env.POLAR_PRODUCT_TOPUP_20H_ID.trim()) return 'topup_20h'
  return null
}

export function listAvailablePlans(env: Env): (PlanDefinition & { available: boolean })[] {
  return (Object.values(PLAN_CATALOG) as PlanDefinition[]).map(plan => ({
    ...plan,
    available: Boolean(env.POLAR_ACCESS_TOKEN && resolveProductId(env, plan.key)),
  }))
}
