import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { subscribeRecording, getRecordingState } from '../../core/recorder/session'
import { subscribeJobs, getJobs, JOB_LABELS } from '../../core/jobs'
import type { Meeting } from '../../core/types'
import {
  listMeetings, findInterruptedMeetings, finalizeInterrupted,
  softDeleteMeeting, restoreMeeting, purgeDeleted, purgeMeeting, recoverOrphanAudio,
  softDeleteGroup, restoreGroup, purgeGroup,
} from '../../core/store/meetings'
import { ensurePersistentStorage, getStorageBreakdown } from '../../core/store/storage'
import { formatTimestamp } from '../../core/format'
import { useUndoToast, UNDO_MS } from '../UndoToast'
import { IconFileText, IconMic, IconSearch, IconSparkles, IconUpload } from '../components/Icons'

/**
 * 분할 회의를 그룹(groupId ?? id)으로 묶어 대표와 전체 부 목록을 만든다.
 * 대표 = 완료(done)된 부 중 partIndex가 가장 큰 부(통합 요약·AI 제목이 거기 붙는다).
 * 마지막 부가 아직 녹음 중이면 그 앞의 완료된 부를 대표로 삼는다. 완료된 부가 하나도 없는
 * 그룹은 카드를 만들지 않는다(녹음 중 그룹은 복구 배너가 담당). 미분할 회의는 자기 자신이 대표.
 * 대표 createdAt 내림차순으로 정렬해 listMeetings의 최신순을 유지한다.
 */
function groupRepresentatives(meetings: Meeting[]): { rep: Meeting; parts: Meeting[] }[] {
  const groups = new Map<string, Meeting[]>()
  for (const m of meetings) {
    const key = m.groupId ?? m.id
    const arr = groups.get(key)
    if (arr) arr.push(m)
    else groups.set(key, [m])
  }
  const result: { rep: Meeting; parts: Meeting[] }[] = []
  for (const parts of groups.values()) {
    const sorted = [...parts].sort((a, b) => (a.partIndex ?? 1) - (b.partIndex ?? 1))
    const rep = sorted.filter(m => m.status === 'done').at(-1)
    if (rep) result.push({ rep, parts: sorted })
  }
  return result.sort((a, b) => b.rep.createdAt - a.rep.createdAt)
}

