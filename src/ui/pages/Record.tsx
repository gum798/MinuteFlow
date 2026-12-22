import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { getSpeechRecognitionCtor } from '../../core/stt/webSpeech'
import { formatTimestamp } from '../../core/format'
import {
  subscribeRecording, getRecordingState, startRecording, stopRecording, getLastSessionParts,
} from '../../core/recorder/session'
import { loadSettings, saveSettings } from '../../core/settings'
import { enqueue, runFinalPipeline } from '../../core/pipeline'
import { subscribeAuth, getAuthState, refreshAuth, getApiBaseUrl } from '../../core/auth/client'
import {
  subscribeCopilot, getCopilotState, askCopilot, pinLiveInsight, dismissLiveInsight,
  updateLiveCopilotConfig, sendMockUtterance,
} from '../../core/copilot/store'
import type { CopilotIntensity, CopilotMode } from '../../core/types'
import { InsightCard, InsightPendingCard } from '../components/InsightCard'
import { AuthModal } from '../components/AuthModal'
import { UpgradeModal } from '../components/UpgradeModal'
import { IconMic, IconSend } from '../components/Icons'

const MODE_OPTIONS: { value: CopilotMode; label: string }[] = [
  { value: 'meeting', label: '회의' },
  { value: 'sales', label: '영업·협상' },
  { value: 'interview', label: '면접' },
  { value: 'lecture', label: '강의·학습' },
  { value: 'general', label: '자유 대화' },
]

const INTENSITY_OPTIONS: { value: CopilotIntensity; label: string }[] = [
  { value: 'quiet', label: '조용함' },
  { value: 'balanced', label: '보통' },
  { value: 'active', label: '적극적' },
]

type InsightFilter = 'all' | 'factcheck' | 'assist' | 'pinned'

// 방어: 부분 모킹된 테스트 환경(Record.autopipeline.test.tsx 등)에서도 안전하게 동작
function useSafeCopilot() {
  return useSyncExternalStore(subscribeCopilot, getCopilotState)
}

