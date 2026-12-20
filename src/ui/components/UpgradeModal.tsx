import { useEffect, useState } from 'react'
import {
  FALLBACK_PLANS,
  createCustomerPortal,
  createPolarCheckout,
  fetchBillingPlans,
  type BillingPlanInfo,
  type BillingPlanKey,
} from '../../core/billing/client'
import { IconClose } from './Icons'

export function UpgradeModal({
  open,
  hasCustomerPortal,
  onClose,
  onNavigate,
}: {
  open: boolean
  hasCustomerPortal?: boolean
  onClose: () => void
  onNavigate?: (url: string) => void
}) {
  const [plans, setPlans] = useState<BillingPlanInfo[]>(FALLBACK_PLANS)
  const [polarConfigured, setPolarConfigured] = useState(true)
  const [polarEnv, setPolarEnv] = useState<'sandbox' | 'production'>('sandbox')
  const [busyPlan, setBusyPlan] = useState<BillingPlanKey | 'portal' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError(null)
    void fetchBillingPlans().then(data => {
      if (cancelled || !data) return
      setPlans(data.plans.length > 0 ? data.plans : FALLBACK_PLANS)
      setPolarConfigured(data.polarConfigured)
      setPolarEnv(data.polarEnv)
    })
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  if (!open) return null

  const go = (url: string) => {
    if (onNavigate) onNavigate(url)
    else window.location.assign(url)
  }

  async function onSelectPlan(plan: BillingPlanKey) {
    setBusyPlan(plan)
    setError(null)
    const res = await createPolarCheckout(plan)
    setBusyPlan(null)
    if (!res.ok || !res.checkoutUrl) {
      setError(res.error ?? '체크아웃 페이지를 열지 못했습니다.')
      return
    }
    go(res.checkoutUrl)
  }

  async function onOpenPortal() {
    setBusyPlan('portal')
    setError(null)
    const res = await createCustomerPortal()
    setBusyPlan(null)
    if (!res.ok || !res.portalUrl) {
      setError(res.error ?? '고객 포털을 열지 못했습니다.')
      return
    }
    go(res.portalUrl)
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="플랜 업그레이드 및 시간 충전" onClick={onClose}>
      <div className="modal-card modal-card--wide" onClick={e => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>실시간 AI 플랜 · 시간 충전</h2>
            {polarEnv === 'sandbox' && <span className="badge badge-warn">Sandbox</span>}
          </div>
          <button type="button" className="btn btn-ghost btn-sm" aria-label="닫기" onClick={onClose} style={{ padding: '0 8px' }}>
            <IconClose size={16} />
          </button>
        </div>
        <p className="hint" style={{ marginTop: 0, marginBottom: 16 }}>
          기존 로컬 녹음·Whisper·BYOK 요약은 계속 무료입니다. 결제는 Polar(MoR)를 통해 안전하게 처리됩니다.
        </p>

        {!polarConfigured && (
          <div className="alert alert-warn">
            현재 서버에 Polar 상품/토큰 설정이 완료되지 않았습니다. 관리자에게 Polar 키 설정을 요청해주세요.
          </div>
        )}
        {error && <div className="alert alert-err" role="alert">{error}</div>}

        <div className="plan-grid">
          {plans.map(plan => (
            <div key={plan.key} className={`plan-card${plan.kind === 'subscription' ? ' plan-card--featured' : ''}`}>
              <div className="row" style={{ alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: 15 }}>{plan.name}</h3>
                <span className={`badge ${plan.kind === 'subscription' ? 'badge-accent' : 'badge-gray'}`}>
                  {plan.kind === 'subscription' ? '추천' : '충전'}
                </span>
              </div>
              <p className="plan-price">
                ${plan.priceUsd}
                <span className="muted"> / {plan.intervalLabel}</span>
              </p>
              <p className="hint" style={{ margin: '0 0 12px', lineHeight: 1.5 }}>{plan.description}</p>
              <button
                type="button"
                className={plan.kind === 'subscription' ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                style={{ width: '100%', justifyContent: 'center', marginTop: 'auto' }}
                disabled={busyPlan !== null || (!plan.available && !polarConfigured)}
                onClick={() => void onSelectPlan(plan.key)}
              >
                {busyPlan === plan.key ? '결제 페이지 이동 중…' : plan.kind === 'subscription' ? 'Pro 구독하기' : '충전하기'}
              </button>
            </div>
          ))}
        </div>

        {hasCustomerPortal && (
          <div style={{ borderTop: '1px solid var(--border-soft)', marginTop: 16, paddingTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busyPlan !== null}
              onClick={() => void onOpenPortal()}
            >
              {busyPlan === 'portal' ? '포털 여는 중…' : '구독·영수증 관리 (Polar)'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
