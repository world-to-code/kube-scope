import { Link, Navigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { isKind } from "../../lib/kinds";
import { incidentsLink } from "../../lib/recordLinks";
import { groupOfKind } from "../../lib/resourceTable";

const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised";

/** 이름만 아는 리소스(알림의 라벨, 수정안의 대상)를 찾아 자세히 보기로 보낸다. 지금 없으면 남은 기록으로 가는 길을 준다. */
export default function FindPage() {
  const [sp] = useSearchParams();
  const kind = sp.get("kind") ?? "";
  const namespace = sp.get("namespace") ?? "";
  const name = sp.get("name") ?? "";
  const known = isKind(kind);
  const scope = namespace ? `?namespace=${encodeURIComponent(namespace)}` : "";
  // kubectl 입력이 보낸 보기와 작업(미리 보기까지만 연다)
  const carry = new URLSearchParams(scope);
  for (const k of ["view", "do", "replicas"]) {
    const v = sp.get(k);
    if (v) carry.set(k, v);
  }
  const onward = carry.size > 0 ? `?${carry}` : "";
  const query = useQuery({
    queryKey: ["find", kind, namespace, name],
    enabled: known && name !== "",
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const page = await api.resources({ namespace: namespace || undefined, kind: known ? [kind] : [], q: name, limit: 500 }, signal);
      return page.items.find((r) => r.name === name && r.namespace === namespace) ?? null;
    },
  });
  // 이름이 없으면 찾을 것이 없다: 리소스를 고르는 화면으로
  if (name === "") return <Navigate replace to={{ pathname: "/inspect", search: scope }} />;
  if (known && query.isPending) return <SkeletonRows rows={8} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (query.data) return <Navigate replace to={{ pathname: `/inspect/${encodeURIComponent(query.data.uid)}`, search: onward }} />;
  const group = known ? groupOfKind(kind) : null;
  return (
    <EmptyState
      title="지금은 없는 리소스입니다"
      hint={`${kind} ${namespace ? `${namespace}/` : ""}${name}. 지워졌거나 새것으로 바뀌었거나, 볼 권한이 없습니다.`}
      action={
        <span className="flex flex-wrap justify-center gap-2">
          <Link to={incidentsLink({ namespace, name })} className={BUTTON}>
            장애 기록 보기
          </Link>
          <Link to={group ? { pathname: `/resources/${group.key}`, search: `${scope || "?"}${scope ? "&" : ""}kind=${encodeURIComponent(kind)}` } : { pathname: "/browse", search: scope }} className={BUTTON}>
            목록 보기
          </Link>
        </span>
      }
    />
  );
}
