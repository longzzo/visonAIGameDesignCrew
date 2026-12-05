import extensionCatalog from "../../extensions/catalog.json" with { type: "json" };
import type { GameSkill } from "../shared/game-skills.ts";

const version = "2026.12.04.1";
const authoring = {
  "aseprite-export": {
    name: "스프라이트 시트·아틀라스 검토", owner: "2D 아티스트", inputs: ["편집 원본·레이어·승인된 애니메이션 태그", "피벗과 재생 시간 표"],
    deliverables: ["투명 PNG 시트와 프레임 메타데이터", "원래 피벗·재생 시간 대조표"],
    checks: ["알파 가장자리와 1배·2배 화면을 확인한다.", "Unity에서 시트와 피벗을 가져와 같은 프레임이 재생되는지 시험한다."],
  },
  "blender-export": {
    name: "Blender 모델링·소켓·LOD 납품", owner: "3D 아티스트·기술아트", inputs: ["승인 도면과 .blend 복제본", "단위·폴리곤·텍스처 예산과 보호할 장착 소켓"],
    deliverables: ["편집 .blend 원본, GLB 또는 FBX, 세 방향 렌더", "UV·재질·소켓·LOD 목록"],
    checks: ["1m 기준, 축과 원점, 법선·UV·장착 소켓을 대조한다.", "Unity 임포트 후 아이들·이동·공격에서 손이나 장비가 관통하는지 보고 승인한다."],
  },
  "local-image-to-3d": {
    name: "TripoSR 소품 3D 복원 초안", owner: "모델러·권리 검토", inputs: ["제작과 사용 권리가 확인된 소품 이미지", "정확한 모델 가중치와 코드 지문"],
    deliverables: ["편집할 메시와 검토용 렌더", "면 수·누락 영역·재작업 소요시간과 출처"],
    checks: ["뒷면·노멀·구멍·겹침을 검토한다.", "수동 리터치와 권리 검토 뒤 확정할 메시만 Unity에서 비교한다."],
  },
  "unity-cli": {
    name: "Unity 공식 CLI·Pipeline 비교", owner: "Unity 개발·QA", inputs: ["새 Unity 샌드박스와 고정 장면", "Editor·CLI·Pipeline 정확 버전 및 동일 파일 해시"],
    deliverables: ["실제 Edit/Play 시험 결과·캡처·빌드 지문", "Coplay와 같은 조건에서 나온 결과 비교"],
    checks: ["명령이 보고하는 인스턴스와 프로젝트를 먼저 확인한다.", "동일 범위에서 테스트 실패와 정상 빌드를 재현한다."],
  },
} satisfies Record<string, Pick<GameSkill, "name" | "owner" | "inputs" | "deliverables" | "checks">>;

export const GAME_SKILLS: GameSkill[] = [
  { id: "vfx-frame-review", group: "제작", name: "전투 VFX A/B 프레임 검토", version, baseline: "Vision Engine 에셋 대장과 Unity Windows 캡처",
    mode: "integrated", availability: "기존 Windows A/B 비교에서 기준본과 리터치본의 실제 프레임을 연결합니다.",
    license: "제작 방식, 원본 사용권, 승인 받은 리터치 범위를 에셋 대장에서 확인합니다.",
    sources: [], owner: "VFX 아티스트·게임플레이 QA", evidenceKind: "frames",
    inputs: ["공격 예고의 승인 이미지·리터치 버전", "같은 카메라·해상도의 Windows A/B와 A 재실행 캡처"],
    deliverables: ["원본과 리터치 캡처, 비교 파일 지문과 팀 검토 메모", "예고·발동·잔향 타임라인과 동일 장면의 성능 측정"],
    checks: ["위험 범위의 형태, HUD 가림과 저자극 화면을 검토한다.", "예고 시작과 피해 틱을 대조한다. A/B 정지 화면만으로 타이밍이나 GPU 비용을 통과 처리하지 않는다."] },
  { id: "windows-worker-build", group: "검증", name: "작업 PC Unity Windows 빌드 확인", version, baseline: "Vision Engine 등록 Windows 작업 PC",
    mode: "integrated", availability: "전송 완료된 ZIP을 서버가 다시 읽고 빌드 영수증의 SHA-256과 대조합니다.",
    license: "Unity 사용 자격, 수록 파일과 외부 번들의 권리를 출시 후보에서 각각 확인합니다.",
    sources: [], owner: "빌드 담당·QA", evidenceKind: "windows",
    inputs: ["등록한 워커, 새 샌드박스, 승인된 소스 지문", "Unity 버전과 완료된 Windows 전송 영수증"],
    deliverables: ["Windows ZIP과 실행 빌드 GUID", "직접 플레이 보고서 또는 자동 회귀 결과"],
    checks: ["ZIP과 작업 영수증의 SHA-256을 다시 대조한다.", "압축을 푼 Player를 실행하고 조작·저장·종료를 확인한다. ZIP 확인만으로 직접 플레이를 인정하지 않는다."] },
  ...extensionCatalog.adapters.map(entry => {
    const details = authoring[entry.id as keyof typeof authoring];
    return { ...details, id: entry.id, group: entry.id === "unity-cli" ? "연결" as const : "제작" as const, version, mode: "planned" as const,
      baseline: entry.proposedBaseline, availability: entry.installation, license: entry.licenseReview, sources: entry.sources };
  }),
  { id: "unity-coplay-review", group: "연결", name: "Coplay MCP 샌드박스 검증", version, baseline: "Coplay MCP 10.3.0 릴리스",
    mode: "planned", adapterCode: "unity-coplay", requiredTools: ["refresh_unity", "run_tests", "get_test_job", "manage_camera"],
    availability: "기존 MCP 목록의 연결 상태를 표시합니다. 이번 프로젝트의 Editor 검증은 별도입니다.",
    license: "Coplay 배포 조건과 탑재된 Editor 패키지 버전을 설치할 때 확인합니다.", sources: ["https://github.com/CoplayDev/unity-mcp/releases/tag/v10.3.0"],
    owner: "Unity 개발·QA", inputs: ["등록된 새 샌드박스와 고정한 Editor 인스턴스", "같은 테스트 필터와 장면 지문"],
    deliverables: ["실제로 실행한 Edit/PlayMode 결과와 캡처", "다른 커넥터와 비교 가능한 빌드 결과"],
    checks: ["MCP 도구 목록을 읽은 뒤 테스트 대상과 권한을 확인한다.", "도구가 연결된 상태와 프로젝트 쓰기·테스트가 검증된 상태를 구분한다."] },
  { id: "octopus-review", group: "협업", name: "Claude Octopus 역할·교차 리뷰", version, baseline: "Claude Octopus 공개 설계",
    mode: "planned", availability: "역할·이견 합의·작업 증거 계약을 설계에 반영합니다.",
    license: "채택 전에 선택한 릴리스 조건과 각 공급자 인증·계정 사용 조건을 확인합니다.", sources: ["https://github.com/nyldn/claude-octopus"],
    owner: "Codex 총괄·Claude 구현·사람 검토", inputs: ["사용자 승인 범위, 공통 평가 과제와 기존 결과", "보낼 문서·파일·허용 계정 목록"],
    deliverables: ["독립 리뷰의 차이와 재검증 항목", "모델 역할·근거 위치·미측정 사용량 표"],
    checks: ["같은 공급자를 독립 검토 둘로 세지 않는다.", "간단한 작업의 구독 0회 여부를 기존 호스트 호출 기록에서 확인한다."] },
];
