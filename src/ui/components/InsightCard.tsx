import type { FactVerdict, InsightKind, LiveInsight } from '../../core/types'
import { formatTimestamp } from '../../core/format'
import { IconLink, IconPin } from './Icons'

const KIND_LABELS: Record<InsightKind, string> = {
  factcheck: '팩트체크',
  term: '용어 해설',
  info: '참고 정보',
  question: '추천 질문',
  risk: '리스크',
  answer: '질문 답변',
}

const VERDICT_META: Record<FactVerdict, { label: string; badgeCls: string; cardCls: string }> = {
  verified: { label: '사실', badgeCls: 'verdict-verified', cardCls: 'insight-card--verified' },
  partially_true: { label: '일부 사실', badgeCls: 'verdict-partial', cardCls: 'insight-card--partial' },
  false: { label: '오류 가능', badgeCls: 'verdict-false', cardCls: 'insight-card--false' },
  unverified: { label: '확인 불가', badgeCls: 'verdict-unverified', cardCls: 'insight-card--unverified' },
}

export function InsightPendingCard({ kind, label, timestampSec }: { kind: InsightKind; label: string; timestampSec: number }) {
  return (
    <article className="insight-card insight-card--pending insight-card--unverified" aria-label="분석 중 카드">
      <div className="row">
        <span className="badge badge-gray"><span className="dot" />{KIND_LABELS[kind]} 확인 중…</span>
        <span className="seg-time">{formatTimestamp(timestampSec)}</span>
      </div>
      <p className="insight-body">{label}</p>
    </article>
  )
}

export function InsightCard({
  insight,
  onTogglePin,
  onDismiss,
}: {
  insight: LiveInsight
  onTogglePin?: (id: number) => void
  onDismiss?: (id: number) => void
}) {
  const verdict = insight.kind === 'factcheck' && insight.verdict ? VERDICT_META[insight.verdict] : null
  const cardTone = verdict ? verdict.cardCls : ''
  return (
    <article className={`insight-card ${cardTone}${insight.pinned ? ' insight-card--pinned' : ''}`}>
      <div className="row">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className={`badge ${verdict ? verdict.badgeCls : insight.kind === 'risk' ? 'badge-warn' : 'badge-accent'}`}>
            {verdict ? `팩트체크 · ${verdict.label}` : KIND_LABELS[insight.kind]}
          </span>
          {insight.pinned && <span className="badge badge-accent">고정됨</span>}
        </div>
        <span className="seg-time">{formatTimestamp(insight.timestampSec)}</span>
      </div>
      <h3 className="insight-title">{insight.title}</h3>
      <p className="insight-body">{insight.body}</p>
      {insight.sources?.length > 0 && (
        <div className="insight-sources">
          {insight.sources.map((src, i) => (
            <a
              key={`${src.url}-${i}`}
              href={src.url}
              target="_blank"
              rel="noopener noreferrer"
              className="source-chip"
            >
              <IconLink size={11} />
              <span>{src.domain || src.title}</span>
            </a>
          ))}
        </div>
      )}
      {(onTogglePin || onDismiss) && insight.id !== undefined && (
        <div className="row" style={{ justifyContent: 'flex-end', gap: 4, marginTop: 2 }}>
          {onTogglePin && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label={insight.pinned ? '고정 해제' : '카드 고정'}
              onClick={() => onTogglePin(insight.id!)}
            >
              <IconPin size={13} filled={Boolean(insight.pinned)} />
              <span>{insight.pinned ? '고정됨' : '고정'}</span>
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="카드 숨기기"
              onClick={() => onDismiss(insight.id!)}
            >
              숨기기
            </button>
          )}
        </div>
      )}
    </article>
  )
}
