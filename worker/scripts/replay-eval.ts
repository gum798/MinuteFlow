import fs from 'node:fs'
import path from 'node:path'
import { CopilotEngine } from '../src/copilot/engine.ts'
import { GeminiAiProvider, MockAiProvider } from '../src/copilot/geminiClient.ts'
import type { InsightPayload, Utterance } from '../src/copilot/types.ts'

const useMock = process.argv.includes('--mock') || !process.env.GEMINI_API_KEY
const transcriptPath = path.resolve(import.meta.dirname, 'sample-transcript.json')
const utterances = JSON.parse(fs.readFileSync(transcriptPath, 'utf-8')) as Utterance[]

const emitted: InsightPayload[] = []
const provider = useMock ? new MockAiProvider() : new GeminiAiProvider(process.env.GEMINI_API_KEY!)
const engine = new CopilotEngine(
  provider,
  {
    onPending: (_id, kind, label, ts) => {
      console.log(`  [${ts}s] pending (${kind}): ${label}`)
    },
    onInsight: insight => {
      emitted.push(insight)
      const verdictTag = insight.verdict ? ` [${insight.verdict}]` : ''
      console.log(`  [${insight.timestampSec}s] CARD (${insight.kind}${verdictTag}): ${insight.title} — ${insight.summary}`)
    },
  },
  { mode: 'meeting', intensity: 'balanced' },
)

const startedAt = Date.now()
console.log(`=== MinuteFlow Replay Eval (${useMock ? 'MOCK' : 'GEMINI LIVE'}) ===`)
console.log(`발화 수: ${utterances.length}`)

for (const utt of utterances) {
  await engine.onFinalUtterance(utt, { nowMs: startedAt + utt.endSec * 1000 })
}

const elapsedMs = Date.now() - startedAt
const durationSec = utterances.at(-1)?.endSec ?? 60
const metrics = engine.getMetrics()
const scaleToHour = 3600 / Math.max(1, durationSec)

console.log('\n=== 리플레이 평가 요약 ===')
console.log(`소요 시간: ${elapsedMs}ms (대화 길이 ${durationSec}s)`)
console.log(`1단계 Gatekeeper 호출: ${metrics.gatekeeperCalls}회 (스킵 ${metrics.gatekeeperSkips}회)`)
console.log(`2단계 웹 검색 호출: ${metrics.searchCalls}회`)
console.log(`발행 카드: ${metrics.cardsEmitted}장 (억제 ${metrics.cardsSuppressed}장)`)
console.log(`샘플 구간 추정 AI 원가: $${metrics.estimatedAiCostUsd.toFixed(4)}`)
console.log(`시간당 외삽 AI 원가 (STT 제외): $${(metrics.estimatedAiCostUsd * scaleToHour).toFixed(2)}/hr`)
console.log(`총 카드 수: ${emitted.length}`)
