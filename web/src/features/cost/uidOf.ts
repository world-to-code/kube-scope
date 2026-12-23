import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Kind } from "../../api/types";

/** 종류·네임스페이스·이름으로 uid 를 찾는다 (비용 표에는 uid 가 없다). */
export function useUidOf(kind: string, namespace: string, name: string) {
  return useQuery({
    queryKey: ["uidOf", kind, namespace, name],
    queryFn: async ({ signal }) => (await api.resources({ kind: [kind as Kind], namespace, q: name, limit: 20 }, signal)).items.find((r) => r.name === name && r.namespace === namespace)?.uid ?? null,
    staleTime: 60_000,
  });
}
