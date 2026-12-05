# 🚀 Vision Engine 시작 가이드 (처음 쓰는 사람용)

## Windows 4.5.120 시작하기

현재 앱 소스는 deginer-test 브랜치에 있습니다. [설치 지원 AI 프롬프트](../AI_SETUP_PROMPT.txt)와 [README](../README.md)를 먼저 읽으세요. 예전 PC에서 만든 바로가기는 다른 PC에서 작동하지 않을 수 있습니다. 새 설치 파일이 생성한 바로가기를 쓰세요.

1. 처음에는 Claude Code 또는 Codex의 공식 로그인을 연결하세요. NVIDIA 키와 Ollama는 선택 사항입니다.
2. 간단한 작업을 구독 없이 처리하려면 로컬 또는 사용이 허용된 NVIDIA 모델을 연결하세요. 간단한 작업에서 구독을 사용하려면 설정에서 직접 선택하세요.
3. 자동 배정한 개발 목표에서 Codex는 계획·검토를, Claude는 구현을 맡습니다. 두 역할의 실행 환경을 확인하고 작업 범위와 시험 계획을 검토하세요.
4. 사무실 상단의 보고서에서 작업 결과와 출시 보좌를 열 수 있습니다. 감독의 검사, 제작 담당자의 승인, 스토어 제출은 별개입니다.

아래는 이전 버전의 설정과 사례입니다. 예전 가격, 모델 이름, 필수 도구, 로그인 안내가 현재 설치 환경과 다를 수 있습니다.

> **Vision Engine이 뭔가요?** — 게임 아이디어 한 줄을 넣으면, AI 에이전트 21명이 픽셀아트 사무실에서 일하는 1인 게임 개발 스튜디오입니다. **기획·제작팀 14명**이 회의해서 게임 기획서(GDD)를 쓰고 서로 검토·채점한 뒤, **개발팀 7명**(Unity 아키텍트·게임플레이 스크립터·멀티플레이·테크니컬 아티스트·에디터 툴·코드 리뷰어·테스트 엔지니어)이 이어받아 실제 개발을 돕습니다. 마지막엔 **유니티 개발 문서 + 밸런스 CSV + 에셋 목록 + C# 스켈레톤 + 플레이 가능한 프로토타입**을 ZIP 하나로 뽑아줍니다.
>
> 기본 실행은 **Claude Code·Codex 공식 CLI의 기존 구독 사용량**을 씁니다. 구독 토큰을 읽거나 API 키로 바꾸지 않습니다. 구독이 없으면 로컬 Ollama + OpenClaw를 선택할 수 있고, 외부 서비스 키는 사용자가 직접 입력해 OpenClaw 보호 저장소에 보관합니다.

---

## 1. 준비물

