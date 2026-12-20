// 녹음 후처리 파이프라인. 두 진입점이 있다:
//  - runPartPipeline: 녹음 중 완성된 부(part)를 백그라운드에서 재전사→화자 구분 (요약 없음)
//  - runFinalPipeline: 세션 종료/자동 정리 시 — 여러 부면 전체 통합 재전사·화자 구분 후 통합 요약,
//    단일 부면 마지막 부만 후처리(재전사·화자 구분, too-long 가드) 후 요약
// 모든 실행은 enqueue()를 거쳐 직렬화된다 — Whisper 모델이 동시에 둘 이상 로드되는 것을 막고,
// 부 후처리와 최종 요약이 서로 겹치지 않게 자연히 순서가 정해진다. fire-and-forget으로 호출된다.

import { retranscribeMeeting, diarizeMeeting, retranscribeGroup, diarizeGroup, summarizeMeeting, summarizeGroup } from './meetingActions'
import { getSegments } from './store/meetings'
import { dlog } from './debug'
import type { SummaryTemplate } from './summarize/prompts'

// 순차 실행 큐의 꼬리. enqueue마다 chain.then(fn)으로 이어 붙인다.
let chain: Promise<void> = Promise.resolve()

// 파이프라인 busy 신호 — enqueue 시점에 '동기적으로' 켜지고 해당 fn이 끝나면 꺼진다.
// 잡 스토어(runJob)는 첫 잡이 등록되기까지 비동기 틈이 있어, 자동 새로고침 가드가 그 틈에
// "한가하다"고 오판해 막 시작한 자동 정리를 페이지째 죽일 수 있다(녹음 종료 직후·잡 사이).
// 이 카운터가 enqueue부터 완료까지 전 구간을 덮는다.
let pendingCount = 0
const pipelineListeners = new Set<() => void>()
function notifyPipeline(): void { for (const l of pipelineListeners) l() }

export function subscribePipeline(listener: () => void): () => void {
  pipelineListeners.add(listener)
  return () => pipelineListeners.delete(listener)
}

export function getPipelineBusy(): boolean {
  return pendingCount > 0
}

/**
 * fn을 순차 큐에 넣고, 이번 fn의 완료를 나타내는 promise를 반환한다.
 * 앞선 작업이 실패해도 큐는 끊기지 않는다(다음 fn은 계속 실행) — chain은 항상 거부되지 않게 유지한다.
 */
export function enqueue(fn: () => Promise<void>): Promise<void> {
  pendingCount++
  notifyPipeline()
  // busy 해제(finally)를 반환 promise 체인 안에 두어, 호출자가 완료를 관측하는 시점엔
  // busy도 이미 풀려 있게 한다(별도 체인이면 한 마이크로태스크 늦어 가드가 어긋난다).
  const result = chain.then(() => Promise.resolve().then(fn).finally(() => { pendingCount--; notifyPipeline() }))
  chain = result.catch(() => {}) // 체인은 절대 거부하지 않게 하여 이후 작업이 계속 실행되도록
  return result
}

/**
 * 완성된 한 부(part)의 후처리: 재전사 → 화자 구분 (요약 없음 — 요약은 세션 종료 시 통합해서 한다).
 * 재전사가 오디오 없음('no-audio')이거나 실패(throw)면 중단. 예외는 이미 job-done 이벤트로 표면화된다.
 * 반환값 true = 녹음이 너무 길어 재전사·화자 구분을 건너뛴 경우(요약 단계에서 안내에 사용).
 */
export async function runPartPipeline(meetingId: string): Promise<boolean> {
  try {
    const transcribed = await retranscribeMeeting(meetingId)
    if (transcribed === 'too-long') return true // 디코딩 불가 — 화자 구분도 건너뛰고, 요약만 이어서
    if (transcribed === 'no-audio') return false // 재전사할 오디오가 없으면 화자 구분도 의미 없음
    await diarizeMeeting(meetingId)
  } catch {
    // 어느 단계든 던지면 중단. 에러는 이미 runJob의 job-done(error) 이벤트로 알려졌다.
  }
  return false
}

/**
 * 전 부의 확정 세그먼트가 이미 실시간 클라우드 AI 전사('live-cloud')로 저장되어 있는지 판별한다.
 * 빈 세그먼트면 false를 반환한다(기존 테스트·일반 녹음은 재전사 경로 유지).
 */
export async function hasLiveCloudSegments(partIds: string[]): Promise<{ allLiveCloud: boolean; allHaveSpeakers: boolean }> {
  try {
    let totalFinals = 0
    let allLiveCloud = true
    let allHaveSpeakers = true
    for (const id of partIds) {
      const finals = (await getSegments(id)).filter(s => s.isFinal)
      if (finals.length === 0) return { allLiveCloud: false, allHaveSpeakers: false }
      totalFinals += finals.length
      if (!finals.every(s => s.source === 'live-cloud')) allLiveCloud = false
      if (!finals.every(s => Boolean(s.speaker))) allHaveSpeakers = false
    }
    return {
      allLiveCloud: totalFinals > 0 && allLiveCloud,
      allHaveSpeakers: totalFinals > 0 && allHaveSpeakers,
    }
  } catch {
    return { allLiveCloud: false, allHaveSpeakers: false }
  }
}

