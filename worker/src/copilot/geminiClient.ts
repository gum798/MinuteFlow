import type {
  ConfidenceLevel,
  FactVerdict,
  GatekeeperAssist,
  GatekeeperResult,
  InsightSource,
} from './types.ts'
import {
  ASSIST_SCHEMA,
  FACTCHECK_SCHEMA,
  GATEKEEPER_SCHEMA,
  MANUAL_ASK_SCHEMA,
  buildAssistPrompt,
  buildFactCheckPrompt,
  buildGatekeeperPrompt,
  buildManualAskPrompt,
} from './prompts.ts'
import type { CopilotIntensity, CopilotMode } from './types.ts'

export interface FactCheckOutput {
  verdict: FactVerdict
  title: string
  summary: string
  confidence: ConfidenceLevel
  sources: InsightSource[]
  usedSearch: boolean
}

export interface AssistOutput {
  title: string
  summary: string
  confidence: ConfidenceLevel
  sources: InsightSource[]
  usedSearch: boolean
}

export interface ManualAskOutput {
  title: string
  summary: string
  sources: InsightSource[]
  usedSearch: boolean
}

export interface AiProvider {
  runGatekeeper(
    context: string,
    recentChunk: string,
    mode: CopilotMode,
    intensity: CopilotIntensity,
  ): Promise<GatekeeperResult>
  runFactCheck(claim: string, context: string): Promise<FactCheckOutput>
  runAssist(item: GatekeeperAssist, context: string, mode: CopilotMode): Promise<AssistOutput>
  runManualAsk(query: string, context: string): Promise<ManualAskOutput>
  summarize(prompt: string): Promise<string>
}

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] }
    groundingMetadata?: {
      groundingChunks?: { web?: { uri?: string; title?: string } }[]
    }
  }[]
}

const GATEKEEPER_MODELS = ['gemini-2.5-flash-lite', 'gemini-2.5-flash']
const GROUNDED_MODELS = ['gemini-2.5-flash', 'gemini-3.5-flash']
const SUMMARY_MODELS = ['gemini-3.5-flash', 'gemini-2.5-flash']

function domainFromUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return undefined
  }
}

export function extractGroundingSources(json: GeminiResponse, limit = 3): InsightSource[] {
  const chunks = json.candidates?.[0]?.groundingMetadata?.groundingChunks ?? []
  const seen = new Set<string>()
  const sources: InsightSource[] = []
  for (const chunk of chunks) {
    const uri = chunk.web?.uri?.trim()
    if (!uri || seen.has(uri)) continue
    seen.add(uri)
    sources.push({
      title: chunk.web?.title?.trim() || domainFromUrl(uri) || '출처',
      url: uri,
      domain: domainFromUrl(uri),
    })
    if (sources.length >= limit) break
  }
  return sources
}

function extractText(json: GeminiResponse): string {
  const parts = json.candidates?.[0]?.content?.parts
  return parts ? parts.map(p => p.text ?? '').join('').trim() : ''
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
    return JSON.parse(cleaned) as T
  } catch {
    return fallback
  }
}

export class GeminiAiProvider implements AiProvider {
  private apiKey: string
  private fetchFn: typeof fetch

  constructor(
    apiKey: string,
    fetchFn: typeof fetch = fetch,
  ) {
    this.apiKey = apiKey
    this.fetchFn = fetchFn
  }

