# 🎮 Vision Engine

> 게임 팀이 AI와 함께 기획하고, 아트를 수정하고, 테스트 결과와 출시 자료를 검토하는 Windows 제작 도구입니다. 최종 결정은 팀에서 내립니다.

기획서·데이터의 **문서 초대**는 파일 하나를 1시간 공유합니다. 기본은 이 PC에서 열람만 가능하며 편집은 별도 선택합니다. 링크 소지자는 표시 이름을 사용할 수 있습니다. 원격 접속은 인증된 사내 HTTPS 프록시가 Host·Origin을 유지하여 별도의 VE_DOCUMENT_PORT로 전달하고 VE_DOCUMENT_ORIGIN을 HTTPS 출처로 지정한 경우에만 설정하세요. 관리자 앱은 공유하지 마세요. 초대 편집자는 ‘이 탭에서 새로고침 후 초안 복구’를 선택할 수 있습니다. 복구본은 브라우저 탭에 암호화해 보관하고 유효한 편집 초대로 재접속한 뒤에만 자동 복구합니다. 탭을 닫거나 앱을 재시작하면 복구되지 않을 수 있습니다.

에셋 대장의 **PSD 원본 검사**에서 첨부한 8비트 PSD의 레이어를 비교합니다. **내 PC의 PSD 비교**는 파일당 128 MiB까지 로컬에서 검사하고 대장에 저장하지 않습니다. 원본 첨부 한도는 4 MiB입니다. 개별 기록 비교로 편집 가능성이나 AI 사용 여부를 보증하지 않습니다.

**공개 개발판 4.5.149**은 `deginer-test` 브랜치의 앱 소스입니다. 첫 실행의 **키 직접 관리**에서는 등록 여부와 조회 실패를 구분합니다. 상태 미확인이면 다시 확인하세요. Ollama 준비 상태를 볼 수 있으며, 구독만 쓰는 경우 설치를 건너뛸 수 있습니다. 아트 대장의 **다른 PC의 아티스트에게 요청**에서 새 회신 도구와 요청 JSON을 저장합니다. 한 줄에 수정 사항 하나씩 적습니다. 요청을 대조한 새 버전은 검토자가 각 줄을 확인한 뒤 채택합니다. 보낸 JSON은 그대로 보관하세요. 회신을 연 뒤 보낸 파일까지 선택하면 수정본에 요청문과 파일 해시가 함께 남습니다. 예전 회신에는 요청 해시가 없어 원문 대조를 건너뜁니다. 파일 일치는 저자나 사용권을 보증하지 않습니다.

[설치 AI에게 전달할 안내](AI_SETUP_PROMPT.txt)에 구독만으로 시작하는 방법과 선택형 로컬·API 설정, 빌드 검증 절차가 있습니다. 사내 게임과 미리보기 키트, 별도 기념비 모델, 팀의 검증 자료는 포함하지 않습니다. Releases의 설치 파일은 버전과 출처를 별도로 확인하세요.

기획팀이 회의해서 세계관·게임플레이·시스템·밸런스·UI·수익모델·아트를 설계하고, 팀장이 취합해 대표에게 올리면, 개발팀이 이어받아 **유니티 개발 문서 + 밸런스 CSV + 에셋 목록 + C# 스켈레톤 + 플레이 가능한 프로토타입**을 ZIP 하나로 만들어 냅니다. 기본값은 **Claude Code·Codex 공식 CLI의 기존 구독 사용량**이며, 로컬 Ollama/OpenClaw와 사용자가 직접 등록한 API 제공자는 선택형 고급 경로로 유지됩니다.

> **처음이라면 → [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)** 에 15분 설치 walkthrough가 있습니다. 아래는 기능 요약과 빠른 설치입니다.

> **AI에게 설치를 맡기려면 → [AI_SETUP_PROMPT.txt](AI_SETUP_PROMPT.txt)** 를 첨부하고 “이 파일을 따라 내 PC에 설치·설정해 줘”라고 요청하세요. 구독 단독 사용, 역할별 로컬·NVIDIA 배정, 데이터 보존, 실행 검증 절차가 들어 있습니다. 키나 비밀번호는 파일에 적지 마세요.

