import { useSyncExternalStore, useEffect, useState, useRef } from 'react'
import { NavLink, Link, Outlet, useLocation } from 'react-router-dom'
import { UndoToastProvider } from './UndoToast'
import { subscribeRecording, getRecordingState } from '../core/recorder/session'
import { subscribeJobs, getJobs, JOB_LABELS } from '../core/jobs'
import { subscribePipeline, getPipelineBusy } from '../core/pipeline'
import { formatTimestamp } from '../core/format'
import { reloadPage } from '../core/reload'
import { consumeAuthHashToken, getApiBaseUrl, getAuthState, refreshAuth, subscribeAuth } from '../core/auth/client'
import { AuthModal } from './components/AuthModal'
import {
  IconHome,
  IconMic,
  IconUpload,
  IconSettings,
  IconWave,
  IconUser,
  IconShield,
  IconSparkles,
} from './components/Icons'

// 새 서비스 워커가 제어권을 잡으면(배포 반영) 화면은 아직 이전 버전 — 새로고침 유도
function useUpdateReady(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const sw = navigator.serviceWorker
    if (!sw) return
    const hadController = !!sw.controller
    const onChange = () => { if (hadController) setReady(true) }
    sw.addEventListener('controllerchange', onChange)
    return () => sw.removeEventListener('controllerchange', onChange)
  }, [])
  return ready
}

const NAV = [
  { to: '/', label: '홈', glyph: '🏠', Icon: IconHome },
  { to: '/record', label: '녹음', glyph: '🎙️', Icon: IconMic },
  { to: '/upload', label: '업로드', glyph: '📁', Icon: IconUpload },
  { to: '/settings', label: '설정', glyph: '⚙️', Icon: IconSettings },
]

function routeLabel(pathname: string): string {
  if (pathname === '/') return '회의록'
  if (pathname.startsWith('/record')) return '녹음 스튜디오'
  if (pathname.startsWith('/upload')) return '파일 업로드'
  if (pathname.startsWith('/meeting')) return '회의록 상세'
  if (pathname.startsWith('/settings')) return '설정'
  return '워크스페이스'
}

export default function AppShell() {
  const { phase, elapsedSec } = useSyncExternalStore(subscribeRecording, getRecordingState)
  const jobs = useSyncExternalStore(subscribeJobs, getJobs)
  const pipelineBusy = useSyncExternalStore(subscribePipeline, getPipelineBusy)
  const busy = jobs.length > 0 || pipelineBusy
  const updateReady = useUpdateReady()
  const reloadedRef = useRef(false)
  const location = useLocation()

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

  const planShort = auth.entitlement
    ? auth.entitlement.plan === 'pro'
      ? 'Pro'
      : auth.entitlement.plan === 'beta_pro'
        ? 'Beta'
        : auth.entitlement.plan === 'free_trial'
          ? '체험'
          : 'Free'
    : null

  return (
    <UndoToastProvider>
      <a href="#main-content" className="skip-link visually-hidden">본문으로 건너뛰기</a>

      {(phase !== 'idle' || busy) && (
        <div className="status-stack">
          {phase !== 'idle' && (
            <Link to="/record" className="island" aria-label="녹음 중 — 녹음 화면으로">
              <span className="island-dot" />녹음 중 · {formatTimestamp(elapsedSec)}
            </Link>
          )}
          {jobs.map((j, i) => (
            <div key={`${j.meetingId}:${j.kind}:${i}`} className="island" role="status">
              <span className="island-dot island-dot--job" />
              <IconSparkles size={13} />
              <span>{j.status || JOB_LABELS[j.kind]}</span>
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
          <div className="logo">
            <span className="logo-mark"><IconWave size={16} /></span>
            <span>MinuteFlow</span>
          </div>
          <div className="sidebar-section-label">워크스페이스</div>
          {NAV.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
            >
              <Icon size={17} />
              <span>{label}</span>
            </NavLink>
          ))}

          <div className="sidebar-footer">
            <Link to="/settings" className="sidebar-meta">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <IconShield size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <strong>{auth.authenticated ? (planShort ? `${planShort} 플랜` : '로그인됨') : '로컬 저장 무료'}</strong>
              </div>
              <span className="hint" style={{ fontSize: 11.5 }}>
                {auth.authenticated && auth.entitlement
                  ? `실시간 AI ${Math.max(0, Math.floor(auth.entitlement.remainingSec / 60))}분 남음`
                  : '데이터가 기기 밖으로 안 나감'}
              </span>
            </Link>
          </div>
        </aside>

        <div className="main-col">
          <header className="app-topbar">
            <div className="topbar-title">
              <span className="topbar-brand-mobile">
                <span className="logo-mark" style={{ width: 24, height: 24, borderRadius: 7 }}>
                  <IconWave size={13} />
                </span>
              </span>
              <span className="topbar-title-desktop">{routeLabel(location.pathname)}</span>
              <span className="topbar-brand-mobile" style={{ color: 'var(--text-strong)', fontWeight: 700 }}>
                {routeLabel(location.pathname)}
              </span>
            </div>

            <div className="topbar-auth">
              {auth.authenticated && auth.user ? (
                <Link to="/settings" className="btn btn-outline btn-sm" aria-label="내 계정 및 플랜">
                  <IconUser size={14} />
                  <span>{auth.user.name || auth.user.email}</span>
                  {auth.entitlement && planShort && (
                    <span className={`badge ${auth.entitlement.canStartLive ? 'badge-ok' : 'badge-warn'}`}>
                      {planShort} · {Math.max(0, Math.floor(auth.entitlement.remainingSec / 60))}분
                    </span>
                  )}
                </Link>
              ) : (
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setAuthModalOpen(true)}>
                  <IconUser size={14} />
                  로그인
                </button>
              )}
            </div>
          </header>

          <main id="main-content" className="content" tabIndex={-1}>
            <Outlet />
          </main>
        </div>

        <nav className="tabbar" aria-label="주 메뉴">
          {NAV.map(({ to, label, glyph, Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) => (isActive ? 'active' : undefined)}
            >
              <Icon size={20} />
              <span className="glyph visually-hidden">{glyph}</span>
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      </div>

      <AuthModal
        open={authModalOpen}
        googleEnabled={auth.googleEnabled}
        onClose={() => setAuthModalOpen(false)}
      />
    </UndoToastProvider>
  )
}