  private async callModels(
    models: string[],
    prompt: string,
    opts: { schema?: Record<string, unknown>; useGoogleSearch?: boolean; temperature?: number } = {},
  ): Promise<{ text: string; sources: InsightSource[] }> {
    let lastError = new Error('Gemini 호출 실패')
    for (const model of models) {
      try {
        const body: Record<string, unknown> = {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: opts.temperature ?? 0.2,
            ...(opts.schema
              ? { responseMimeType: 'application/json', responseSchema: opts.schema }
              : {}),
          },
          ...(opts.useGoogleSearch ? { tools: [{ google_search: {} }] } : {}),
        }
        const res = await this.fetchFn(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'x-goog-api-key': this.apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
        )
        if (!res.ok) {
          lastError = new Error(`Gemini HTTP ${res.status} (${model})`)
          continue
        }
        const json = (await res.json()) as GeminiResponse
        const text = extractText(json)
        if (!text) {
          lastError = new Error(`Gemini 빈 응답 (${model})`)
          continue
        }
        return { text, sources: opts.useGoogleSearch ? extractGroundingSources(json) : [] }
      } catch (e) {
        lastError = e instanceof Error ? e : new Error(String(e))
      }
    }
    throw lastError
  }

  async runGatekeeper(
    context: string,
    recentChunk: string,
    mode: CopilotMode,
    intensity: CopilotIntensity,
  ): Promise<GatekeeperResult> {
    const { text } = await this.callModels(
      GATEKEEPER_MODELS,
      buildGatekeeperPrompt(context, recentChunk, mode, intensity),
      { schema: GATEKEEPER_SCHEMA, temperature: 0.1 },
    )
    const parsed = parseJsonSafe<GatekeeperResult>(text, { action: 'skip', claims: [], assists: [] })
    return {
      action: parsed.action === 'trigger' ? 'trigger' : 'skip',
      claims: Array.isArray(parsed.claims) ? parsed.claims.slice(0, 2) : [],
      assists: Array.isArray(parsed.assists) ? parsed.assists.slice(0, 2) : [],
    }
  }

  async runFactCheck(claim: string, context: string): Promise<FactCheckOutput> {
    const { text, sources } = await this.callModels(
      GROUNDED_MODELS,
      buildFactCheckPrompt(claim, context),
      { schema: FACTCHECK_SCHEMA, useGoogleSearch: true, temperature: 0.1 },
    )
    const parsed = parseJsonSafe<Omit<FactCheckOutput, 'sources' | 'usedSearch'>>(text, {
      verdict: 'unverified',
      title: '확인 불가',
      summary: '근거를 충분히 확보하지 못했습니다.',
      confidence: 'low',
    })
    return { ...parsed, sources, usedSearch: true }
  }

  async runAssist(item: GatekeeperAssist, context: string, mode: CopilotMode): Promise<AssistOutput> {
    const { text, sources } = await this.callModels(
      item.needsSearch ? GROUNDED_MODELS : GATEKEEPER_MODELS,
      buildAssistPrompt(item, context, mode),
      { schema: ASSIST_SCHEMA, useGoogleSearch: item.needsSearch, temperature: 0.25 },
    )
    const parsed = parseJsonSafe<Omit<AssistOutput, 'sources' | 'usedSearch'>>(text, {
      title: item.topic.slice(0, 20),
      summary: '',
      confidence: 'low',
    })
    return { ...parsed, sources, usedSearch: item.needsSearch }
  }

  async runManualAsk(query: string, context: string): Promise<ManualAskOutput> {
    const { text, sources } = await this.callModels(
      GROUNDED_MODELS,
      buildManualAskPrompt(query, context),
      { schema: MANUAL_ASK_SCHEMA, useGoogleSearch: true, temperature: 0.2 },
    )
    const parsed = parseJsonSafe<Omit<ManualAskOutput, 'sources' | 'usedSearch'>>(text, {
      title: '질문 답변',
      summary: text.slice(0, 220),
    })
    return { ...parsed, sources, usedSearch: true }
  }

  async summarize(prompt: string): Promise<string> {
    const { text } = await this.callModels(SUMMARY_MODELS, prompt, { temperature: 0.3 })
    return text
  }
}

