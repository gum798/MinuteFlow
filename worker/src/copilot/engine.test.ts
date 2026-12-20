import { describe, expect, test, vi } from 'vitest'
import { CopilotEngine } from './engine'
import type { AiProvider } from './geminiClient'
import type { InsightPayload } from './types'

function createMockProvider(overrides: Partial<AiProvider> = {}): AiProvider {
  return {
    runGatekeeper: vi.fn(async () => ({ action: 'skip' as const, claims: [], assists: [] })),
    runFactCheck: vi.fn(async () => ({
      verdict: 'verified' as const,
      title: '사실 확인',
      summary: '근거와 일치합니다.',
      confidence: 'high' as const,
      sources: [{ title: 'Source', url: 'https://example.com', domain: 'example.com' }],
      usedSearch: true,
    })),
    runAssist: vi.fn(async () => ({
      title: 'RAG 해설',
      summary: '검색 증강 생성 기법입니다.',
      confidence: 'high' as const,
      sources: [],
      usedSearch: false,
    })),
    runManualAsk: vi.fn(async () => ({
      title: '질문 답변',
      summary: '답변 본문입니다.',
      sources: [{ title: 'Ref', url: 'https://example.com/ask', domain: 'example.com' }],
      usedSearch: true,
    })),
    summarize: vi.fn(async () => '## 요약'),
    ...overrides,
  }
}

describe('CopilotEngine', () => {
  test('Gatekeeper가 skip하면 Stage 2를 호출하지 않는다', async () => {
    const provider = createMockProvider()
    const emitted: InsightPayload[] = []
    const engine = new CopilotEngine(provider, { onInsight: i => emitted.push(i) })
    await engine.onFinalUtterance({ text: '오늘 점심 뭐 드실래요? 맛있게 드세요.', startSec: 0, endSec: 3 }, { nowMs: 1000 })
    expect(provider.runGatekeeper).toHaveBeenCalledTimes(1)
    expect(provider.runFactCheck).not.toHaveBeenCalled()
    expect(provider.runAssist).not.toHaveBeenCalled()
    expect(emitted).toHaveLength(0)
    expect(engine.getMetrics().gatekeeperSkips).toBe(1)
  })

  test('출처 없는 false 판정은 unverified로 강등한다', async () => {
    const provider = createMockProvider({
      runGatekeeper: vi.fn(async () => ({
        action: 'trigger' as const,
        claims: [{ claim: '수치가 90%다', searchQuery: '수치 90%' }],
        assists: [],
      })),
      runFactCheck: vi.fn(async () => ({
        verdict: 'false' as const,
        title: '오류 주장',
        summary: '근거 없는 반박',
        confidence: 'medium' as const,
        sources: [],
        usedSearch: true,
      })),
    })
    const emitted: InsightPayload[] = []
    const engine = new CopilotEngine(provider, { onInsight: i => emitted.push(i) })
    await engine.onFinalUtterance({ text: '올해 전환율이 90%라고 발표됐습니다.', startSec: 0, endSec: 4 }, { nowMs: 1000 })
    expect(emitted).toHaveLength(1)
    expect(emitted[0].verdict).toBe('unverified')
  })

  test('confidence=low인 카드는 노출을 억제한다', async () => {
    const provider = createMockProvider({
      runGatekeeper: vi.fn(async () => ({
        action: 'trigger' as const,
        claims: [{ claim: '모호한 주장', searchQuery: '모호한 주장' }],
        assists: [],
      })),
      runFactCheck: vi.fn(async () => ({
        verdict: 'unverified' as const,
        title: '불명확',
        summary: '확신이 부족합니다',
        confidence: 'low' as const,
        sources: [],
        usedSearch: true,
      })),
    })
    const emitted: InsightPayload[] = []
    const engine = new CopilotEngine(provider, { onInsight: i => emitted.push(i) })
    await engine.onFinalUtterance({ text: '시장 규모가 그쯤 될 것 같습니다.', startSec: 0, endSec: 4 }, { nowMs: 1000 })
    expect(emitted).toHaveLength(0)
    expect(engine.getMetrics().cardsSuppressed).toBe(1)
  })

  test('동일 주장은 중복 방지되어 두 번 호출되지 않는다', async () => {
    const provider = createMockProvider({
      runGatekeeper: vi.fn(async () => ({
        action: 'trigger' as const,
        claims: [{ claim: '아이폰 출시 2010년', searchQuery: '아이폰 출시 연도' }],
        assists: [],
      })),
    })
    const emitted: InsightPayload[] = []
    const engine = new CopilotEngine(provider, { onInsight: i => emitted.push(i) })
    await engine.onFinalUtterance({ text: '아이폰 첫 출시가 2010년 맞죠?', startSec: 0, endSec: 4 }, { nowMs: 1000 })
    await engine.onFinalUtterance({ text: '정말 아이폰 출시가 2010년이었다니까요.', startSec: 15, endSec: 19 }, { nowMs: 20_000 })
    expect(provider.runFactCheck).toHaveBeenCalledTimes(1)
    expect(emitted).toHaveLength(1)
  })

  test('handleManualAsk는 Gatekeeper를 우회하고 answer 카드를 발행한다', async () => {
    const provider = createMockProvider()
    const pending: string[] = []
    const emitted: InsightPayload[] = []
    const engine = new CopilotEngine(provider, {
      onPending: id => pending.push(id),
      onInsight: i => emitted.push(i),
    })
    await engine.handleManualAsk('Polar 수수료가 얼마야?')
    expect(provider.runGatekeeper).not.toHaveBeenCalled()
    expect(provider.runManualAsk).toHaveBeenCalledTimes(1)
    expect(pending).toHaveLength(1)
    expect(emitted[0].kind).toBe('answer')
  })
})