---

## 📁 폴더 안내 — 무엇이 앱이고 무엇이 문서인가

| 위치 | 내용 |
|---|---|
| **🚀·🖥️·🔒·🎨 바로가기(.lnk) / VisionEngine-*.bat** | **실행은 여기** — 더블클릭으로 시작 |
| `webapp/` `desktop/` `scripts/` `bin/` `agents/` `templates/` | 앱 코드·실행 파일 (건드리지 않아도 됨) |
| `config/` `workspace/` | 내 데이터 — 설정(노션 토큰 등)과 프로젝트 산출물 |
| `docs/` | 개발·설계 문서(ROADMAP, HANDOFF, 아키텍처, 참고자료, 기획 사진) — 앱 실행과 무관 |
| `CLAUDE.md`, `.claude/` | Claude Code(개발 세션) 규약 파일 — 규약상 루트에 있어야 함 |

---

## ✨ 주요 기능

### 🏢 3D 디지털 사무실 (메인 화면)
- 부서별 존(기획·개발·사업·아트·품질·회의실·**휴게실**)으로 나뉜 아이소메트릭 오피스
- 에이전트가 실제로 걸어다니며 **회의실에 모이고, 대표실에 보고하고, 휴게실에서 잡담**합니다 (연출은 LLM 호출 0 = 무료)
- 직원 클릭 → 정보 팝업 → 1:1 채팅, 낮/밤 테마, 카메라 팬·회전·존 포커스

### 🧑‍💼 직급 조직 & 계층 오케스트레이션
- **5직급**: 👑 대표 · 🎖️ 팀장 · 시니어 · 🌱 주니어 · 🐣 인턴
- 업무가 **직급에 따라 흐릅니다**: 대표(PM)가 본부에 하달 → 팀장이 팀원에게 배분 → 주니어·인턴이 기여 → 시니어가 완성 → **팀장이 취합·검수** → 대표가 **마지막에** 통합·결재
- **직원 채용/퇴사**: 팀장·시니어·주니어·인턴을 골라 뽑으면 페르소나(AGENTS.md)가 생성되고 즉시 조직에 합류 (입사 축하 폭죽 연출)
- **소통 범위** 설정(전체/부서 내/커스텀/피드 위탁), **인력 배치**(회의 투입 선택)

### 🌱 자가 성장
- 작업(산출물·검토·협업·보고서)으로 **경험치·레벨**을 쌓고, QA 반려를 **교훈**으로 적립
- 레벨업 순간 스스로 **회고해 "작업 요령(스킬)"을 증류** → 이후 모든 작업에 자동 적용 (성장의 LLM 비용은 레벨업 1회뿐)

### 📝 마스터 GDD & 산출물
- 모든 에이전트가 공유하는 단일 진실의 GDD, 버전 히스토리·되돌리기
- **정식 보고서·회의록·협업 결론** 자동 저장, **결정사항 원장**(조직의 기억)
- **개발 착수 킷**: 유니티 문서 + 밸런스 CSV + 에셋 매니페스트 + C# 스켈레톤 + 그레이박스 프로토타입 → ZIP
- **전체 프로젝트 백업·복원**: `.vebackup` 한 파일로 보관하며, 기존 프로젝트는 덮어쓰지 않고 복원본으로 가져오기
- **업데이트 전 자동 보호 백업**: 새 버전을 내려받아도 프로젝트 백업이 검증되기 전에는 설치하지 않으며, 실패하면 업데이트를 보류하고 다시 시도
- **AI 모델 안전 이전**: 제공 종료 모델을 자동 차단하고 로컬 Qwen으로 이전하며, 실측 통과한 선택형 클라우드 모델만 표시

### 🎨 아트·개발 인턴
- **아트 인턴**: 로컬 Stable Diffusion / NVIDIA로 컨셉 아트·사무실 배경 생성 (규제 소지 콘텐츠는 로컬 자동 라우팅)
- **개발 인턴(시뮬레이터)**: 기능별로 **플레이 가능한 HTML 프로토타입** 생성

