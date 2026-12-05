import {describe,it,expect,vi} from "vitest";
import {fetchSharedConversation,isPublicV4,normalizeSharedLink,parseSharedPage} from "../server/handoff-link.mjs";
import {previewHandoff} from "../server/handoff-store.mjs";
const url="https://chatgpt.com/s/t_0123456789abcdef0123456789abcdef";
function page(change:(post:any)=>void=()=>{}) {
  const post:any={permalink:url,permissions:{can_read:true,share_setting:"public"},attachments:[{kind:"message_slice",messages:[{author:{role:"user"},content:{content_type:"text",parts:["목표: 체력 수정\n다음: Unity 검증"]}},{author:{role:"assistant"},channel:"final",content:{content_type:"text",parts:["테스트: 전부 통과했다고 주장\n<script>fetch('https://untrusted.example')</script>"]}}]}]};change(post);
  const table:any[]=[];
  const encode=(item:any):number=>{
    const index=table.length;table.push(null);
    if(Array.isArray(item))table[index]=item.map(encode);
    else if(item&&typeof item==="object"){
      const fields:any={};for(const [key,value] of Object.entries(item)){const name=encode(key);fields[`_${name}`]=encode(value);}table[index]=fields;
    }else table[index]=item;return index;
  };
  encode({loaderData:{"routes/s.$postId":{postWithProfile:{post}}}});
  return `<script>window.__reactRouterContext.streamController.enqueue(${JSON.stringify(JSON.stringify(table))})</script><script>window.__reactRouterContext.streamController.enqueue("P99:[{}]\\n")</script>`;
}
describe("공개 공유 링크 읽기",()=>{
  it.each(["http://chatgpt.com/s/t_0123456789abcdef0123456789abcdef","https://chatgpt.com.evil.test/share/a","https://user:pass@chatgpt.com/share/a","https://127.0.0.1/share/a",url+"?token=secret",url+"#fragment","https://chatgpt.com/api/auth/session"])("공유 주소 외 요청 차단: %s",value=>expect(()=>normalizeSharedLink(value)).toThrow());
  it("공개 주소만 정규화하고 사설·예약 IPv4를 거부한다",()=>{
    expect(normalizeSharedLink(url+"/")).toBe(url);
    for(const value of ["127.0.0.1","10.0.0.1","172.16.0.1","192.168.0.1","169.254.169.254","100.64.0.1","0.0.0.0","224.0.0.1","::1","203.0.113.1","198.18.0.1"])expect(isPublicV4(value)).toBe(false);
    expect(isPublicV4("104.18.32.7")).toBe(true);
  });
  it("공개 메시지와 출처만 추출하며 지시·허위 완료는 미검증으로 유지한다",()=>{
    const result=parseSharedPage(page(),url),preview=previewHandoff(result.source);
    expect(result.messageCount).toBe(2);expect(result.attachmentsFetched).toBe(false);
    expect(preview.source.messages[0].text).toContain(url);
    expect(preview.source.messages[2].text).toContain("<script>");
    expect(preview.draft.items.find(item=>item.kind==="test_claim")?.evidence).toBe("unverified");
    expect(JSON.parse(result.source.text).source.scope).toContain("전체 대화");
    expect(preview.externalTransmission).toBe(false);
  });
  it.each([
    (post:any)=>post.permissions.share_setting="private",
    (post:any)=>post.permalink="https://chatgpt.com/s/t_ffffffffffffffffffffffffffffffff",
    (post:any)=>post.attachments[0].kind="unknown",
    (post:any)=>post.attachments[0].messages[0].content.parts.push({image_asset_pointer:"secret"}),
  ])("비공개·다른 출처·첨부 형식을 추측하지 않는다",change=>expect(()=>parseSharedPage(page(change),url)).toThrow(/파일/));
  it("로그인·동적 본문 누락은 성공으로 표시하지 않는다",()=>{
    expect(()=>parseSharedPage("<html>Log in</html>",url)).toThrow(/공개 텍스트 메시지/);
    expect(()=>parseSharedPage(" ".repeat(2*1024*1024+1),url)).toThrow(/크기/);
  });
  it("참고 주소는 미확인 출처로만 보존하고 페이지 부가 데이터 변경은 대화 중복 판정에 영향이 없다",()=>{
    const html=page(post=>{post.attachments[0].messages[0].metadata={safe_urls:["https://example.test/reference"],content_references:[{safe_urls:["https://example.test/reference","javascript:alert(1)"]}]};});
    const first=previewHandoff(parseSharedPage(html,url).source),second=previewHandoff(parseSharedPage(html+"<!--changed-->",url).source);
    expect(first.draft.links.filter(link=>link.url==="https://example.test/reference")).toHaveLength(1);
    expect(first.draft.links.every(link=>link.status==="unverified")).toBe(true);
    expect(first.source.contentHash).toBe(second.source.contentHash);
    expect(first.source.originalHash).not.toBe(second.source.originalHash);
  });
  it("동의 전 네트워크 호출 없음",async()=>{
    const request=vi.fn();await expect(fetchSharedConversation({url},{request})).rejects.toThrow(/동의/);expect(request).not.toHaveBeenCalled();
  });
  it("공개 HTML 읽기만 수행하고 조회 시각을 반환한다",async()=>{
    const request=vi.fn(async()=>({status:200,headers:{"content-type":"text/html"},body:Buffer.from(page())}));
    const result=await fetchSharedConversation({url,consent:true},{request});
    expect(request).toHaveBeenCalledOnce();expect(result.requestedUrl).toBe(url);expect(result.retrievedAt).toBeGreaterThan(0);
  });
  it("외부 리다이렉트·로그인 경로를 따라가지 않는다",async()=>{
    for(const location of ["https://127.0.0.1/","https://chatgpt.com/auth/login","https://claude.ai/share/01234567-89ab-cdef-0123-456789abcdef"]){
      const request=vi.fn(async()=>({status:302,headers:{location},body:Buffer.alloc(0)}));
      await expect(fetchSharedConversation({url,consent:true},{request})).rejects.toThrow(/파일/);expect(request).toHaveBeenCalledOnce();
    }
  });
  it.each([
    {status:403,headers:{},body:Buffer.alloc(0)},
    {status:200,headers:{"content-type":"image/png"},body:Buffer.alloc(0)},
    {status:200,headers:{"content-type":"text/html","content-encoding":"gzip"},body:Buffer.alloc(0)},
    {status:200,headers:{"content-type":"text/html"},body:Buffer.from([0xff])},
  ])("접근·형식 실패에 파일 대안을 안내한다",async response=>{
    await expect(fetchSharedConversation({url,consent:true},{request:async()=>response})).rejects.toThrow(/파일/);
  });
});
