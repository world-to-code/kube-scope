/** 통신 화면(/network)이 맡는 탭. 나머지 보안 탭은 /security 에 있다. */
export const NETWORK_VIEWS: ReadonlySet<string> = new Set(["reach", "policies"]);

/** view 를 여는 화면의 경로 */
export const viewPath = (view: string): "/network" | "/security" => (NETWORK_VIEWS.has(view) ? "/network" : "/security");
