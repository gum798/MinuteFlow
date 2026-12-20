import type { CopilotIntensity, CopilotMode, GatekeeperAssist } from './types.ts'

const MODE_LABELS: Record<CopilotMode, string> = {
  meeting: '비즈니스 회의',
  sales: '영업·협상',
  interview: '면접',
  lecture: '강의·학습',
  general: '자유 대화',
}

const INTENSITY_RULES: Record<CopilotIntensity, string> = {
  quiet: '조용함: 명백히 틀릴 가능성이 있는 핵심 수치·날짜·법규·제품 스펙 오류나, 모르면 대화 진행이 어려운 핵심 전문용어만 추출한다. (가급적 skip)',
  balanced: '보통: 검증 가치가 높은 사실 주장(수치·통계·연도·가격·법규·기업 동향)과 대화에 실질 도움이 되는 용어·배경·후속 질문만 선별한다.',
  active: '적극적: 사실 주장, 전문용어, 참고 배경 수치, 좋은 후속 질문 및 리스크/반론 포인트를 폭넓게 제안한다. 단 순수 인사·감탄·잡담은 여전히 skip한다.',
}

export const GATEKEEPER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    action: { type: 'STRING', enum: ['skip', 'trigger'] },
    claims: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          claim: { type: 'STRING' },
          searchQuery: { type: 'STRING' },
        },
        required: ['claim', 'searchQuery'],
      },
    },
    assists: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          kind: { type: 'STRING', enum: ['term', 'info', 'question', 'risk'] },
          topic: { type: 'STRING' },
          needsSearch: { type: 'BOOLEAN' },
          searchQuery: { type: 'STRING' },
        },
        required: ['kind', 'topic', 'needsSearch'],
      },
    },
  },
  required: ['action', 'claims', 'assists'],
}

export const FACTCHECK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    verdict: { type: 'STRING', enum: ['verified', 'partially_true', 'false', 'unverified'] },
    title: { type: 'STRING' },
    summary: { type: 'STRING' },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
  },
  required: ['verdict', 'title', 'summary', 'confidence'],
}

export const ASSIST_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    summary: { type: 'STRING' },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
  },
  required: ['title', 'summary', 'confidence'],
}

export const MANUAL_ASK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    summary: { type: 'STRING' },
  },
  required: ['title', 'summary'],
}

export function buildGatekeeperPrompt(
  context: string,
  recentChunk: string,
  mode: CopilotMode,
  intensity: CopilotIntensity,
): string {
  return [
    `당신은 실시간 ${MODE_LABELS[mode]} AI 코파일럿의 1단계 필터(Gatekeeper)다.`,
    '최근 발화만 보고 웹 검색 팩트체크나 대화 도움 카드를 띄울 가치가 있는지 판별한다.',
    '',
    '절대 규칙:',
    '- 인사말, 맞장구, 잡담, 일정 조율, 단순 개인 의견·감정은 반드시 action="skip", claims=[], assists=[]로 반환한다.',
    '- claims는 최대 2개, assists는 최대 2개까지만 고른다.',
    `- 개입 강도 기준: ${INTENSITY_RULES[intensity]}`,
    '- claim은 검색으로 참/거짓을 확인할 수 있는 구체적 문장으로 적는다.',
    '- searchQuery는 한국어 또는 영어로 가장 정확한 검색 쿼리로 작성한다.',
    '',
    '[이전 맥락]',
    context || '(없음)',
    '',
    '[방금 들어온 발화]',
    recentChunk,
  ].join('\n')
}

export function buildFactCheckPrompt(claim: string, context: string): string {
  return [
    '아래 대화 중 나온 사실 주장을 Google 검색 결과를 바탕으로 객관적으로 검증하라.',
    '',
    '판정 기준:',
    '- verified: 신뢰할 수 있는 출처와 명확히 일치',
    '- partially_true: 방향은 맞으나 수치·시점·범위 일부가 다르거나 조건부 사실',
    '- false: 신뢰할 수 있는 출처와 명백히 상충',
    '- unverified: 검색 근거가 부족하거나 출처 간 이견이 큼',
    '',
    '출력 규칙:',
    '- title: 20자 이내 한국어 한 줄 핵심 판정 제목',
    '- summary: 대화 중 2초 내 읽을 수 있게 한국어 1~2문장(최대 110자)으로 근거와 정확한 수치를 간결히 제시',
    '- 근거가 불충분하거나 확신이 낮으면 confidence="low"로 설정',
    '',
    `[검증할 주장] ${claim}`,
    '',
    '[대화 맥락]',
    context || '(없음)',
  ].join('\n')
}

export function buildAssistPrompt(item: GatekeeperAssist, context: string, mode: CopilotMode): string {
  const kindDesc: Record<GatekeeperAssist['kind'], string> = {
    term: '전문용어/약어를 비전문가도 즉시 이해하도록 설명',
    info: '대화에 도움이 되는 핵심 배경 수치·최신 맥락 제공',
    question: '지금 상대에게 던지면 좋은 핵심 후속 질문 1개 제안',
    risk: '놓치기 쉬운 리스크·반론·체크포인트 1개 지적',
  }
  return [
    `당신은 실시간 ${MODE_LABELS[mode]} 보조 코파일럿이다.`,
    `역할: ${kindDesc[item.kind]}`,
    '',
    '출력 규칙:',
    '- title: 20자 이내 한국어 짧은 제목',
    '- summary: 대화 중 빠르게 훑어볼 수 있게 한국어 1~2문장(최대 110자)으로 작성',
    '- 불확실하거나 추측에 불과하면 confidence="low"로 설정',
    '',
    `[주제] ${item.topic}`,
    '',
    '[대화 맥락]',
    context || '(없음)',
  ].join('\n')
}

export function buildManualAskPrompt(query: string, context: string): string {
  return [
    '사용자가 대화 중 즉시 확인하고 싶은 질문을 보냈다. Google 검색과 대화 맥락을 활용해 한국어로 간결하고 정확하게 답하라.',
    '- title: 24자 이내 핵심 제목',
    '- summary: 핵심 답변 2~3문장(최대 220자). 근거 수치/조건이 있으면 포함.',
    '',
    `[사용자 질문] ${query}`,
    '',
    '[최근 대화 맥락]',
    context || '(없음)',
  ].join('\n')
}