export default function Home() {
  const [meetings, setMeetings] = useState<Meeting[] | null>(null)
  const [interrupted, setInterrupted] = useState<Meeting[]>([])
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null)
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  const showUndoToast = useUndoToast()
  const recording = useSyncExternalStore(subscribeRecording, getRecordingState)
  const jobs = useSyncExternalStore(subscribeJobs, getJobs)

  const refresh = useCallback(async () => {
    setMeetings(await listMeetings())
    setInterrupted(await findInterruptedMeetings())
  }, [])

  useEffect(() => {
    const refreshUsage = () =>
      getStorageBreakdown().then(b => setUsage(b ? { usage: b.totalUsage, quota: b.quota } : null))
    void refresh().then(() => {
      void ensurePersistentStorage()
      void purgeDeleted(UNDO_MS)
      void recoverOrphanAudio().then(n => { if (n > 0) { void refresh(); void refreshUsage() } })
      void refreshUsage()
    })
    const onRefresh = () => { void refresh() }
    window.addEventListener('minuteflow:refresh', onRefresh)
    return () => window.removeEventListener('minuteflow:refresh', onRefresh)
  }, [refresh])

  async function recover(id: string) {
    await finalizeInterrupted(id)
    navigate(`/meeting/${id}`)
  }

  async function remove(id: string) {
    await softDeleteMeeting(id)
    await refresh()
    showUndoToast({
      message: '회의록을 삭제했어요.',
      onUndo: () => { void (async () => { await restoreMeeting(id); await refresh() })() },
      onExpire: () => { void purgeMeeting(id) },
    })
  }

  async function removeGroup(rep: Meeting) {
    const ids = await softDeleteGroup(rep)
    await refresh()
    showUndoToast({
      message: '회의록을 삭제했어요.',
      onUndo: () => { void (async () => { await restoreGroup(ids); await refresh() })() },
      onExpire: () => { void purgeGroup(ids) },
    })
  }

  const done = groupRepresentatives(meetings ?? [])
  const normalizedQuery = query.trim().toLowerCase()
  const visible = normalizedQuery
    ? done.filter(({ rep }) => rep.title.toLowerCase().includes(normalizedQuery))
    : done

  return (
    <div>
      <div className="row" style={{ marginBottom: 20, gap: 12 }}>
        <div>
          <h1>회의록</h1>
          <p className="sub">모든 데이터는 이 브라우저에만 저장됩니다</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link to="/upload" className="btn btn-outline">
            <IconUpload size={15} />
            <span>파일 업로드</span>
          </Link>
          {recording.phase === 'idle' ? (
            <Link to="/record?autostart=1" className="btn btn-primary">
              <IconMic size={15} />
              <span>녹음 시작</span>
            </Link>
          ) : (
            <Link to="/record" className="btn rec-chip" style={{ height: 40 }}>
              <span className="dot" />녹음 중 · {formatTimestamp(recording.elapsedSec)}
            </Link>
          )}
        </div>
      </div>

      <section className="bento-grid" aria-label="빠른 시작">
        <Link to="/record?mode=pro" className="bento-card bento-card--accent">
          <span className="bento-icon"><IconSparkles size={18} /></span>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
              <strong style={{ fontSize: 14.5, color: 'var(--text-strong)' }}>실시간 AI 코파일럿</strong>
              <span className="badge badge-accent">Live</span>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              대화하며 실시간 전사 · 팩트체크 · 용어·질문 카드를 바로 받아보세요.
            </p>
          </div>
        </Link>
        <Link to="/record" className="bento-card">
          <span className="bento-icon bento-icon--neutral"><IconMic size={18} /></span>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
              <strong style={{ fontSize: 14.5, color: 'var(--text-strong)' }}>로컬 무료 스튜디오</strong>
              <span className="badge badge-gray">무료</span>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              서버 없이 브라우저에서 바로 저장하고 Whisper · 화자 구분으로 정리하세요.
            </p>
          </div>
        </Link>
      </section>

      {interrupted.filter(m => m.id !== recording.meetingId).map(m => (
        <div key={m.id} className="alert-warn alert row" role="alert" style={{ gap: 8 }}>
          <span>복구할 녹음이 있습니다: <strong>{m.title}</strong></span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button className="btn btn-outline btn-sm" onClick={() => recover(m.id)}>복구</button>
            <button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--warn-fg)' }} onClick={() => void remove(m.id)}>삭제</button>
          </div>
        </div>
      ))}

      {done.length > 0 && (
        <div className="row" style={{ marginBottom: 14, gap: 10 }}>
          <div className="search-box">
            <IconSearch size={15} />
            <input
              type="search"
              className="input"
              aria-label="회의록 검색"
              placeholder="제목으로 검색…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
          <span className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {visible.length}개
          </span>
        </div>
      )}

      {meetings === null ? (
        <div className="card" style={{ textAlign: 'center', padding: '36px 20px' }}>
          <p className="sub">회의록을 불러오는 중…</p>
        </div>
      ) : done.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon"><IconFileText size={22} /></div>
          <h2 style={{ fontSize: 16 }}>아직 회의록이 없습니다. 녹음을 시작해보세요.</h2>
          <p className="hint" style={{ margin: 0, maxWidth: 360 }}>
            상단의 녹음 버튼으로 대화를 기록하거나, 기존 음성 파일을 올려 텍스트·화자·요약을 자동 생성할 수 있습니다.
          </p>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-state" style={{ padding: '36px 20px' }}>
          <p className="sub">"{query}"와 일치하는 회의록이 없습니다.</p>
        </div>
      ) : (
        <div className="card-grid">
          {visible.map(({ rep: m, parts }) => (
            <div
              key={m.id}
              className="card hoverable"
              style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 12 }}
              onClick={() => navigate(`/meeting/${m.id}`)}
            >
              <div className="row" style={{ alignItems: 'flex-start', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <Link
                    to={`/meeting/${m.id}`}
                    className="meeting-card-title"
                    onClick={e => e.stopPropagation()}
                  >
                    {m.title}
                  </Link>
                  {parts.length > 1 && <span className="badge badge-gray">{parts.length}개 부</span>}
                </div>
                {(() => {
                  const job = jobs.find(j => parts.some(p => p.id === j.meetingId))
                  return job
                    ? <span className="badge badge-accent"><span className="dot" />{JOB_LABELS[job.kind]}</span>
                    : <span className="badge badge-ok">확정</span>
                })()}
              </div>
              <div className="row" style={{ paddingTop: 4, borderTop: '1px solid var(--border-soft)' }}>
                <span className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {new Date(m.createdAt).toLocaleDateString('ko-KR')} · {formatTimestamp(m.durationSec)}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={e => { e.stopPropagation(); void removeGroup(m) }}
                >
                  삭제
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {usage && usage.quota > 0 && (
        <div className="card" style={{ marginTop: 24, padding: '14px 18px' }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-sub)' }}>브라우저 저장 공간</span>
            <span className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
              저장 공간: {(usage.usage / 1e6).toFixed(1)}MB / {(usage.quota / 1e9).toFixed(1)}GB 사용 중
            </span>
          </div>
          <div className="progress">
            <i style={{ width: `${Math.min(100, (usage.usage / usage.quota) * 100)}%` }} />
          </div>
        </div>
      )}
    </div>
  )
}
