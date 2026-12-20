import { describe, expect, test } from 'vitest'
import { buildDeepgramUrl, parseDeepgramMessage } from './deepgram'

describe('Deepgram Nova-3 helper', () => {
  test('한국어 선택 시 multi + ko/en language_hint + diarize + keyterm 포함', () => {
    const url = buildDeepgramUrl({ language: 'ko-KR', keyterms: ['MinuteFlow', 'Polar'] })
    expect(url).toContain('model=nova-3')
    expect(url).toContain('language=multi')
    expect(url).toContain('language_hint=ko')
    expect(url).toContain('language_hint=en')
    expect(url).toContain('diarize=true')
    expect(url).toContain('keyterm=MinuteFlow')
    expect(url).toContain('keyterm=Polar')
  })

  test('영어 선택 시 language=en 단일 모드', () => {
    const url = buildDeepgramUrl({ language: 'en-US' })
    expect(url).toContain('language=en')
    expect(url).not.toContain('language_hint=ko')
  })

  test('Results 메시지에서 텍스트·시각·최빈 화자(SPK1/SPK2)를 파싱한다', () => {
    const raw = JSON.stringify({
      type: 'Results',
      is_final: true,
      speech_final: true,
      start: 12.5,
      duration: 3.2,
      channel: {
        alternatives: [
          {
            transcript: '안녕하세요 반갑습니다',
            words: [
              { word: '안녕하세요', speaker: 1 },
              { word: '반갑습니다', speaker: 1 },
              { word: '네', speaker: 0 },
            ],
          },
        ],
      },
    })
    const parsed = parseDeepgramMessage(raw)
    expect(parsed).toEqual({
      kind: 'transcript',
      text: '안녕하세요 반갑습니다',
      isFinal: true,
      speechFinal: true,
      startSec: 12.5,
      endSec: 15.7,
      speaker: 'SPK2',
    })
  })

  test('빈 transcript나 알 수 없는 타입은 null', () => {
    expect(parseDeepgramMessage(JSON.stringify({ type: 'Metadata' }))).toBeNull()
    expect(parseDeepgramMessage(JSON.stringify({ type: 'Results', channel: { alternatives: [{ transcript: '  ' }] } }))).toBeNull()
  })
})