/**
 * 최종 파이프라인(세션 종료·자동 정리).
 * - live-cloud 전사가 이미 확보되어 있으면 로컬 Whisper 재전사(화자 포함 시 화자 구분도)를 건너뛰고 즉시 요약한다.
 * - 여러 부면 전체를 통합 재전사(retranscribeGroup)·화자 구분(diarizeGroup) 후 summarizeGroup.
 * - 단일 부면 마지막 부만 후처리(runPartPipeline, too-long 가드 포함) 후 summarizeMeeting.
 * - 진행/결과는 마지막 부 화면에 표시된다(runJob은 마지막 부 id에 싣는다).
 */
export async function runFinalPipeline(partIds: string[], template: SummaryTemplate = 'minutes'): Promise<void> {
  if (partIds.length === 0) return
  const lastId = partIds[partIds.length - 1]
  // 재전사·화자 구분 — 한 단계가 실패해도 내부에서 잡고 다음으로 넘어간다.
  // skipped=true면 녹음이 너무 길어 이 두 단계를 건너뛴 것(요약은 기존 자막으로 계속 진행).
  let skipped = false
  const liveInfo = await hasLiveCloudSegments(partIds)
  if (liveInfo.allLiveCloud) {
    dlog('pipeline', `live-cloud 전사 감지 — 로컬 재전사 생략 (allHaveSpeakers=${liveInfo.allHaveSpeakers})`)
    if (!liveInfo.allHaveSpeakers) {
      if (partIds.length > 1) {
        try { await diarizeGroup(partIds) } catch (e) { dlog('pipeline', '그룹 화자 구분 실패', e) }
      } else {
        try { await diarizeMeeting(lastId) } catch (e) { dlog('pipeline', '화자 구분 실패', e) }
      }
    }
  } else if (partIds.length > 1) {
    // 그룹: 전 부를 통합 재전사·화자 구분(엔진 1회 로드, 한 번에 한 부 디코딩).
    dlog('pipeline', `그룹 통합 처리 시작 (${partIds.length}부)`)
    try { await retranscribeGroup(partIds) } catch (e) { dlog('pipeline', '그룹 재전사 실패', e) }
    try { await diarizeGroup(partIds) } catch (e) { dlog('pipeline', '그룹 화자 구분 실패', e) }
  } else {
    // 단일 부: 기존 경로(too-long 가드 포함).
    skipped = await runPartPipeline(lastId)
  }
  // 요약 결과를 사용자에게 알린다 — 자동 처리는 화면 밖에서 도는 경우가 많아, 끝났는지·왜 안 됐는지 보이게.
  let outcome: 'done' | 'no-key' | 'no-segments' | 'no-content' | 'error' = 'error'
  try {
    outcome = partIds.length > 1
      ? await summarizeGroup(partIds, template)
      : await summarizeMeeting(lastId, template)
  } catch {
    outcome = 'error'
  }
  dlog('pipeline', `완료 outcome=${outcome} skipped=${skipped}`)
  // 너무 긴 녹음이면 "재전사·화자 구분을 건너뛰고 기존 자막으로 처리했다"고 명확히 알린다.
  const skipNote = '녹음이 너무 길어(2시간 초과) 재전사·화자 구분은 건너뛰고 기존 자막으로 처리했어요.'
  const message = (skipped
    ? {
      done: `${skipNote} AI 요약이 준비됐습니다.`,
      'no-key': `${skipNote} AI 요약은 설정에 Gemini 키를 넣으면 됩니다.`,
      'no-segments': `${skipNote} 요약할 대화 내용이 충분하지 않았습니다.`,
      'no-content': `${skipNote} 요약할 대화 내용이 충분하지 않았습니다.`,
      error: '녹음이 너무 길어 재전사·화자 구분을 건너뛰었고, 요약 중 문제가 있었어요. 다시 시도해주세요.',
    }
    : liveInfo.allLiveCloud
      ? {
        done: '실시간 AI 전사를 바탕으로 요약이 준비됐어요.',
        'no-key': '실시간 AI 전사가 저장됐어요. AI 요약은 로그인하거나 Gemini 키를 넣으면 됩니다.',
        'no-segments': '실시간 AI 전사는 저장됐어요. 요약할 대화 내용이 충분하지 않았습니다.',
        'no-content': '실시간 AI 전사는 저장됐어요. 요약할 대화 내용이 충분하지 않았습니다.',
        error: '요약 중 문제가 있었어요. 회의록에서 다시 시도해주세요.',
      }
      : {
        done: '자동 정리가 끝났어요 — 회의록·화자·요약이 준비됐습니다.',
        'no-key': '재전사·화자 구분을 끝냈어요. AI 요약은 설정에 Gemini 키를 넣으면 자동으로 됩니다.',
        'no-segments': '재전사·화자 구분을 끝냈어요. 요약할 대화 내용이 충분하지 않았습니다.',
        'no-content': '재전사·화자 구분을 끝냈어요. 요약할 대화 내용이 충분하지 않았습니다.',
        error: '자동 정리 중 문제가 있었어요. 회의록에서 다시 시도해주세요.',
      })[outcome]
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('minuteflow:pipeline-done', { detail: { meetingId: lastId, outcome, message } }))
  }
}

/**
 * 회의 하나에 대한 자동 파이프라인 (호환 유지). 이제 단일-부 최종 파이프라인에 위임한다.
 */
export async function runAutoPipeline(meetingId: string): Promise<void> {
  await runFinalPipeline([meetingId])
}

/** 테스트 간 큐 상태 누수를 막는다. */
export function __resetPipelineForTests(): void {
  chain = Promise.resolve()
  pendingCount = 0
  pipelineListeners.clear()
}
