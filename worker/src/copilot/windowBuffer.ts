import type { CopilotIntensity, Utterance } from './types.ts'

const WINDOW_SEC = 45
const MAX_CONTEXT_CHARS = 1500
const DEDUPE_TTL_MS = 10 * 60 * 1000 // 10분 중복 방지
const MIN_EVAL_CHARS = 14

export const INTENSITY_COOLDOWN_MS: Record<CopilotIntensity, number> = {
  quiet: 25_000,
  balanced: 12_000,
  active: 6_000,
}

export function normalizeDedupeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s.,!?·…"'`~()\[\]{}:;/\\_-]+/g, '')
    .slice(0, 80)
}

export class ConversationWindowBuffer {
  private utterances: Utterance[] = []
  private pending: Utterance[] = []
  private seen = new Map<string, number>()
  private lastEvaluatedMs = 0
  private lastTimestampSec = 0

  addUtterance(utt: Utterance): void {
    const trimmed = utt.text.trim()
    if (!trimmed) return
    const item = { ...utt, text: trimmed }
    this.utterances.push(item)
    this.pending.push(item)
    this.lastTimestampSec = Math.max(this.lastTimestampSec, item.endSec)
    this.pruneWindow()
  }

  private pruneWindow(): void {
    const cutoffSec = this.lastTimestampSec - WINDOW_SEC
    while (this.utterances.length > 1 && this.utterances[0].endSec < cutoffSec) {
      this.utterances.shift()
    }
    while (this.utterances.length > 1 && this.formatContext().length > MAX_CONTEXT_CHARS) {
      this.utterances.shift()
    }
  }

  pendingText(): string {
    return this.pending
      .map(u => (u.speaker ? `[${u.speaker}] ${u.text}` : u.text))
      .join(' ')
      .trim()
  }

  shouldEvaluate(intensity: CopilotIntensity, nowMs = Date.now(), force = false): boolean {
    if (this.pending.length === 0) return false
    const textLen = this.pending.reduce((sum, u) => sum + u.text.length, 0)
    if (!force && textLen < MIN_EVAL_CHARS) return false
    if (this.lastEvaluatedMs === 0) return true
    if (force) return true
    return nowMs - this.lastEvaluatedMs >= INTENSITY_COOLDOWN_MS[intensity]
  }

  consumePending(nowMs = Date.now()): { chunkText: string; timestampSec: number } {
    const chunkText = this.pendingText()
    const timestampSec = this.pending.at(-1)?.endSec ?? this.lastTimestampSec
    this.pending = []
    this.lastEvaluatedMs = nowMs
    return { chunkText, timestampSec }
  }

  isDuplicate(key: string, nowMs = Date.now()): boolean {
    const norm = normalizeDedupeKey(key)
    if (!norm) return true
    this.pruneSeen(nowMs)
    const at = this.seen.get(norm)
    return at !== undefined && nowMs - at < DEDUPE_TTL_MS
  }

  remember(key: string, nowMs = Date.now()): void {
    const norm = normalizeDedupeKey(key)
    if (!norm) return
    this.pruneSeen(nowMs)
    this.seen.set(norm, nowMs)
  }

  private pruneSeen(nowMs: number): void {
    for (const [k, at] of this.seen.entries()) {
      if (nowMs - at >= DEDUPE_TTL_MS) this.seen.delete(k)
    }
  }

  formatContext(): string {
    return this.utterances
      .map(u => (u.speaker ? `[${u.speaker}] ${u.text}` : u.text))
      .join('\n')
  }

  getLatestTimestamp(): number {
    return this.lastTimestampSec
  }
}