### 📚 노션 연동 & 기존 기획 가져오기
- GDD·보고서를 **노션에 자동 발행**(허브 페이지 + 개요 표 + 섹션별 자식 페이지), 전담 **노션 아키비스트**
- 기존 기획 **PDF 가져오기**(스캔 PDF는 로컬 OCR), 옵시디안 볼트 연동·지식 학습

### 💰 비용·보안 가드
- **구독 AI 기본 실행**: 자동 배정한 개발 목표에서는 Codex가 기획·총괄·최종 검토를 맡고 Claude Code가 주로 구현합니다. 각 공식 CLI의 저장된 로그인을 그대로 사용하며 OAuth 토큰을 읽거나 구독을 API 키로 변환하지 않음
- **API 과금 차단**: 구독 모드에서는 OpenAI·Anthropic API 키, 커스텀 엔드포인트, Bedrock/Vertex/Foundry 변수를 하위 프로세스에 전달하지 않는 fail-closed 정책
- **비용 폭탄 방지**: 10분당 LLM 호출 상한(클라이언트+서버 이중), 무한 반복 시 자동 차단·중단
- **사용량·크레딧 창**: 호출 수·토큰·추정 비용(모델별 단가)
- **보안**: DNS 리바인딩/CSRF 차단, 개발 작업 PC 전용, 에이전트 산출 HTML 격리(CSP)
- **비밀값 자동 보호**: Gateway 토큰과 GitHub Models·NVIDIA·Brave 키를 평문 설정 대신 OpenClaw 보호 저장소에 등록하고, 기존 값은 **⚙️ PC 준비 → 평문 키 보호**로 명시적으로 이전. 상태센터는 설정을 바꾸지 않는 읽기 전용 감사를 먼저 실행하며 비밀 원문·경로를 UI에 노출하지 않음
- **실시간 시스템 상태센터**: OpenClaw·Ollama·권장 모델·비밀정보 감사·백업·업데이트 다운로드 상태를 한 화면에서 자동 갱신
- **상용 릴리스 증거**: `npm run release:evidence --prefix desktop` 한 번으로 CycloneDX SBOM·8개 자산 SHA-256·E2E·서명·제품 메타데이터 게이트를 `dist-installer`에 생성
- **공개 게시 검증**: 태그 릴리스 뒤 고객용 약관·개인정보·환불·지원 페이지와 `latest.yml`·설치 EXE·blockmap이 로그인 없이 열리는지 CI에서 재검사

### 🖥 어디서나
- **원클릭 데스크톱 앱**(설치 시 바탕화면 바로가기 자동 생성)
- **독립 로딩 창 + 빠른 본체 실행**: OpenClaw가 마이그레이션 중이어도 Studio를 먼저 열고, AI는 백그라운드에서 자동 복구
- LAN / Tailscale로 **폰·노트북에서 접속**, 사무실 관리인이 대화가 길어지면 자동 compact

---

## 🚀 설치