export default function Record() {
  const { phase, error, elapsedSec, interim, finals } =
    useSyncExternalStore(subscribeRecording, getRecordingState)
  const auth = useSyncExternalStore(subscribeAuth, getAuthState)
  const copilot = useSafeCopilot()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const autoStartedRef = useRef(false)

  const initialSettings = loadSettings()
  const [recMode, setRecMode] = useState<'free' | 'pro'>(() =>
    searchParams.get('mode') === 'pro' ? 'pro' : 'free',
  )
  const [copilotMode, setCopilotMode] = useState<CopilotMode>(initialSettings.copilotMode)
  const [intensity, setIntensity] = useState<CopilotIntensity>(initialSettings.copilotIntensity)
  const [captureTabAudio, setCaptureTabAudio] = useState<boolean>(initialSettings.captureTabAudio)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false)
  const [askInput, setAskInput] = useState('')
  const [mockInput, setMockInput] = useState('')
  const [insightFilter, setInsightFilter] = useState<InsightFilter>('all')
  const [mobileTab, setMobileTab] = useState<'insights' | 'transcript'>('insights')

  const sttCtor = getSpeechRecognitionCtor()
  const apiConfigured = Boolean(getApiBaseUrl())

  const urlMode = searchParams.get('mode')
  useEffect(() => {
    if (urlMode === 'pro') setRecMode('pro')
    else if (urlMode === 'free') setRecMode('free')
  }, [urlMode])

  useEffect(() => {
    if (
      searchParams.get('autostart') === '1' &&
      !autoStartedRef.current &&
      getRecordingState().phase === 'idle'
    ) {
      autoStartedRef.current = true
      void startRecording()
    }
  }, [])

  useEffect(() => {
    if (apiConfigured && !auth.checked && !auth.loading) {
      void refreshAuth()
    }
  }, [apiConfigured, auth.checked, auth.loading])

  function onSelectPro() {
    setRecMode('pro')
  }

  async function onStart() {
    if (recMode === 'pro') {
      if (!auth.authenticated) {
        setAuthModalOpen(true)
        return
      }
      if (auth.entitlement && !auth.entitlement.canStartLive) {
        setUpgradeModalOpen(true)
        return
      }
      saveSettings({ copilotMode, copilotIntensity: intensity, captureTabAudio })
      await startRecording({ livePro: true, mode: copilotMode, intensity, captureTabAudio })
      return
    }
    await startRecording()
  }

  async function onStop() {
    const id = await stopRecording()
    if (!id) return
    const parts = getLastSessionParts()
    navigate(`/meeting/${id}`)
    if (loadSettings().autoPipeline) void enqueue(() => runFinalPipeline(parts.length ? parts : [id]))
  }

  function onSubmitAsk(e: React.FormEvent) {
    e.preventDefault()
    if (!askInput.trim()) return
    askCopilot(askInput)
    setAskInput('')
  }

  function onSubmitMock(e: React.FormEvent) {
    e.preventDefault()
    if (!mockInput.trim()) return
    sendMockUtterance(mockInput)
    setMockInput('')
  }

  function onChangeLiveMode(next: CopilotMode) {
    setCopilotMode(next)
    saveSettings({ copilotMode: next })
    if (copilot.active) updateLiveCopilotConfig({ mode: next })
  }

  function onChangeLiveIntensity(next: CopilotIntensity) {
    setIntensity(next)
    saveSettings({ copilotIntensity: next })
    if (copilot.active) updateLiveCopilotConfig({ intensity: next })
  }

  const filteredInsights = copilot.insights.filter(item => {
    if (insightFilter === 'factcheck') return item.kind === 'factcheck'
    if (insightFilter === 'assist') return item.kind !== 'factcheck'
    if (insightFilter === 'pinned') return Boolean(item.pinned)
    return true
  })

  const showCopilotDashboard = phase === 'recording' && copilot.active

  return (
    <div>
      <div className="row" style={{ marginBottom: 16 }}>
        <div>
          <h1>녹음</h1>
          <p className="sub">
            {phase === 'recording'
              ? (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span className="rec-chip" style={{ padding: '2px 10px' }}><span className="dot" />녹음 중</span>
                  <span className="rec-timer">{formatTimestamp(elapsedSec)}</span>
                </span>
              )
              : phase === 'stopping'
                ? '저장 중…'
                : '실시간 자막 또는 실시간 AI 코파일럿과 함께 회의를 녹음합니다'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {showCopilotDashboard && copilot.remainingSec !== null && (
            <span className="badge badge-accent" style={{ fontVariantNumeric: 'tabular-nums' }}>
              남은 시간 {Math.max(0, Math.floor(copilot.remainingSec / 60))}분
            </span>
          )}
          {phase === 'idle' && (
            <button className="btn btn-primary" onClick={() => void onStart()}>
              <IconMic size={15} />
              <span>녹음 시작</span>
            </button>
          )}
          {phase === 'recording' && (
            <button className="btn btn-primary" onClick={() => void onStop()}>종료</button>
          )}
        </div>
      </div>

      {phase === 'idle' && (
        <section className="card" style={{ marginBottom: 14 }}>
          <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="segmented" role="tablist" aria-label="녹음 모드">
              <button
                type="button"
                role="tab"
                aria-selected={recMode === 'free'}
                className={recMode === 'free' ? 'active' : undefined}
                onClick={() => setRecMode('free')}
              >
                무료 녹음
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={recMode === 'pro'}
                className={recMode === 'pro' ? 'active' : undefined}
                onClick={onSelectPro}
              >
                실시간 AI 코파일럿 (Beta)
              </button>
            </div>
            {recMode === 'free' && (
              <span className="badge badge-gray">브라우저 로컬 저장 · 무료</span>
            )}
            {recMode === 'pro' && !auth.authenticated && (
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setAuthModalOpen(true)}>
                로그인 필요
              </button>
            )}
            {recMode === 'pro' && auth.authenticated && auth.entitlement && (
              auth.entitlement.canStartLive ? (
                <span className="badge badge-ok">
                  {auth.entitlement.plan === 'beta_pro' ? 'Beta Pro' : auth.entitlement.plan === 'pro' ? 'Pro' : auth.entitlement.plan === 'free_trial' ? '무료 체험' : auth.entitlement.plan} · {Math.floor(auth.entitlement.remainingSec / 60)}분 남음
                </span>
              ) : (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className="badge badge-warn">시간 소진</span>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setUpgradeModalOpen(true)}>
                    업그레이드 / 시간 충전
                  </button>
                </div>
              )
            )}
          </div>

          {recMode === 'pro' && (
            <div className="pro-controls">
              <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                대화 모드
                <select className="input input-compact" aria-label="대화 모드" value={copilotMode} onChange={e => onChangeLiveMode(e.target.value as CopilotMode)}>
                  {MODE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
              <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                개입 강도
                <select className="input input-compact" aria-label="개입 강도" value={intensity} onChange={e => onChangeLiveIntensity(e.target.value as CopilotIntensity)}>
                  {INTENSITY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
              <label className="hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={captureTabAudio}
                  onChange={e => { setCaptureTabAudio(e.target.checked); saveSettings({ captureTabAudio: e.target.checked }) }}
                />
                PC 화상회의 탭 오디오 함께 캡처
              </label>
              {!apiConfigured && (
                <p className="hint" style={{ width: '100%', margin: 0, color: 'var(--warn-fg)' }}>
                  설정 → 고급 설정에서 실시간 AI 서버 주소(예: http://127.0.0.1:8787)를 입력해주세요.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {error && <div className="alert alert-err" role="alert">{error}</div>}
      {showCopilotDashboard && copilot.statusMessage && (
        <div className={`alert ${copilot.status === 'fallback' ? 'alert-warn' : 'alert-err'} row`} role="status" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span>{copilot.statusMessage}</span>
          {copilot.status === 'fallback' && auth.authenticated && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setUpgradeModalOpen(true)}>
              시간 충전
            </button>
          )}
        </div>
      )}

      {!showCopilotDashboard && recMode === 'pro' && (
        <p className="hint">실시간 AI 코파일럿 사용 시 음성이 실시간 전사·팩트체크 서버로 전송되며, 로컬 백업 녹음도 함께 저장됩니다.</p>
      )}
      {!showCopilotDashboard && recMode === 'free' && !sttCtor && (
        <p className="hint">이 브라우저는 실시간 자막을 지원하지 않습니다(Chrome 권장). 녹음은 정상 저장됩니다.</p>
      )}
      {!showCopilotDashboard && recMode === 'free' && sttCtor && <p className="hint">실시간 자막 사용 시 음성이 Google 서버로 전송됩니다.</p>}

      {phase === 'recording' && !showCopilotDashboard && (
        <>
          <section className="card" aria-label="실시간 자막" style={{ marginTop: 16 }}>
            {finals.map((t, i) => <p key={i} style={{ color: 'var(--text-body)' }}>{t}</p>)}
            {interim && <p style={{ color: 'var(--text-muted)' }}>{interim}</p>}
          </section>
          <p className="hint" style={{ marginTop: 12 }}>모바일에서는 화면을 켠 채 이 탭을 유지해주세요.</p>
        </>
      )}

      {showCopilotDashboard && (
        <>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className={`badge ${copilot.status === 'live' ? 'badge-ok' : copilot.status === 'fallback' ? 'badge-warn' : 'badge-accent'}`}>
                {copilot.status === 'live'
                  ? (copilot.providerMode === 'mock' ? 'MOCK 테스트 연결됨' : '실시간 AI 연결됨')
                  : copilot.status === 'connecting' ? '연결 중…'
                    : copilot.status === 'reconnecting' ? '재연결 중…'
                      : '로컬 백업 녹음 중'}
              </span>
              {copilot.hasTabAudio && <span className="badge badge-gray">탭 오디오 믹싱</span>}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <select className="input input-compact" aria-label="실시간 대화 모드" value={copilotMode} onChange={e => onChangeLiveMode(e.target.value as CopilotMode)}>
                {MODE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <select className="input input-compact" aria-label="실시간 개입 강도" value={intensity} onChange={e => onChangeLiveIntensity(e.target.value as CopilotIntensity)}>
                {INTENSITY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>

          <div className="copilot-mobile-tabs">
            <div className="segmented" role="tablist" aria-label="모바일 보기 전환">
              <button type="button" role="tab" aria-selected={mobileTab === 'insights'} className={mobileTab === 'insights' ? 'active' : undefined} onClick={() => setMobileTab('insights')}>
                인사이트 ({copilot.insights.length + copilot.pending.length})
              </button>
              <button type="button" role="tab" aria-selected={mobileTab === 'transcript'} className={mobileTab === 'transcript' ? 'active' : undefined} onClick={() => setMobileTab('transcript')}>
                자막 ({copilot.lines.length})
              </button>
            </div>
          </div>

          <div className="copilot-grid">
            <section className={`card copilot-pane${mobileTab !== 'transcript' ? ' copilot-pane--hidden-mobile' : ''}`} aria-label="실시간 자막">
              <div className="row">
                <h2>실시간 자막</h2>
                <span className="hint">{copilot.lines.length}문장</span>
              </div>
              <div className="copilot-scroll">
                {copilot.lines.length === 0 && !copilot.interim && (
                  <p className="hint">말씀을 시작하면 실시간 자막과 화자가 표시됩니다.</p>
                )}
                {copilot.lines.map((line, i) => (
                  <p key={i} style={{ margin: 0, lineHeight: 1.5, color: 'var(--text-body)' }}>
                    <span className="seg-time">[{formatTimestamp(line.startSec)}]</span>{' '}
                    {line.speaker && <span className="badge badge-gray" style={{ marginRight: 6 }}>{line.speaker}</span>}
                    {line.text}
                  </p>
                ))}
                {copilot.interim && (
                  <p style={{ margin: 0, color: 'var(--text-muted)' }}>
                    {copilot.interimSpeaker && <span className="badge badge-gray" style={{ marginRight: 6 }}>{copilot.interimSpeaker}</span>}
                    {copilot.interim}
                  </p>
                )}
              </div>

              <form className="copilot-ask-bar" onSubmit={onSubmitAsk}>
                <input
                  className="input"
                  aria-label="실시간 질문 입력"
                  placeholder="방금 말한 용어·수치 확인하기…"
                  value={askInput}
                  onChange={e => setAskInput(e.target.value)}
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={!askInput.trim()}>
                  <IconSend size={13} />
                  <span>질문</span>
                </button>
              </form>

              {copilot.providerMode === 'mock' && (
                <form className="copilot-ask-bar" onSubmit={onSubmitMock}>
                  <input
                    className="input"
                    aria-label="Mock 발화 전송"
                    placeholder="[Mock] 예: RAG 도입으로 마진 120% 기대됩니다"
                    value={mockInput}
                    onChange={e => setMockInput(e.target.value)}
                  />
                  <button type="submit" className="btn btn-outline btn-sm" disabled={!mockInput.trim()}>테스트 발화</button>
                </form>
              )}
            </section>

            <section className={`card copilot-pane${mobileTab !== 'insights' ? ' copilot-pane--hidden-mobile' : ''}`} aria-label="실시간 팩트체크 및 도움 정보">
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <h2>팩트체크 · 도움</h2>
                <div className="segmented" role="tablist" aria-label="인사이트 필터">
                  {([
                    ['all', '전체'],
                    ['factcheck', '팩트체크'],
                    ['assist', '도움'],
                    ['pinned', '고정'],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={insightFilter === key}
                      className={insightFilter === key ? 'active' : undefined}
                      onClick={() => setInsightFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="copilot-scroll">
                {copilot.pending.map(p => (
                  <InsightPendingCard key={p.pendingId} kind={p.kind} label={p.label} timestampSec={p.timestampSec} />
                ))}
                {filteredInsights.length === 0 && copilot.pending.length === 0 && (
                  <p className="hint">검증할 수치·사실이나 핵심 용어가 언급되면 카드가 여기에 자동으로 나타납니다.</p>
                )}
                {filteredInsights.map((item, idx) => (
                  <InsightCard
                    key={item.id ?? item.remoteId ?? idx}
                    insight={item}
                    onTogglePin={id => void pinLiveInsight(id)}
                    onDismiss={id => void dismissLiveInsight(id)}
                  />
                ))}
              </div>
            </section>
          </div>
          <p className="hint" style={{ marginTop: 12 }}>
            AI 참고 정보이며 법률·의료·투자 자문이 아닙니다. 로컬 원본 오디오도 안전하게 병행 저장됩니다.
          </p>
        </>
      )}

      <AuthModal
        open={authModalOpen}
        googleEnabled={auth.googleEnabled}
        onClose={() => setAuthModalOpen(false)}
      />
      <UpgradeModal
        open={upgradeModalOpen}
        hasCustomerPortal={auth.entitlement?.hasCustomerPortal}
        onClose={() => setUpgradeModalOpen(false)}
      />
    </div>
  )
}
