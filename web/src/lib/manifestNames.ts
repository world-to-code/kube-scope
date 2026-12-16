import { api } from "../api/client";
import { NAME_SOURCES, type NameSource } from "./manifestComplete";

/** YAML 추천이 쓰는 이름 찾기: 로그인한 사람의 카탈로그 권한으로 (볼 수 없는 이름은 나오지 않는다). 클러스터 범위 출처는 namespace 를 보내지 않는다. */
export async function catalogNames(namespace: string, resource: NameSource, prefix: string): Promise<string[]> {
  const src = NAME_SOURCES[resource];
  const res = await api.catalogObjects({ group: src.group, resource, limit: 30, ...(src.cluster ? {} : { namespace }), ...(prefix ? { q: prefix } : {}) });
  return res.items.map((o) => o.name);
}