| 항목 | 필수? | 비고 |
|---|---|---|
| Windows 10/11 PC | ✅ | 런처(.bat)가 Windows 기준. macOS/리눅스는 수동 실행 필요 |
| [Node.js](https://nodejs.org) 20+ | ✅ | 웹앱과 OpenClaw 실행 |
| ChatGPT 계정 | 권장 | 설치본에 포함된 Codex를 공식 ChatGPT 로그인으로 사용 |
| Claude Pro/Max + Claude Code | 선택 | Claude를 총괄·기획·검토에 사용. 없으면 Codex가 읽기 전용으로 대체 |
| [Ollama](https://ollama.com) | 선택 | 구독 대신 쓰는 무료 로컬 AI 모델 (VRAM 8GB 권장) |
| [Git](https://git-scm.com) | ✅ | 저장소 받기 |
| NVIDIA NIM API 키 | 선택 | [build.nvidia.com](https://build.nvidia.com) 무료 발급 — 회의 품질·속도가 크게 좋아짐 |
| Stable Diffusion (Forge) | 선택 | 아트 인턴이 컨셉 아트·사무실 배경을 그림 (GPU 필요) |
| [Tailscale](https://tailscale.com) | 선택 | 폰/노트북에서 접속하고 싶을 때 |
| [Obsidian](https://obsidian.md) | 선택 | 노트 학습 + 산출물 아카이브 + 프로젝트 AI 컨텍스트 체크포인트 |

---

## 2. 설치 (약 15분)

### ① 저장소 받기

```bat
git clone https://github.com/longzzo/visonAIGameDesignCrew.git vision-engine
cd vision-engine
```

### ② Ollama + 로컬 모델

1. [ollama.com](https://ollama.com)에서 설치
2. 모델 받기 (기본 무료 모델):
   ```bat
   ollama pull qwen3.5:4b
   ```
3. (선택) 모델을 D드라이브에 두려면 — 시스템 환경변수 `OLLAMA_MODELS=D:\Ollama\models` 설정 후 Ollama 재시작
4. 에이전트의 시스템 프롬프트와 도구 목록을 수용하도록 Ollama 설정의 **Context length를 32K**로 올립니다. 환경 변수 방식은 사용자 변수 `OLLAMA_CONTEXT_LENGTH=32768`을 설정한 뒤 Ollama를 재시작합니다. 컨텍스트가 4K이면 PM처럼 역할 지시가 긴 에이전트는 답변 전에 차단될 수 있습니다.

### ③ OpenClaw (에이전트 게이트웨이)

```bat
npm install -g openclaw
openclaw onboard
```

- 온보딩 마법사에서 **로컬 모드**를 선택하면 게이트웨이가 Windows 예약작업(`OpenClaw Gateway`, 포트 18789)으로 등록됩니다.
- 마법사가 묻는 모델은 아무거나 골라도 됩니다 — 다음 단계에서 우리 설정으로 덮어씁니다.

### ④ 에이전트 21명 설정 (자동)

```bat
node scripts\setup-openclaw.mjs
```

- 이 저장소의 `config/openclaw.json` 템플릿을 여러분의 `~/.openclaw/openclaw.json`에 적용합니다.
- 이미 등록된 API 키·토큰이 있으면 **그대로 보존**하고, 기존 설정은 자동 백업됩니다.
- 끝나면 게이트웨이 재시작:
  ```bat
  schtasks /End /TN "OpenClaw Gateway" & schtasks /Run /TN "OpenClaw Gateway"
  ```

### ⑤ 웹앱 의존성

```bat
cd webapp
npm install
cd ..
```

### ⑥ 실행!

**`VisionEngine-Start.bat` 더블클릭.** 이게 전부입니다. 런처가 Ollama → 게이트웨이 → 웹앱 → (있으면) Stable Diffusion 순서로 알아서 켜고 브라우저를 엽니다.

- Tailscale이 있으면 자동으로 모든 기기에서 접속 가능한 주소로 뜹니다. 없으면 PC 전용(`127.0.0.1:5199`)으로 뜹니다.
- 창을 열어두면 **워치독**이 30초마다 감시해서 죽은 서비스를 자동으로 되살립니다.
- PC 전용으로만 쓰려면 `VisionEngine-Local.bat`.

---

## 3. 첫 5분 — 이렇게 써보세요

1. 상단에서 **＋** 눌러 새 프로젝트 만들기
2. 입력창에 아이디어 한 줄 — 예: `"달빛 아래에서만 힘이 강해지는 너구리 닌자 로그라이크"`
3. **🎪 풀 기획 회의** 클릭 → **🏢 사무실** 탭으로 가서 구경하세요. 캐릭터들이 일하고, 말풍선으로 실시간 작업이 보이고, QA 디렉터가 부실한 산출물을 반려시키는 것까지 보입니다.
4. 회의가 끝나면:
   - **📄 GDD** — 완성된 기획서 (섹션별 담당자 표시)
   - **🔍 이번 회의 변경 확인** — 뭐가 바뀌었는지 diff, 마음에 안 들면 **⏪ 되돌리기**
   - **📋 보고서함** — 회의록 자동 저장
5. 기획이 어느 정도 차면 **📦 개발 착수 킷** 클릭 → 유니티 문서·밸런스 CSV·에셋 목록·C# 스켈레톤·플레이 가능한 그레이박스가 생성되고 **ZIP으로 다운로드**됩니다.

### 화면 구성

| 탭 | 용도 |
|---|---|
| 🗂️ 오케스트레이션 | 지시 내리기, 회의 진행 상황, 대화 피드, 개발 착수 킷 |
| 💬 에이전트 채팅 | 특정 팀원과 1:1 대화 (결론은 PM 검증 후 GDD 반영 가능) |
| 🏢 사무실 | 픽셀아트 사무실 — 팀원 상태·말풍선·회의실·아트/개발 인턴 책상 |

### 알아두면 좋은 버튼

- **☀️ 오늘의 브리핑** — PM이 현황·오늘 할 일 3가지·리스크를 보고 (매일 아침 한 번)
- **📥 기존 기획 리뷰** (사무실 헤더) — 이미 있는 기획을 팀 전체가 학습하고 보완점·평가를 돌려줌
- **📥 문서 가져오기** — 갖고 있던 기획 문서(.md/.txt)를 팀에게 먹이기
- **🤝 협업 세션** — 팀원 2~4명이 서로 토론해서 결론 도출
- **🖌️ 아트 인턴** (사무실) — 컨셉 아트·사무실 배경 생성 (SD 필요)
- **🧑‍💻 개발 인턴** (사무실) — 기능별 HTML 프로토타입 (🕹️ 플레이어블 토글 = 조작 가능한 그레이박스)
- **📚 지식 학습** (사이드바) — 기획 이론을 가르치면 관련 회의에서 자동 참고

---

## 4. 더 좋게 쓰기 (선택)

### 클라우드 모델 (강력 추천 — 무료)

로컬 8B 모델은 느리고 품질이 낮습니다. [build.nvidia.com](https://build.nvidia.com)에서 무료 키를 발급받아:

1. 사이드바 **🔑** 버튼 → NVIDIA 키 등록
2. 사이드바 **🧠 AI 모델** → `Kimi K2.6`(PM 추천) 또는 `Qwen3 Next 80B`(팀원 추천) 선택
3. "⚙️ 역할별 모델"에서 PM만 강한 모델로 배정하는 것도 가능
4. 클라우드 모델이면 **동시** 값을 4~7로 올려 전원이 진짜 동시에 일하게 하세요

> GitHub Models 무료 티어는 요청당 4,000토큰 제한이라 **사용 불가**합니다 (유료 결제 시에만 가능). NVIDIA가 무료 대안입니다.

### 웹 검색

기본으로 DuckDuckGo 검색이 켜져 있습니다 (키 불필요). 마케팅 담당관은 웹 조사가 기본 업무입니다.

### 아트 인턴 (Stable Diffusion)

사무실 → 아트 인턴 책상 클릭 → 설치 안내를 따라 **SD WebUI Forge** + DreamShaper 8 설치 (무료, RTX 8GB면 충분). 주소가 기본(`127.0.0.1:7860`)과 다르면 환경변수 `VE_SD_URL`로 지정.

### 💻 데스크톱 앱 & 다른 PC에서 쓰기

**Windows 설치형 앱으로 쓰기**: `desktop/dist-installer/VisionEngine-Setup-4.4.1.exe`를 설치하고 바탕화면의 **Vision Engine**을 실행합니다. 별도 로딩 창이 먼저 뜬 뒤 Studio가 열립니다. 웹앱 서버와 Codex CLI는 설치본에 포함돼 있어 Node.js나 저장소 없이도 창이 열립니다. 기본 구독 모드는 OpenClaw/Ollama 없이도 Codex의 ChatGPT 로그인으로 동작합니다.

### Obsidian으로 컨텍스트와 토큰 관리

왼쪽의 **🧠 컨텍스트·지식**을 열면 프로젝트별 공유 기억 예산을 설정할 수 있습니다. 기본 `균형 · 2,400 토큰`은 확정 결정과 관련 Obsidian 노트를 우선 보존하면서 중복 설명을 압축합니다. GDD·결정사항·보고서가 바뀌면 로컬 `context-pack.md`와 볼트의 `VisionEngine/<프로젝트>/AI 컨텍스트.md`가 자동 갱신됩니다. 체크포인트는 탐색·세션 복구용 압축본이며 GDD와 결정사항 원장은 계속 정본으로 유지됩니다.

첫 실행에서는 **🖥️ PC 앱 준비 확인**을 누릅니다.

1. 기존 저장소가 감지되면 프로젝트(`workspace`)를 앱 데이터 폴더로 비파괴 이전합니다. 수동으로 다시 가져올 수도 있으며 기존 파일은 덮어쓰지 않습니다.
2. **구독 AI 사용**을 선택합니다. 이것이 새 기본값입니다.
3. **Claude 구독 로그인**은 공식 `claude auth login --claudeai`, **ChatGPT 구독 로그인**은 공식 `codex login` 창을 엽니다. Claude가 없어도 Codex 로그인만으로 동작합니다.
4. **구독 AI 작업 폴더**에서 Codex가 실제로 수정할 게임/Unity 프로젝트 폴더를 지정합니다.
5. 구독 대신 로컬 AI를 쓰려면 **OpenClaw 사용**으로 전환하고 OpenClaw + Ollama를 준비합니다.
6. 기존 Gateway 토큰이나 GitHub Models·NVIDIA·Brave 키가 평문이라면 **평문 키 자동 보호**를 눌러 OpenClaw 보호 저장소로 이전합니다. 설정·인증 캐시의 기존 평문은 성공 후 정리되고 이벤트 릴레이는 SecretRef를 직접 해석합니다.

준비 화면은 닫은 뒤에도 상단 **⚙️ 시스템**에서 다시 열 수 있습니다. 상태센터는 Claude/Codex 구독 로그인과 OpenClaw·Ollama 상태를 5초마다, 앱 업데이트 다운로드 상태를 1초마다 자동 갱신합니다. 구독 모드는 공식 CLI 프로세스를 로컬에서 실행하고 각 CLI가 보관한 로그인만 사용합니다. 앱은 인증 토큰 원문을 읽거나 저장하지 않으며 API 과금 변수를 구독 프로세스에 전달하지 않습니다. **AI·검색 키 관리**는 GitHub Models·NVIDIA·Brave 같은 선택형 외부 서비스용입니다. 값은 마스킹되고 보호 저장소에 등록된 뒤 화면에서 지워집니다.

**다른 PC에 설치해서 쓰기** (서버는 노트북에 그대로 두고):
1. 서버 PC에서 `VisionEngine-Start.bat` 실행 (Tailscale 주소로 서버가 열립니다 — 창에 주소 표시)
2. 다른 PC에 `desktop/dist-installer/VisionEngine-Setup-4.4.1.exe`를 복사해 설치 (바탕화면 바로가기 생성)
3. 첫 실행 시 서버 주소 입력: `http://100.x.x.x:5199` (서버 PC의 Tailscale 주소) → 🔌 연결 테스트 → 저장
4. 두 PC 모두 [Tailscale](https://tailscale.com)에 같은 계정으로 로그인돼 있어야 합니다

설치본 재생성: `cd desktop && npm run dist` → `desktop/dist-installer/`에 Setup exe가 나옵니다.
연결이 끊기면 앱이 자동으로 서버 설정 화면을 띄워 안내합니다.

### 폰에서 쓰기

PC와 폰에 [Tailscale](https://tailscale.com) 설치 + 같은 계정 로그인 → `VisionEngine-Start.bat` 실행 → 런처가 표시하는 `http://100.x.x.x:5199` 주소를 폰에서 열기. 폰에는 열람·실행만 주고 싶으면 환경변수 `VE_REMOTE_MODE=readonly`.

### 옵시디안 연동

옵시디안에서 볼트를 열어두면 자동 감지됩니다. 노트에 `#ve-학습` 태그를 달면 **📚 지식 학습** 창에 나타나고, GDD·보고서는 볼트의 `VisionEngine/` 폴더에 자동 아카이브됩니다.

---

## 5. 자주 막히는 곳 (FAQ)

**Q. 상단 신호등이 🔴이에요**
게이트웨이가 죽은 것 — 신호등 클릭 → 재시작. 또는 `schtasks /Run /TN "OpenClaw Gateway"`.

**Q. Ollama 모델이 0개래요**
모델이 다른 경로에 설치된 경우입니다. 런처가 자동으로 고치지만, 안 되면 트레이 아이콘에서 Ollama Quit 후 런처 재실행.

**Q. 회의가 너무 느려요**
로컬 모델의 숙명입니다. ① NVIDIA 키 등록(무료)이 최선 ② 교차 검토·QA 게이트를 끄면 호출 수가 1/3로 줄어듭니다 ③ 로컬 모델은 "동시 1"을 유지하세요.

**Q. 에이전트가 이상한 답을 하거나 빈 답을 줘요**
🩺 **에이전트 전원 점검**(사이드바)으로 21명 생존 확인. 특정 모델이 과부하일 수 있으니 다른 모델로 바꿔보세요.

**Q. 회의가 GDD를 망쳤어요**
**🔍 이번 회의 변경 확인** → **⏪ 회의 전으로 되돌리기**. GDD는 저장 때마다 자동 백업되며 📄 GDD 패널의 히스토리에서 언제든 복원 가능합니다.

**Q. API 키는 어디에 저장되나요?**
4.2.5부터 Gateway 토큰과 앱에서 등록하는 GitHub Models·NVIDIA·Brave 키는 OpenClaw의 로컬 쓰기 전용 보호 저장소에 들어가고, 설정에는 SecretRef만 남습니다. 예전 평문 값은 **⚙️ PC 준비 → 평문 키 자동 보호**로 이전할 수 있습니다. 저장소의 `config/openclaw.json`은 키가 없는 플레이스홀더 템플릿입니다.

---

## 6. 폴더 구조 한눈에

```
vision-engine/
├── VisionEngine-Start.bat      ← ★ 실행 (Tailscale 자동, 없으면 PC 모드)
├── VisionEngine-Local.bat      ← PC 전용 실행 (원격 차단)
├── GETTING-STARTED.md          ← 이 문서
├── ROADMAP.md                  ← 버전별 기능 이력 (v0.1 ~ v1.7)
├── config/agents.manifest.json ← 기본 에이전트 21명 단일 정본
├── config/openclaw.json        ← manifest에서 생성되는 OpenClaw 템플릿 (키 없음)
├── scripts/
│   ├── setup-openclaw.mjs      ← 템플릿 → ~/.openclaw 적용 (키 보존)
│   └── start-vision-engine.ps1 ← 런처 본체 (자가치유 + 워치독)
├── agents/<id>/AGENTS.md       ← 각 에이전트의 역할 지침
├── webapp/                     ← React 웹앱 + 로컬 API 서버
└── workspace/projects/<id>/    ← 프로젝트 데이터 (GDD·보고서·아트·킷·결정원장)
```

즐거운 기획 되세요! 🎮
