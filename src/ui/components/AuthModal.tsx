import { useEffect, useState } from 'react'
import { requestEmailOtp, startGoogleLogin, verifyEmailOtp, getApiBaseUrl } from '../../core/auth/client'
import { IconClose, IconGoogle } from './Icons'

export function AuthModal({
  open,
  googleEnabled,
  onClose,
  onAuthenticated,
}: {
  open: boolean
  googleEnabled: boolean
  onClose: () => void
  onAuthenticated?: () => void
}) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [devCode, setDevCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null
  const apiConfigured = Boolean(getApiBaseUrl())

  async function onRequestCode() {
    setBusy(true)
    setError(null)
    const res = await requestEmailOtp(email)
    setBusy(false)
    if (!res.ok) {
      setError(res.error ?? '코드 요청에 실패했습니다.')
      return
    }
    setDevCode(res.devCode ?? null)
    if (res.devCode) setCode(res.devCode)
    setStep('code')
  }

  async function onVerifyCode() {
    setBusy(true)
    setError(null)
    const res = await verifyEmailOtp(email, code)
    setBusy(false)
    if (!res.ok) {
      setError(res.error ?? '인증에 실패했습니다.')
      return
    }
    setStep('email')
    setCode('')
    setDevCode(null)
    onAuthenticated?.()
    onClose()
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="실시간 AI 로그인" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 8 }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>실시간 AI 로그인</h2>
          <button type="button" className="btn btn-ghost btn-sm" aria-label="닫기" onClick={onClose} style={{ padding: '0 8px' }}>
            <IconClose size={16} />
          </button>
        </div>
        <p className="hint" style={{ marginTop: 0, marginBottom: 16 }}>
          기존 로컬 녹음·Whisper·요약은 로그인 없이 무료로 계속 쓸 수 있습니다. 로그인하면 실시간 STT·팩트체크·대화 도움 기능을 바로 사용할 수 있습니다.
        </p>

        {!apiConfigured && (
          <div className="alert alert-warn">
            실시간 AI 백엔드 주소가 설정되지 않았습니다. 설정 → 고급 설정에서 서버 주소를 입력해주세요.
          </div>
        )}

        {error && <div className="alert alert-err" role="alert">{error}</div>}

        <button
          type="button"
          className="btn btn-outline"
          style={{ width: '100%', justifyContent: 'center', marginBottom: 14 }}
          disabled={!apiConfigured || !googleEnabled}
          onClick={() => startGoogleLogin()}
        >
          <IconGoogle size={16} />
          <span>{googleEnabled ? 'Google 계정으로 계속하기' : 'Google 로그인 (서버 키 설정 후 활성화)'}</span>
        </button>

        <div style={{ borderTop: '1px solid var(--border-soft)', margin: '4px 0 14px', paddingTop: 14 }}>
          {step === 'email' ? (
            <form
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              onSubmit={e => { e.preventDefault(); if (email.trim() && apiConfigured && !busy) void onRequestCode() }}
            >
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor="auth-email">이메일 인증 코드 로그인</label>
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  className="input"
                  placeholder="you@example.com"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                style={{ width: '100%' }}
                disabled={busy || !apiConfigured || !email.trim()}
              >
                {busy ? '요청 중…' : '6자리 인증 코드 받기'}
              </button>
            </form>
          ) : (
            <form
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              onSubmit={e => { e.preventDefault(); if (code.length === 6 && !busy) void onVerifyCode() }}
            >
              {devCode && (
                <div className="alert alert-warn" style={{ marginBottom: 0 }}>
                  개발 모드 인증 코드: <strong>{devCode}</strong>
                </div>
              )}
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor="auth-code">{email} 로 보낸 6자리 코드</label>
                <input
                  id="auth-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="input"
                  placeholder="123456"
                  style={{ fontVariantNumeric: 'tabular-nums', letterSpacing: '0.18em', fontWeight: 700, textAlign: 'center' }}
                  value={code}
                  onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStep('email')}>이메일 변경</button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  disabled={busy || code.length !== 6}
                >
                  {busy ? '확인 중…' : '로그인 확인'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
