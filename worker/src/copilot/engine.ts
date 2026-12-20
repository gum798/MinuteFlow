import type { AiProvider } from './geminiClient.ts'
import type {
  CopilotIntensity,
  CopilotMode,
  FactVerdict,
  InsightKind,
  InsightPayload,
  Utterance,
} from './types.ts'
import { ConversationWindowBuffer } from './windowBuffer.ts'

// 보수적 추정 단가 (실측 리플레이 리포트용)
const COST_PER_GATEKEEPER_CALL = 0.00018
const COST_PER_SEARCH_CALL = 0.035 // Google Search Grounding 요청당 대략치
const COST_PER_ASSIST_NO_SEARCH = 0.0005

export interface CopilotMetrics {
  utterancesSeen: number
  gatekeeperCalls: number
  gatekeeperSkips: number
  searchCalls: number
  cardsEmitted: number
  cardsSuppressed: number
  estimatedAiCostUsd: number
}

export interface CopilotEngineEvents {
  onPending?: (pendingId: string, kind: InsightKind, label: string, timestampSec: number) => void
  onInsight: (insight: InsightPayload) => void
}

export class CopilotEngine {
  private buffer = new ConversationWindowBuffer()
  private provider: AiProvider
  private events: CopilotEngineEvents
  private mode: CopilotMode
  private intensity: CopilotIntensity
  private inFlight = false
  private metrics: CopilotMetrics = {
    utterancesSeen: 0,
    gatekeeperCalls: 0,
    gatekeeperSkips: 0,
    searchCalls: 0,
    cardsEmitted: 0,
    cardsSuppressed: 0,
    estimatedAiCostUsd: 0,
  }

  constructor(
    provider: AiProvider,
    events: CopilotEngineEvents,
    opts: { mode?: CopilotMode; intensity?: CopilotIntensity } = {},
  ) {
    this.provider = provider
    this.events = events
    this.mode = opts.mode ?? 'meeting'
    this.intensity = opts.intensity ?? 'balanced'
  }

  updateConfig(patch: { mode?: CopilotMode; intensity?: CopilotIntensity }): void {
    if (patch.mode) this.mode = patch.mode
    if (patch.intensity) this.intensity = patch.intensity
  }

  getMetrics(): CopilotMetrics {
    return { ...this.metrics }
  }

  async onFinalUtterance(utt: Utterance, opts: { nowMs?: number; force?: boolean } = {}): Promise<void> {
    this.metrics.utterancesSeen++
    this.buffer.addUtterance(utt)
    const nowMs = opts.nowMs ?? Date.now()
    if (this.inFlight) return
    if (!this.buffer.shouldEvaluate(this.intensity, nowMs, opts.force)) return

    const { chunkText, timestampSec } = this.buffer.consumePending(nowMs)
    const context = this.buffer.formatContext()
    this.inFlight = true
    try {
      this.metrics.gatekeeperCalls++
      this.metrics.estimatedAiCostUsd += COST_PER_GATEKEEPER_CALL
      const gate = await this.provider.runGatekeeper(context, chunkText, this.mode, this.intensity)
      if (gate.action === 'skip' || (gate.claims.length === 0 && gate.assists.length === 0)) {
        this.metrics.gatekeeperSkips++
        return
      }

      const tasks: Promise<void>[] = []

      for (const claimItem of gate.claims.slice(0, 2)) {
        const key = `claim:${claimItem.searchQuery || claimItem.claim}`
        if (this.buffer.isDuplicate(key, nowMs)) continue
        this.buffer.remember(key, nowMs)
        tasks.push(this.runFactCheckTask(claimItem.claim, context, timestampSec))
      }

      for (const assistItem of gate.assists.slice(0, 2)) {
        const key = `assist:${assistItem.kind}:${assistItem.topic}`
        if (this.buffer.isDuplicate(key, nowMs)) continue
        this.buffer.remember(key, nowMs)
        tasks.push(this.runAssistTask(assistItem, context, timestampSec))
      }

      await Promise.allSettled(tasks)
    } catch {
      // 실시간 보조 파이프라인 오류는 녹음/전사를 절대 중단시키지 않는다.
    } finally {
      this.inFlight = false
    }
  }

  private async runFactCheckTask(claim: string, context: string, timestampSec: number): Promise<void> {
    const pendingId = crypto.randomUUID()
    this.events.onPending?.(pendingId, 'factcheck', claim.slice(0, 28), timestampSec)
    const out = await this.provider.runFactCheck(claim, context)
    if (out.usedSearch) {
      this.metrics.searchCalls++
      this.metrics.estimatedAiCostUsd += COST_PER_SEARCH_CALL
    }

    // 환각 방지 가드: 낮은 신뢰도는 노출 억제, 출처 없는 false 판정은 unverified로 강등.
    if (out.confidence === 'low' || !out.summary.trim()) {
      this.metrics.cardsSuppressed++
      return
    }
    let verdict: FactVerdict = out.verdict
    if (verdict === 'false' && out.sources.length === 0) {
      verdict = 'unverified'
    }

    this.metrics.cardsEmitted++
    this.events.onInsight({
      remoteId: pendingId,
      kind: 'factcheck',
      timestampSec,
      claim,
      verdict,
      title: out.title,
      summary: out.summary,
      sources: out.sources,
      confidence: out.confidence,
    })
  }

  private async runAssistTask(
    item: { kind: 'term' | 'info' | 'question' | 'risk'; topic: string; needsSearch: boolean; searchQuery?: string },
    context: string,
    timestampSec: number,
  ): Promise<void> {
    const pendingId = crypto.randomUUID()
    this.events.onPending?.(pendingId, item.kind, item.topic.slice(0, 28), timestampSec)
    const out = await this.provider.runAssist(item, context, this.mode)
    if (out.usedSearch) {
      this.metrics.searchCalls++
      this.metrics.estimatedAiCostUsd += COST_PER_SEARCH_CALL
    } else {
      this.metrics.estimatedAiCostUsd += COST_PER_ASSIST_NO_SEARCH
    }
    if (out.confidence === 'low' || !out.summary.trim()) {
      this.metrics.cardsSuppressed++
      return
    }

    this.metrics.cardsEmitted++
    this.events.onInsight({
      remoteId: pendingId,
      kind: item.kind,
      timestampSec,
      title: out.title,
      summary: out.summary,
      sources: out.sources,
      confidence: out.confidence,
    })
  }

  async handleManualAsk(query: string): Promise<void> {
    const trimmed = query.trim()
    if (!trimmed) return
    const pendingId = crypto.randomUUID()
    const timestampSec = this.buffer.getLatestTimestamp()
    const context = this.buffer.formatContext()
    this.events.onPending?.(pendingId, 'answer', trimmed.slice(0, 28), timestampSec)
    const out = await this.provider.runManualAsk(trimmed, context)
    if (out.usedSearch) {
      this.metrics.searchCalls++
      this.metrics.estimatedAiCostUsd += COST_PER_SEARCH_CALL
    }
    this.metrics.cardsEmitted++
    this.events.onInsight({
      remoteId: pendingId,
      kind: 'answer',
      timestampSec,
      claim: trimmed,
      title: out.title,
      summary: out.summary,
      sources: out.sources,
      confidence: 'high',
    })
  }
}
