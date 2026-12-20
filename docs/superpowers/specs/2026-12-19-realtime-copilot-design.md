# MinuteFlow 실시간 AI 코파일럿 설계 (Pre-Polar 베타)

**작성일**: 2026-12-19  
**상태**: 구현 진행 (결제 연동 제외 · 베타 권한으로 전체 테스트)

## 1. 개요 및 목표

기존 MinuteFlow의 순차적 흐름(녹음 → STT → 요약)과 **무료·서버리스 로컬 코어**를 100% 보존하면서, 녹음 도중 실시간 STT(한/영 코드스위칭 + 실시간 화자 구분), 실시간 팩트체크(Google Search Grounding), 대화 도움 정보(용어·배경·추천 질문·리스크), 수동 질문을 제공하는 **실시간 AI 코파일럿 레이어**를 추가한다.

### 원칙
- **무료 코어 무손실**: 비로그인 사용자도 기존 로컬 녹음(`ChunkedRecorder`), 브라우저 Whisper 재전사, 로컬 화자 구분, BYOK Gemini 요약, MD/TXT 내보내기, Web Speech 실시간 자막을 그대로 사용한다.
- **데이터 보관 최소화(Zero Data Retention)**: 실시간 오디오/전사는 서버에서 즉시 처리 후 폐기하며, 확정 자막·인사이트 카드는 브라우저 IndexedDB(`Dexie v2`)에 저장한다. 서버 D1에는 계정, 권한(`entitlements`), 사용량 원장(`usage_ledger`), 세션 메타(`live_sessions`)만 저장한다.
- **안전망**: 실시간 AI 모드에서도 `ChunkedRecorder`가 로컬 원본 오디오를 항상 병행 저장한다. 네트워크 장애나 크레딧 소진 시에도 녹음은 절대 중단되지 않는다(`liveStatus = 'fallback'`).
- **Polar-ready 결제 심**: 이번 단계는 `BILLING_ENABLED=false`로 신규 로그인 계정에 `beta_pro`(월 600분)를 부여하되, D1 `entitlements` + `usage_ledger`의 실제 초 단위 차감 및 한도 검증을 모두 동작시켜 이후 Polar 웹훅/체크아웃만 연결하면 즉시 유료 전환할 수 있게 한다.

## 2. 하이브리드 아키텍처

```text
[브라우저 PWA (Cloudflare Pages)]
  ├─ 무료 코어: IndexedDB + ChunkedRecorder + Whisper/Diarize Worker + BYOK Gemini
  └─ 실시간 코파일럿 레이어:
       ├─ AudioWorklet 16kHz Int16 PCM 캡처 (+ 선택적 PC 탭 오디오 믹싱)
       ├─ LiveCopilotClient (WebSocket)
       └─ Dexie v2 (liveInsights) + 2컬럼 Record UI + Meeting 타임라인 통합
              │
              │ HTTPS (Auth/Ticket/Summarize) + WSS (/v1/live/session?ticket=...)
              ▼
[얇은 백엔드 worker/ (Cloudflare Workers + Durable Objects + D1)]
  ├─ Auth: Google OAuth + Email 6자리 OTP (WebCrypto HMAC-SHA256 JWT)
  ├─ Entitlements & Usage Ledger (D1) — 추후 Polar BillingAdapter 연결
  └─ CopilotSessionDO (Durable Object, 세션당 1개, 표준 server.accept() 소켓)
       ├─ Deepgram Nova-3 Streaming WebSocket 프록시 (ko/en multi + diarize)
       ├─ Stage 1: Gatekeeper LLM (gemini-2.5-flash-lite → gemini-2.5-flash)
       ├─ Stage 2A: 팩트체크 워커 (gemini-2.5-flash + google_search grounding)
       └─ Stage 2B: 대화 도움 워커 (용어/배경/질문/리스크)
```

