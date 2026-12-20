import type { LiveInsight, Meeting, TranscriptSegment, Summary } from '../types'
import { formatTimestamp } from '../format'
import { TEMPLATE_LABELS } from '../summarize/prompts'

function finalSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  return segments.filter(s => s.isFinal)
}

function meetingDate(meeting: Meeting): string {
  const d = new Date(meeting.createdAt)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function displayName(meeting: Meeting, speaker: string): string {
  return meeting.speakerNames?.[speaker] ?? speaker
}

export function toMarkdown(
  meeting: Meeting,
  segments: TranscriptSegment[],
  summaries: Summary[] = [],
  insights: LiveInsight[] = [],
): string {
  const lines = finalSegments(segments).map(s => {
    const ts = `- **[${formatTimestamp(s.startSec)}]**`
    return s.speaker
      ? `${ts} **${displayName(meeting, s.speaker)}** — ${s.text}`
      : `${ts} ${s.text}`
  })
  const summaryBlocks = summaries.flatMap(s => [
    `## AI 요약 (${TEMPLATE_LABELS[s.template]})`,
    '',
    s.markdown,
    '',
  ])
  const visibleInsights = insights.filter(i => !i.dismissed)
  const insightBlocks = visibleInsights.length > 0
    ? [
      '## 실시간 팩트체크 및 참고 정보',
      '',
      ...visibleInsights.map(i => {
        const verdict = i.verdict ? ` [${i.verdict}]` : ''
        const pin = i.pinned ? ' ⭐' : ''
        const src = i.sources.length > 0
          ? ` — 출처: ${i.sources.map(s => `[${s.title}](${s.url})`).join(', ')}`
          : ''
        return `- **[${formatTimestamp(i.timestampSec)}]** (${i.kind}${verdict})${pin} **${i.title}**: ${i.body}${src}`
      }),
      '',
    ]
    : []
  return [
    `# ${meeting.title}`,
    '',
    `- 일시: ${meetingDate(meeting)}`,
    `- 길이: ${formatTimestamp(meeting.durationSec)}`,
    '',
    ...summaryBlocks,
    ...insightBlocks,
    '## 전사',
    '',
    ...lines,
    '',
  ].join('\n')
}

export function toPlainText(meeting: Meeting, segments: TranscriptSegment[]): string {
  const lines = finalSegments(segments).map(s => {
    const ts = `[${formatTimestamp(s.startSec)}]`
    return s.speaker
      ? `${ts} ${displayName(meeting, s.speaker)}: ${s.text}`
      : `${ts} ${s.text}`
  })
  return [`${meeting.title} (${meetingDate(meeting)}, ${formatTimestamp(meeting.durationSec)})`, '', ...lines, ''].join('\n')
}

export function exportFilename(meeting: Meeting, ext: string): string {
  const safe = meeting.title.replace(/[\\/:*?"<>|]/g, '_')
  return `${meetingDate(meeting)}-${safe}.${ext}`
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}
