import { api } from "../api/client";
import type { ManifestFacts } from "../api/types";
import { NAME_SOURCES, type NameSource } from "./manifestComplete";

/** YAML 추천이 쓰는 이름 찾기: 로그인한 사람의 카탈로그 권한으로 (볼 수 없는 이름은 나오지 않는다). 클러스터 범위 출처는 namespace 를 보내지 않는다. */
export async function catalogNames(namespace: string, resource: NameSource, prefix: string): Promise<string[]> {
  const src = NAME_SOURCES[resource];
  const res = await api.catalogObjects({ group: src.group, resource, limit: 30, ...(src.cluster ? {} : { namespace }), ...(prefix ? { q: prefix } : {}) });
  return res.items.map((o) => o.name);
}

const FACTS_KEEP = 30_000;
const facts = new Map<string, { at: number; value: Promise<ManifestFacts> }>();

/** YAML 추천이 쓰는 라벨·taint·이미지. 글자마다 부르므로 네임스페이스마다 30초 기억한다 (실패하면 잊고 다음에 다시). */
export function manifestFacts(namespace: string): Promise<ManifestFacts> {
  const now = Date.now();
  const hit = facts.get(namespace);
  if (hit && now - hit.at < FACTS_KEEP) return hit.value;
  const value = api.manifestHints(namespace);
  facts.set(namespace, { at: now, value });
  value.catch(() => facts.delete(namespace));
  return value;
}