> **주의**: Durable Object는 Deepgram 아웃바운드 WebSocket을 유지해야 하므로 WebSocket Hibernation API(`ctx.acceptWebSocket`) 대신 표준 `server.accept()` + `addEventListener`를 사용한다.

## 3. WebSocket 프로토콜 (`/v1/live/session?ticket=<JWT>`)

### 클라이언트 → 서버
- **Binary Frame**: 16kHz mono linear16 PCM 오디오 프레임
- **JSON Control**:
  - `{ type: 'config', mode, intensity, language, keyterms? }`
  - `{ type: 'ask', query }` (Stage 1을 건너뛰고 즉시 검색 기반 답변)
  - `{ type: 'mock_utterance', text, speaker? }` (`DEV_MOCK_PROVIDERS=true` 또는 키 미설정 시 테스트용)
  - `{ type: 'stop' }` (스트림 정상 종료 및 사용량 flush)

### 서버 → 클라이언트
- `{ type: 'ready', sessionId, mode, intensity, providerMode: 'live' | 'mock', remainingSec }`
- `{ type: 'transcript', text, isFinal, speechFinal, startSec, endSec, speaker? }`
- `{ type: 'insight_pending', pendingId, kind, label, timestampSec }`
- `{ type: 'insight', insight: InsightPayload }`
- `{ type: 'usage', billedSec, remainingSec }`
- `{ type: 'warning', code, message }` (예: `quota_exceeded`, `stt_error`, `stt_reconnecting`)
- `{ type: 'error', message }`

## 4. 2단계 실시간 코파일럿 파이프라인

1. **슬라이딩 윈도우 버퍼 (`ConversationWindowBuffer`)**
   - 최근 45초 또는 최대 1,500자 유지, 10분 중복 클레임/용어 지문 Set 관리.
   - 개입 강도별 쿨다운: `quiet`(25초) / `balanced`(12초) / `active`(6초).
2. **Stage 1: Gatekeeper (경량 LLM)**
   - 잡담·단순 의견·감정은 `action: 'skip'`으로 즉시 차단.
   - 검증 가능한 사실 주장(`claims`, 최대 2건)과 대화 도움 항목(`assists`, 최대 2건)만 추출.
3. **Stage 2A: 팩트체크 (Google Search Grounding)**
   - `tools: [{ google_search: {} }]` + `responseMimeType: 'application/json'`.
   - `groundingMetadata.groundingChunks[].web`에서 출처 URL 최대 3개 추출.
   - **환각 방지 가드**: `confidence === 'low'`이면 폐기, `verdict === 'false'`인데 출처가 없으면 `'unverified'`로 강등.
4. **Stage 2B: 대화 도움 (`term` / `info` / `question` / `risk`)**
   - 대화 중 2초 안에 스캔 가능한 제목 + 1~2줄 요약. `needsSearch: true`일 때만 Google Search 호출.

## 5. D1 스키마 및 Polar 연동 지점

테이블: `users`, `auth_sessions`, `email_otps`, `entitlements`, `usage_ledger`, `live_sessions` (`worker/migrations/0001_init.sql`).

추후 Polar 연동 시 교체 지점(`worker/src/billing/types.ts`):
- `POST /v1/billing/checkout`: Polar Checkout Session 생성
- `POST /v1/billing/portal`: Polar Customer Portal URL 발급
- `POST /v1/billing/webhook`: Polar 서명 검증 후 `entitlements` 갱신 및 충전(`topup_seconds_balance`) 원장 기록
- `BILLING_ENABLED="true"`로 전환 시 신규 가입 계정은 `free`(체험 크레딧만) 상태로 시작하고, 구독/충전 결제 완료 시 `pro` 활성화.

## 6. 로컬 개발 & 테스트 가이드

