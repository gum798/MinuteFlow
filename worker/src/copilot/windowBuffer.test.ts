import { describe, expect, test } from 'vitest'
import { ConversationWindowBuffer, normalizeDedupeKey } from './windowBuffer'

describe('ConversationWindowBuffer', () => {
  test('슬라이딩 윈도우는 45초 이전 발화를 정리한다', () => {
    const buf = new ConversationWindowBuffer()
    buf.addUtterance({ text: '아주 오래된 발화', startSec: 0, endSec: 5 })
    buf.addUtterance({ text: '최근 발화입니다', startSec: 55, endSec: 60 })
    const ctx = buf.formatContext()
    expect(ctx).not.toContain('아주 오래된 발화')
    expect(ctx).toContain('최근 발화입니다')
  })

  test('쿨다운은 강도에 따라 다르게 적용된다', () => {
    const buf = new ConversationWindowBuffer()
    buf.addUtterance({ text: '이 문장은 충분히 긴 첫 번째 발화입니다.', startSec: 0, endSec: 4 })
    expect(buf.shouldEvaluate('balanced', 1000)).toBe(true)
    buf.consumePending(1000)

    buf.addUtterance({ text: '두 번째 충분히 긴 발화 문장입니다.', startSec: 5, endSec: 9 })
    expect(buf.shouldEvaluate('balanced', 5000)).toBe(false)
    expect(buf.shouldEvaluate('active', 7500)).toBe(true)
    expect(buf.shouldEvaluate('quiet', 20000)).toBe(false)
    expect(buf.shouldEvaluate('quiet', 27000)).toBe(true)
  })

  test('중복 키는 10분 이내에 true, 이후에 false 반환', () => {
    const buf = new ConversationWindowBuffer()
    buf.remember('claim:Deepgram 가격', 1000)
    expect(buf.isDuplicate('claim:deepgram가격', 5000)).toBe(true)
    expect(buf.isDuplicate('claim:deepgram가격', 1000 + 11 * 60 * 1000)).toBe(false)
  })

  test('normalizeDedupeKey는 공백/구두점을 제거하고 소문자화', () => {
    expect(normalizeDedupeKey('  RAG, API! (v2) ')).toBe('ragapiv2')
  })
})
