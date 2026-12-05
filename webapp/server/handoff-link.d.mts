export interface SharedConversation {source:{title:string;format:"json";text:string};url:string;requestedUrl:string;scope:string;messageCount:number;method:string;attachmentsFetched:false;retrievedAt:number}
export function normalizeSharedLink(value: unknown): string;
export function isPublicV4(address:string):boolean;
export function parseSharedPage(html:string,address:string):Omit<SharedConversation,"requestedUrl"|"retrievedAt">;
export function fetchSharedConversation(input:unknown,options?:{signal?:AbortSignal;request?:(url:string,signal:AbortSignal)=>Promise<any>}):Promise<SharedConversation>;
