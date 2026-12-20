import { useSyncExternalStore, useEffect, useState, useRef } from 'react'
import { NavLink, Link, Outlet } from 'react-router-dom'
import { UndoToastProvider } from './UndoToast'
import { subscribeRecording, getRecordingState } from '../core/recorder/session'
import { subscribeJobs, getJobs, JOB_LABELS } from '../core/jobs'
import { subscribePipeline, getPipelineBusy } from '../core/pipeline'
import { formatTimestamp } from '../core/format'
import { reloadPage } from '../core/reload'
import { consumeAuthHashToken, getApiBaseUrl, getAuthState, refreshAuth, subscribeAuth } from '../core/auth/client'
import { AuthModal } from './components/AuthModal'

// 새 서비스 워커가 제어권을 잡으면(배포 반영) 화면은 아직 이전 버전 — 새로고침 유도
function useUpdateReady(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const sw = navigator.serviceWorker
    if (!sw) return
    // 첫 설치(제어 SW 없음 → 생김)는 새 버전이 아니므로 제외
    const hadController = !!sw.controller
    const onChange = () => { if (hadController) setReady(true) }
    sw.addEventListener('controllerchange', onChange)
    return () => sw.removeEventListener('controllerchange', onChange)
  }, [])
  return ready
}

const NAV = [
  { to: '/', label: '홈', glyph: '🏠' },
  { to: '/record', label: '녹음', glyph: '🎙️' },
  { to: '/upload', label: '업로드', glyph: '📁' },
  { to: '/settings', label: '설정', glyph: '⚙️' },
]

export default function AppShell() {
  const { phase, elapsedSec } = useSyncExternalStore(subscribeRecording, getRecordingState)
  const jobs = useSyncExternalStore(subscribeJobs, getJobs)
  const pipelineBusy = useSyncExternalStore(subscribePipeline, getPipelineBusy)
  // 진행 중 작업이 하나라도 있으면 true. pipelineBusy는 enqueue 직후 첫 잡이 등록되기 전과
  // 잡 사이의 비동기 틈까지 덮는다 — 이 틈에 새로고침하면 자동 정리가 통째로 사라진다.
  const busy = jobs.length > 0 || pipelineBusy
  const updateReady = useUpdateReady()
  const reloadedRef = useRef(false)
  // 새 버전이 준비되면(새 SW가 제어권 확보) 자동으로 새로고침해 최신 코드를 적용한다.
  // 단, 녹음 중이거나 처리 작업(재전사·화자 구분·요약)이 도는 중엔 절대 새로고침하지 않는다
  // — 진행 중 작업이 죽는 것을 막는다. 녹음·처리가 끝나 idle+비busy가 되면 그때 적용된다.
  useEffect(() => {
    if (updateReady && phase === 'idle' && !busy && !reloadedRef.current) {
      reloadedRef.current = true
      reloadPage()
    }
  }, [updateReady, phase, busy])
  const [pipelineMsg, setPipelineMsg] = useState<string | null>(null)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const auth = useSyncExternalStore(subscribeAuth, getAuthState)
  useEffect(() => {
    document.body.classList.toggle('is-recording', phase !== 'idle')
    return () => document.body.classList.remove('is-recording')
  }, [phase])
  useEffect(() => {
    if (consumeAuthHashToken() || (getApiBaseUrl() && !auth.checked && !auth.loading)) {
      void refreshAuth()
    }
  }, [])
  // 자동 정리(파이프라인) 완료·실패를 어느 화면에서든 토스트로 알린다.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const onDone = (e: Event) => {
      const msg = (e as CustomEvent<{ message?: string }>).detail?.message
      if (!msg) return
      setPipelineMsg(msg)
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setPipelineMsg(null), 6000)
    }
    window.addEventListener('minuteflow:pipeline-done', onDone)
    return () => { window.removeEventListener('minuteflow:pipeline-done', onDone); if (timer) clearTimeout(timer) }
  }, [])
  return (
    <UndoToastProvider>
      {(phase !== 'idle' || busy) && (
        <div className="status-stack">
          {phase !== 'idle' && (
            <Link to="/record" className="island" aria-label="녹음 중 — 녹음 화면으로">
              <span className="island-dot" />녹음 중 · {formatTimestamp(elapsedSec)}
            </Link>
          )}
          {jobs.map((j, i) => (
            <div key={`${j.meetingId}:${j.kind}:${i}`} className="island" role="status">
              <span className="island-dot island-dot--job" />✨ {j.status || JOB_LABELS[j.kind]}
            </div>
          ))}
        </div>
      )}
      {pipelineMsg && (
        <div className="toast" role="status" onClick={() => setPipelineMsg(null)}>{pipelineMsg}</div>
      )}
      {updateReady && (phase !== 'idle' || busy) && (
        <button type="button" className="update-chip" onClick={() => reloadPage()}>
          새 버전 준비됨 — 끝나면 자동 적용돼요 (탭해서 지금 적용)
        </button>
      )}
      <div className="shell">
        <aside className="sidebar">
          <div className="logo"><i>M</i>MinuteFlow</div>
          {NAV.map(n => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === '/'}
              className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
            >
              {n.label}
            </NavLink>
          ))}
        </aside>
        <main className="content">
          <div className="topbar-auth">
            {auth.authenticated && auth.user ? (
              <Link to="/settings" className="btn btn-outline btn-sm" aria-label="내 계정 및 플랜">
                <span>{auth.user.name || auth.user.email}</span>
                {auth.entitlement && (
                  <span className={`badge ${auth.entitlement.canStartLive ? 'badge-ok' : 'badge-warn'}`}>
                    {auth.entitlement.plan === 'pro'
                      ? 'Pro'
                      : auth.entitlement.plan === 'beta_pro'
                        ? 'Beta'
                        : auth.entitlement.plan === 'free_trial'
                          ? '체험'
                          : 'Free'}{' '}
                    · {Math.max(0, Math.floor(auth.entitlement.remainingSec / 60))}분
                  </span>
                )}
              </Link>
            ) : (
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setAuthModalOpen(true)}>
                로그인
              </button>
            )}
          </div>
          <Outlet />
        </main>
        <AuthModal
          open={authModalOpen}
          googleEnabled={auth.googleEnabled}
          onClose={() => setAuthModalOpen(false)}
        />
        <nav className="tabbar" aria-label="주 메뉴">
          {NAV.map(n => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === '/'}
              className={({ isActive }) => (isActive ? 'active' : undefined)}
            >
              <span className="glyph">{n.glyph}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </UndoToastProvider>
  )
}
