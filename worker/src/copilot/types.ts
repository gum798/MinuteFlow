export type CopilotMode = 'meeting' | 'sales' | 'interview' | 'lecture' | 'general'
export type CopilotIntensity = 'quiet' | 'balanced' | 'active'
export type InsightKind = 'factcheck' | 'term' | 'info' | 'question' | 'risk' | 'answer'
export type FactVerdict = 'verified' | 'partially_true' | 'false' | 'unverified'
export type ConfidenceLevel = 'high' | 'medium' | 'low'

export interface InsightSource {
  title: string
  url: string
  domain?: string
}

export interface InsightPayload {
  remoteId: string
  kind: InsightKind
  timestampSec: number
  claim?: string
  verdict?: FactVerdict
  title: string
  summary: string
  sources: InsightSource[]
  confidence: ConfidenceLevel
}

export interface Utterance {
  text: string
  speaker?: string
  startSec: number
  endSec: number
}

export interface GatekeeperClaim {
  claim: string
  searchQuery: string
}

export interface GatekeeperAssist {
  kind: 'term' | 'info' | 'question' | 'risk'
  topic: string
  needsSearch: boolean
  searchQuery?: string
}

export interface GatekeeperResult {
  action: 'skip' | 'trigger'
  claims: GatekeeperClaim[]
  assists: GatekeeperAssist[]
}

export type ClientWsMsg =
  | { type: 'config'; mode: CopilotMode; intensity: CopilotIntensity; language: string; keyterms?: string[] }
  | { type: 'ask'; query: string }
  | { type: 'mock_utterance'; text: string; speaker?: string; startSec?: number; endSec?: number }
  | { type: 'stop' }

export type ServerWsMsg =
  | { type: 'ready'; sessionId: string; mode: CopilotMode; intensity: CopilotIntensity; providerMode: 'live' | 'mock'; remainingSec: number }
  | { type: 'transcript'; text: string; isFinal: boolean; speechFinal: boolean; startSec: number; endSec: number; speaker?: string }
  | { type: 'insight_pending'; pendingId: string; kind: InsightKind; label: string; timestampSec: number }
  | { type: 'insight'; insight: InsightPayload }
  | { type: 'usage'; billedSec: number; remainingSec: number }
  | { type: 'warning'; code: string; message: string }
  | { type: 'error'; message: string }