### 방법 A — 데스크톱 설치본 (가장 쉬움)
[**Releases**](https://github.com/longzzo/visonAIGameDesignCrew/releases)에서 최신 `VisionEngine-Setup-x.y.z.exe`를 받아 실행하면 설치 + **바탕화면 바로가기**가 생깁니다.
> 설치 후 바탕화면의 **Vision Engine**을 엽니다. 밸런스 편집·에셋 대장·보고서에는 AI 로그인이 필요 없습니다. 구독 AI를 사용할 때 **구독으로 시작**에서 사용하는 Codex 또는 Claude 계정으로 로그인하세요. 설치본에는 Studio 실행 환경과 Codex가 포함됩니다.

간단한 작업을 로컬 또는 NVIDIA 평가 모델로 처리하려면 **모델 자동 배치 · 실제 실행**에서 해당 역할의 단순 작업 경로를 선택하세요. 이 경로는 사용 가능한 모델이 없으면 요청을 중단합니다.

### 방법 B — 소스에서 실행 (개발자용)

**준비물**

| 항목 | 필수 | 비고 |
|---|:---:|---|
| Windows 10/11, [Node.js](https://nodejs.org) | ✅ | lockfile 의존성의 engines 확인. 현재 Vite: `^20.19.0 또는 >=22.12.0` |
| [Ollama](https://ollama.com) + 로컬 모델 | 선택 | 로컬 실행·대체를 원할 때만 설치. 구독 사용에는 불필요 |
| [Git](https://git-scm.com) | ✅ | |
| ChatGPT 계정 + Codex CLI | 권장 | 설치본에 Codex 포함. 시스템 상태센터에서 ChatGPT 로그인 |
| Claude Pro/Max + Claude Code | 선택 | 자동 배정한 개발 목표의 주 구현 담당 |
| NVIDIA NIM 키 ([build.nvidia.com](https://build.nvidia.com)) | 선택 | 사용자가 허용한 공개·비기밀 평가 자료에 사용. 계정별 이용 조건 확인 |
| Stable Diffusion (Forge), Tailscale, Obsidian | 선택 | 아트 생성 / 원격 접속 / 노트 학습 |

**실행**

```bat
git clone --branch deginer-test --single-branch https://github.com/longzzo/visonAIGameDesignCrew.git vision-engine
cd vision-engine
npm ci --prefix webapp
npm run dev --prefix webapp
```

`http://127.0.0.1:5199`를 열고 **구독으로 시작**을 선택합니다. OpenClaw·로컬 실행을 선택한 경우에는 별도 준비 후 기존 런처를 사용할 수 있습니다:
- `VisionEngine-Local.bat` — 이 PC 전용(가장 안전)
- `VisionEngine-Mobile.bat` — Tailscale로 폰·노트북에서 접속
- `VisionEngine-Desktop.bat` — Electron 데스크톱 셸

**직접 실행**(런처 없이):
```bat
cd webapp
npm install
npm run dev        # http://127.0.0.1:5199
```

> 자세한 단계별 안내(모델 키 등록, SD 연결, 원격 접속, 문제 해결)는 **[docs/GETTING-STARTED.md](docs/GETTING-STARTED.md)** 를 참고하세요.

---

## 🧱 기술 스택 & 구조

- **웹앱**: React 18 + Zustand + Vite (서버 로직은 `webapp/vite.config.ts`의 미들웨어 플러그인), 3D는 react-three-fiber + drei
- **AI 실행 계층**: 기본은 Claude Code·Codex 공식 CLI 구독 실행, 선택형 [OpenClaw](docs/README.openclaw.md)는 Ollama(로컬) / NVIDIA NIM / GitHub Models 전환
- **데스크톱**: Electron + NSIS 설치본 (`desktop/`)
- **에이전트 페르소나**: `agents/<id>/AGENTS.md` (직급·역할·산출물 형식·규칙)

```
vision-engine/
├── webapp/            ← 메인 웹앱 (React + Vite, 서버 미들웨어 포함)
│   ├── src/           ← 컴포넌트·스토어(store.ts)·lib(agents/zones/growth/…)
│   └── server/        ← 이미지·노션·MCP·개발작업 서버 모듈
├── desktop/           ← Electron 데스크톱 셸 + 설치본 빌드
├── agents/*/AGENTS.md ← 에이전트 페르소나(인격)
├── docs/              ← ARCHITECTURE·WORKFLOW·HANDOFF(개발 인수인계)·SETUP
├── config/            ← 로컬 설정(커밋 제외: 토큰·성장·채용 데이터)
└── VisionEngine-*.bat ← 원클릭 런처
```

- 개발자용 상세 지도(기능 맵·함정·로드맵): **[docs/HANDOFF.md](docs/HANDOFF.md)**
- 최초 설계(Claude Code 서브에이전트 경로) 기록: **[docs/README.openclaw.md](docs/README.openclaw.md)**

---

## 📄 참고

개인 프로젝트입니다. API 키·토큰은 저장소에 포함되지 않으며 각자의 PC에만 저장됩니다. 로드맵은 [docs/ROADMAP.md](docs/ROADMAP.md), 개발 인수인계 문서는 [docs/HANDOFF.md](docs/HANDOFF.md)를 참고하세요.