### Mock 모드 (API 키 없이 전체 UX 테스트)
```bash
# 1) 백엔드 의존성 & D1 로컬 마이그레이션
cd worker
npm install
npm run db:migrate:local
cp .dev.vars.example .dev.vars
# .dev.vars 에서 DEV_MOCK_PROVIDERS=true, DEV_AUTH_ECHO=true 확인

# 2) 백엔드 실행 (http://127.0.0.1:8787)
npm run dev

# 3) 별도 터미널에서 프론트엔드 실행
cd ..
# .env.local 에 VITE_API_BASE_URL=http://127.0.0.1:8787 추가
npm run dev
```

### 실 Deepgram / Gemini 키 테스트
`worker/.dev.vars`에 `DEEPGRAM_API_KEY`, `GEMINI_API_KEY`를 설정하고 `DEV_MOCK_PROVIDERS=false`로 변경하면 실제 Deepgram Nova-3 + Gemini 2단계 파이프라인으로 동작한다.

### 리플레이 평가 (Phase 0)
```bash
cd worker
npm run eval -- --mock
# 실 Gemini 키 평가:
GEMINI_API_KEY=... npm run eval
```

## 7. Polar 결제 연동 및 샌드박스 테스트 절차

### 구현된 엔드포인트 (`worker/src/billing/`)
- `GET /v1/billing/plans` — 요금제 카탈로그 및 Polar 설정 상태 조회 (공개)
- `POST /v1/billing/checkout` — Polar 체크아웃 세션 생성 (`POST /v1/checkouts/`, 인증 필요)
- `POST /v1/billing/portal` — Polar 고객 포털 세션 생성 (`POST /v1/customer-sessions/`, 인증 필요)
- `POST /v1/billing/webhook` (별칭 `/v1/webhooks/polar`) — Standard Webhooks(`whsec_`/`polar_whs_`) + 레거시 Polar 이중 키 HMAC-SHA256 서명 검증 및 이중 멱등성(`billing_webhook_events` + `usage_ledger`)

### D1 마이그레이션
```bash
cd worker
npm run db:migrate:local
# 프로덕션 배포 시:
npx wrangler d1 migrations apply minuteflow-db --remote
```

### Polar Sandbox 설정 체크리스트
1. [sandbox.polar.sh](https://sandbox.polar.sh)에서 상품 3개 생성:
   - `Pro 월 구독` (Recurring Monthly, $12 / 월 12시간)
   - `+5시간 충전 팩` (One-time, $6)
   - `+20시간 충전 팩` (One-time, $19)
2. Organization Access Token 발급 후 `worker/.dev.vars` (또는 `wrangler secret put`)에 등록:
   - `BILLING_ENABLED=true`
   - `POLAR_ENV=sandbox` (실결제 전환 시 `production`)
   - `POLAR_ACCESS_TOKEN=polar_oat_...`
   - `POLAR_WEBHOOK_SECRET=whsec_...`
   - `POLAR_PRODUCT_PRO_ID=...`
   - `POLAR_PRODUCT_TOPUP_5H_ID=...`
   - `POLAR_PRODUCT_TOPUP_20H_ID=...`
3. Polar 대시보드 → Webhooks 등록:
   - Endpoint URL: `https://<worker-domain>/v1/billing/webhook` (로컬은 Cloudflare Tunnel/ngrok URL)
   - 구독 이벤트: `subscription.created`, `subscription.active`, `subscription.updated`, `subscription.canceled`, `subscription.revoked`, `order.paid`
4. 전환 정책:
   - `BILLING_ENABLED=false` (베타): 신규 가입 시 `beta_pro`(월 10시간) 자동 부여.
   - `BILLING_ENABLED=true` (유료): 신규 가입 시 `free_trial`(30분) 1회 부여, 소진 시 체크아웃/충전 모달 유도.
   - 구독 해지(`subscription.canceled`) 시 기간 만료 전까지 이용 유지, 만료(`subscription.revoked`) 시 월 한도만 해제하고 충전 크레딧(`topup_seconds_balance`)은 보존.
