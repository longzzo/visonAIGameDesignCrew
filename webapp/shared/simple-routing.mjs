const taskKinds = new Set(["summarize", "tag", "format", "extract"]);

export function isSimpleTaskKind(value) {
  return taskKinds.has(value);
}

// 자유 대화 원문의 첫 지시만 검사한다. 후속 본문·시스템 프롬프트에서 작업을 추측하지 않는다.
export function classifySimpleRequest(text, hasImage = false) {
  if (typeof text !== "string") return null;
  const arrowDirection = /^(?:(?:이|첨부한|첨부된)\s*)?(?:(?:이미지|사진|그림)(?:에서|의|에\s*있는)\s*)?화살표(?:의)?\s*(?:끝|방향)?(?:은|는|이|가)?\s*(?:왼쪽\s*(?:또는|과)\s*오른쪽\s*중\s*)?어느\s*쪽(?:을\s*가리키나요|인가요|인지\s*(?:설명해|알려)\s*(?:줘요?|주세요))[.!?？]?$/u;
  if (hasImage && arrowDirection.test(text.trim())) return "summarize";
  if (hasImage && /^(?:(?:이|첨부한|첨부된)\s*)?(?:이미지|사진|그림)(?:에\s*(?:뭐가|무엇이)\s*보(?:여|이나요)|(?:을|를)?\s*(?:간단히\s*)?(?:묘사|설명)해\s*(?:줘요?|주세요))[.!?？]?$/u.test(text.trim())) return "summarize";
  const directive = text.trim().split(/[\n\r:：]/, 1)[0].trim();
  if (!directive || directive.length > 100) return null;
  const koreanDirective = directive
    .replace(/(?:에셋|리소스|시안|이펙트|VFX|3D\s*모델)\s*(?:대장|목록|표)/iu, "목록")
    .replace(/(?:아트|리터치|에셋|이펙트|VFX)\s*(?:수정|변경)\s*(?:이력|내역|기록)/iu, "변경 내역")
    .replace(/\s+좀\s+(?=해)/u, "")
    .replace(/\s*부탁(?:해요?|합니다|드립니다)[.!?？。]?$/u, "")
    .replace(/해\s*(?:줄|주실)\s*수\s*(?:있어(?:요)?|있나요|있을까요)[.!?？。]?$/u, "해줘")
    .replace(/(?:할\s*일|담당자|마감일|결정\s*사항|수정\s*요청|키워드)(?:을|를|만)?\s*(?:뽑아|추려|추출해)\s*(?:줘요?|주세요)[.!?？。]?$/u, "항목 추출");
  // 파일·폴더 정리처럼 실제 편집이 필요한 요청과 구분한다.
  if (/^(?:(?:이번|다음|아래|이|위|첨부한|첨부된)\s*)?(?:회의록|회의\s*내용|메모|검토\s*의견|반려\s*사유|수정\s*요청|(?:밸런스\s*)?변경\s*내역|테스트\s*결과|패치\s*노트)(?:을|를)?\s*(?:(?:핵심만|간단히|짧게|표로|목록으로)\s*)?정리해\s*(?:줘요?|주세요)[.!?？。]?$/u.test(koreanDirective)) return "summarize";
  const formatConversion = /^(?:(?:이|다음|아래|첨부한|첨부된)\s*)?(?:(?:표|목록|자료|텍스트|데이터|밸런스\s*표|(?:CSV|TSV|JSON)(?:\s*파일)?)(?:을|를)?\s*)?(?:CSV|JSON|TSV|마크다운\s*표)(?:\s*형식)?(?:으)?로\s*(?:변환(?:해\s*(?:줘요?|주세요))?|바꿔\s*(?:줘요?|주세요))[.!?？。]?$/iu;
  if (formatConversion.test(koreanDirective)) return "format";
  const proofreading = /^(?:(?:이|다음|아래|첨부한|첨부된)\s*)?(?:(?:문장|문구|공지|패치\s*노트|텍스트|보고서)(?:의|에서)?\s*)?(?:오탈자|오타|맞춤법|띄어쓰기)(?:만|을|를)?\s*(?:고쳐\s*(?:줘요?|주세요)|(?:교정|수정)해\s*(?:줘요?|주세요))[.!?？。]?$/u;
  if (proofreading.test(koreanDirective)) return "format";
  const ko = /^(?:(?:이번|다음|아래|이|위|첨부(?:된|한)?|주어진)\s*(?:의\s*)?)?(?:(?:반려\s*사유|검토\s*의견|수정\s*요청|밸런스\s*변경\s*내역|변경\s*(?:로그|내역|기록)|업데이트\s*(?:기록|내역)|패치\s*노트|테스트\s*결과|회의록|메모|대화|문장|텍스트|문서|파일|보고서|이미지|그림|사진|내용|자료|목록|문단|글|회의\s*내용)(?:에서|으로|을|를|에)?\s*)?(?:(?:간단히|짧게|핵심만|(?:\d+|한|두|세|네|다섯|여섯)\s*(?:줄로|문장으로)|표로|목록으로|키워드만)\s*)?(요약|태깅|태그(?:를)?\s*붙여\s*(?:줘요?|주세요)|태그\s*(?:추출|분류)|분류|서식(?:을)?\s*정리|포맷|키워드(?:를|만)?\s*추출|(?:항목|결정\s*사항|수정\s*요청)(?:을|만)?\s*추출)(?:해\s*(?:줘요?|주세요|줄래요?)|해주세요|하라|하세요|하기|해)?[.!?。]?$/.exec(koreanDirective);
  if (ko) {
    if (ko[1] === "요약") return "summarize";
    if (/^(태|분류)/.test(ko[1])) return "tag";
    if (/추출/.test(ko[1])) return "extract";
    return "format";
  }
  const en = /^(?:please\s+)?(summari[sz]e|tag|categorize|format|extract)(?:\s+(?:the |this |these |following |below |given |a |as |in |from |into |to |and |[0-9]+ |bullet |key |meeting |short |plain )*(?:text|notes|minutes|paragraph|message|labels|list|keywords|points|json|table))?[.!?]?$/i.exec(directive);
  if (!en) return null;
  if (/^summari/i.test(en[1])) return "summarize";
  if (/^(tag|categorize)$/i.test(en[1])) return "tag";
  return en[1].toLowerCase();
}
