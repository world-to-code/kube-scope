import { api } from "../api/client";
import type { ManifestFacts } from "../api/types";
import { NAME_SOURCES, type NameSource, type SchemaField } from "./manifestComplete";

/** YAML 추천이 쓰는 이름 찾기: 로그인한 사람의 카탈로그 권한으로 (볼 수 없는 이름은 나오지 않는다). 클러스터 범위 출처는 namespace 를 보내지 않는다. */
export async function catalogNames(namespace: string, resource: NameSource, prefix: string): Promise<string[]> {
  const src = NAME_SOURCES[resource];
  const res = await api.catalogObjects({ group: src.group, resource, limit: 30, ...(src.cluster ? {} : { namespace }), ...(prefix ? { q: prefix } : {}) });
  return res.items.map((o) => o.name);
}

/**
 * 추천의 참조 확인: 그 이름이 있으면 true, 없으면 false, 모르면 null.
 * 그 네임스페이스에서 그 종류를 하나도 볼 수 없으면(권한이 없거나 모으지 않음) 없다고 하지 않고 null.
 */
export async function catalogHas(namespace: string, resource: NameSource, name: string): Promise<boolean | null> {
  const src = NAME_SOURCES[resource];
  const where = { group: src.group, resource, ...(src.cluster ? {} : { namespace }) };
  const exact = await api.catalogObjects({ ...where, name: name.replaceAll("*", ""), limit: 1 });
  if (exact.items.some((o) => o.name === name)) return true;
  const any = await api.catalogObjects({ ...where, limit: 1 });
  return any.items.length > 0 ? false : null;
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

const SCHEMA_KEEP = 10 * 60_000;
const schemas = new Map<string, { at: number; value: Promise<SchemaField | null> }>();

/** YAML 추천이 쓰는 API 서버 스키마. 종류마다 10분 기억한다. 없거나 못 읽으면 null (손으로 쓴 표만 쓴다). */
export function manifestSchema(apiVersion: string, kind: string): Promise<SchemaField | null> {
  const key = `${apiVersion} ${kind}`;
  const now = Date.now();
  const hit = schemas.get(key);
  if (hit && now - hit.at < SCHEMA_KEEP) return hit.value;
  const value = api.resourceSchema(apiVersion, kind).then(
    (r) => r.fields,
    () => null,
  );
  schemas.set(key, { at: now, value });
  return value;
}
