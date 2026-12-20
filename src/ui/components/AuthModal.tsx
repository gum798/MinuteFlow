import { useState } from 'react'
import { requestEmailOtp, startGoogleLogin, verifyEmailOtp, getApiBaseUrl } from '../../core/auth/client'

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
    <div className="modal-backdrop" role="dialog" aria-label="실시간 AI 로그인" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>실시간 AI 로그인</h2>
          <button type="button" className="btn btn-ghost btn-sm" aria-label="닫기" onClick={onClose}>×</button>
        </div>
        <p className="hint" style={{ marginTop: 0, marginBottom: 14 }}>
          기존 로컬 녹음·Whisper·요약은 로그인 없이 무료로 계속 쓸 수 있습니다. 실시간 AI 코파일럿(베타)은 로그인 시 월 10시간 무료로 제공됩니다.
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
          style={{ width: '100%', justifyContent: 'center', marginBottom: 12 }}
          disabled={!apiConfigured || !googleEnabled}
          onClick={() => startGoogleLogin()}
        >
          {googleEnabled ? 'Google 계정으로 계속하기' : 'Google 로그인 (서버 키 설정 후 활성화)'}
        </button>

        <div style={{ borderTop: '1px solid var(--border-soft)', margin: '12px 0', paddingTop: 12 }}>
          {step === 'email' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label htmlFor="auth-email" className="hint">이메일 인증 코드 로그인</label>
              <input
                id="auth-email"
                type="email"
                className="input"
                placeholder="you@example.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !apiConfigured || !email.trim()}
                onClick={() => void onRequestCode()}
              >
                {busy ? '요청 중…' : '6자리 인증 코드 받기'}
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {devCode && (
                <div className="alert alert-warn" style={{ marginBottom: 4 }}>
                  개발 모드 인증 코드: <strong>{devCode}</strong>
                </div>
              )}
              <label htmlFor="auth-code" className="hint">{email} 로 보낸 6자리 코드</label>
              <input
                id="auth-code"
                type="text"
                inputMode="numeric"
                maxLength={6}
                className="input"
                placeholder="123456"
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStep('email')}>이메일 변경</button>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  disabled={busy || code.length !== 6}
                  onClick={() => void onVerifyCode()}
                >
                  {busy ? '확인 중…' : '로그인 확인'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