// API 키 없이 로컬 개발/리플레이 평가에서 UX를 검증하기 위한 결정적 Mock 제공자.
const CLAIM_RE = /(\d+(?:\.\d+)?\s*(?:%|퍼센트|억|만|조|원|달러|년|배|명|GB|MB)|20\d{2}년)/
const TERM_DICT: Record<string, string> = {
  RAG: '검색 증강 생성(Retrieval-Augmented Generation): 외부 문서에서 근거를 찾아 LLM 답변의 환각을 줄이는 기법입니다.',
  MoR: '판매 기록자(Merchant of Record): Polar처럼 글로벌 결제·부가세(VAT)·세금 신고를 대행하는 결제 주체입니다.',
  KPI: '핵심 성과 지표(Key Performance Indicator): 목표 달성 수준을 수치로 측정하는 지표입니다.',
  LTV: '고객 생애 가치(Lifetime Value): 한 고객이 서비스 이용 기간 전체에 걸쳐 만들어내는 총 수익입니다.',
  CAC: '고객 획득 비용(Customer Acquisition Cost): 신규 유료 고객 1명을 데려오는 데 드는 마케팅·영업 비용입니다.',
  ARR: '연간 반복 매출(Annual Recurring Revenue): 구독형 매출을 연 단위로 환산한 핵심 성장 지표입니다.',
  WebGPU: '브라우저가 GPU에 직접 접근해 로컬 AI 모델(Whisper 등)을 고속 추론하게 해주는 웹 표준 API입니다.',
}

export class MockAiProvider implements AiProvider {
  async runGatekeeper(
    _context: string,
    recentChunk: string,
    _mode: CopilotMode,
    _intensity: CopilotIntensity,
  ): Promise<GatekeeperResult> {
    const claims: GatekeeperResult['claims'] = []
    const assists: GatekeeperResult['assists'] = []

    const claimMatch = CLAIM_RE.exec(recentChunk)
    if (claimMatch) {
      claims.push({
        claim: recentChunk.slice(0, 80),
        searchQuery: claimMatch[0],
      })
    }

    for (const term of Object.keys(TERM_DICT)) {
      if (recentChunk.toUpperCase().includes(term.toUpperCase())) {
        assists.push({
          kind: 'term',
          topic: term,
          needsSearch: false,
        })
        break
      }
    }

    if (assists.length === 0 && /리스크|비용|예산|적자|마진/.test(recentChunk)) {
      assists.push({
        kind: 'risk',
        topic: '단위 경제·마진 확인 포인트',
        needsSearch: false,
      })
    }

    if (claims.length === 0 && assists.length === 0) {
      return { action: 'skip', claims: [], assists: [] }
    }
    return { action: 'trigger', claims, assists }
  }

  async runFactCheck(claim: string): Promise<FactCheckOutput> {
    const isLikelyWrong = /120%|300%|2010년.*아이폰|무료.*무제한.*GPU|99\.9%/.test(claim)
    return {
      verdict: isLikelyWrong ? 'false' : 'verified',
      title: isLikelyWrong ? '수치 재확인 필요 (Mock)' : '수치 맥락 확인 (Mock)',
      summary: isLikelyWrong
        ? '모의 검증 결과 언급된 수치와 일반 기준 사이에 차이가 있습니다. 실 API 키로 재확인하세요.'
        : '모의 검증 통과: 대화 중 언급된 수치·기준이 테스트 시나리오 범위와 일치합니다.',
      confidence: 'high',
      sources: [
        { title: 'Mock Verification Source', url: 'https://example.com/mock-source', domain: 'example.com' },
      ],
      usedSearch: true,
    }
  }

  async runAssist(item: GatekeeperAssist): Promise<AssistOutput> {
    const dictDesc = TERM_DICT[item.topic]
    return {
      title: dictDesc ? `${item.topic} 용어 해설` : item.topic.slice(0, 20),
      summary:
        dictDesc ??
        '변동비(실시간 STT·검색 API)는 사용 시간에 비례하므로 월 포함 시간과 초과 충전 구조를 함께 검토하세요.',
      confidence: 'high',
      sources: [],
      usedSearch: item.needsSearch,
    }
  }

  async runManualAsk(query: string): Promise<ManualAskOutput> {
    return {
      title: `질문: ${query.slice(0, 18)}`,
      summary: `Mock 답변 — "${query}"에 대한 실시간 검색 결과 요약입니다. worker/.dev.vars에 GEMINI_API_KEY를 설정하면 실제 Google 검색 근거로 답변합니다.`,
      sources: [{ title: 'Mock Search Result', url: 'https://example.com/mock-ask', domain: 'example.com' }],
      usedSearch: true,
    }
  }

  async summarize(): Promise<string> {
    return '## 논의 요지\n- Mock 요약입니다. 실 요약을 위해 `GEMINI_API_KEY`를 설정해주세요.'
  }
}
