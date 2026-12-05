export function hostnameAllowed(hostname: string, extraHosts?: string[]): boolean;
export function originMatchesRequest(origin: string, requestHost: string, extraHosts?: string[]): boolean;
export function applySecurityHeaders(response: { setHeader(name: string, value: string): void }): void;
export function directStudioRequest(req: { headers: Record<string, string | string[] | undefined>; socket: { remoteAddress?: string; encrypted?: boolean } }): boolean;
