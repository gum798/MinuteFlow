export interface Env {
  DB: D1Database
  COPILOT_SESSION: DurableObjectNamespace
  APP_ORIGIN: string
  BILLING_ENABLED?: string
  DEV_AUTH_ECHO?: string
  DEV_MOCK_PROVIDERS?: string
  AUTH_SECRET?: string
  DEEPGRAM_API_KEY?: string
  GEMINI_API_KEY?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  RESEND_API_KEY?: string
  RESEND_FROM_EMAIL?: string
  POLAR_ENV?: string
  POLAR_ACCESS_TOKEN?: string
  POLAR_WEBHOOK_SECRET?: string
  POLAR_PRODUCT_PRO_ID?: string
  POLAR_PRODUCT_TOPUP_5H_ID?: string
  POLAR_PRODUCT_TOPUP_20H_ID?: string
  POLAR_API_VERSION?: string
}

export function isBillingEnabled(env: Env): boolean {
  return env.BILLING_ENABLED === 'true'
}

export function isDevAuthEcho(env: Env): boolean {
  return env.DEV_AUTH_ECHO === 'true'
}

export function isMockProviders(env: Env): boolean {
  return env.DEV_MOCK_PROVIDERS === 'true' || !env.DEEPGRAM_API_KEY
}

export function getAuthSecret(env: Env): string {
  return env.AUTH_SECRET || 'minuteflow-dev-secret-change-in-production'
}

export function getPolarBaseUrl(env: Env): string {
  return env.POLAR_ENV === 'production' ? 'https://api.polar.sh' : 'https://sandbox-api.polar.sh'
}

export function getPolarApiVersion(env: Env): string {
  return env.POLAR_API_VERSION || '2026-10'
}

export function isPolarConfigured(env: Env): boolean {
  return Boolean(
    env.POLAR_ACCESS_TOKEN &&
      (env.POLAR_PRODUCT_PRO_ID || env.POLAR_PRODUCT_TOPUP_5H_ID || env.POLAR_PRODUCT_TOPUP_20H_ID),
  )
}
