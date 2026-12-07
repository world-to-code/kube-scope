import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { catalogKindsQuery, metaQuery } from "../../api/queries";
import type { AccessCheck, AccessMe, AccessUnit } from "../../api/types";
import { Combobox } from "../../components/Combobox";
import { grantScopeText } from "../../lib/access";
import { useChange } from "../../lib/useChange";
import { BUTTON, Failure, FIELD } from "./parts";

const KUBE: Record<string, { text: string; color: string }> = {
  applied: { text: "쿠버네티스 권한도 연결됨", color: "text-st-healthy" },
  pending: { text: "쿠버네티스 권한 연결 중", color: "text-ink-3" },
  none: { text: "쿠버네티스 권한 없음: 화면에서 허용돼도 실행은 거부됩니다", color: "text-st-error" },
  denied: { text: "쿠버네티스 권한을 클러스터가 거부함", color: "text-st-error" },
  missing: { text: "쿠버네티스 권한을 연결하지 못함 (네임스페이스 없음)", color: "text-st-error" },
  conflict: { text: "쿠버네티스 권한을 연결하지 못함 (이름 겹침)", color: "text-st-error" },
  error: { text: "쿠버네티스 권한을 연결하지 못함 (다시 시도 중)", color: "text-st-error" },
};

/**
 * 권한의 dry-run: 이 사람이 한 대상에서 무엇을 할 수 있는지, 왜 되는지를 본다. 아무것도 바꾸지 않는다.
 * 결과는 KubeScope 권한과, 그 권한에 따라 관리기가 연결한 쿠버네티스 권한(RBAC)을 함께 보여 준다.
 */
export function CheckPanel({ me, units, user }: { me: AccessMe; units: readonly AccessUnit[]; user: string }) {
  const meta = useQuery(metaQuery(null));
  const kinds = useQuery(catalogKindsQuery());
  const [namespace, setNamespace] = useState("");
  const [resource, setResource] = useState("/pods");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [result, setResult] = useState<AccessCheck | null>(null);
  const change = useChange();
  const listed = (kinds.data?.items ?? []).filter((k) => k.access !== "excluded" && k.namespaced);
  const keyed = resource === "/configmaps" || resource === "/secrets";
  const label = (id: string) => me.catalog.find((p) => p.id === id)?.label ?? id;

  const run = () => {
    const slash = resource.indexOf("/");
    const scope = { namespace, group: resource.slice(0, slash), resource: resource.slice(slash + 1), name: name.trim(), ...(keyed && key.trim() ? { key: key.trim() } : {}) };
    change.mutate(async () => setResult(await api.accessCheck(user, scope)));
  };
  const allowed = result?.items.filter((i) => i.allowed) ?? [];
  const denied = result?.items.filter((i) => !i.allowed) ?? [];

  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <p className="text-sm text-ink-2">
        대상을 정하면 이 사람이 거기서 할 수 있는 일과 그 근거를 보여 줍니다. 실제로 실행하지는 않습니다. 그룹으로 받은 권한도 들어갑니다.
      </p>
      <form
        aria-label="할 수 있는 일 확인"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run();
        }}
      >
        <div className="flex min-w-[180px] flex-col gap-1 text-sm font-semibold text-ink-2">
          네임스페이스
          <Combobox
            label="확인할 네임스페이스"
            placeholder="네임스페이스"
            value={namespace}
            options={(meta.data?.namespaces ?? []).filter(Boolean).map((ns) => ({ value: ns, label: ns }))}
            onChange={(v) => {
              setNamespace(v);
              setResult(null);
            }}
          />
        </div>
        <div className="flex min-w-[200px] flex-col gap-1 text-sm font-semibold text-ink-2">
          종류
          <Combobox
            label="확인할 종류"
            placeholder="Pod, Deployment…"
            value={resource}
            options={listed.map((k) => ({ value: `${k.group}/${k.resource}`, label: k.kind, note: k.group || "core" }))}
            onChange={(v) => {
              setResource(v);
              setResult(null);
            }}
          />
        </div>
        <label className="flex min-w-[160px] flex-col gap-1 text-sm font-semibold text-ink-2">
          이름 (비우면 전부)
          <input value={name} onChange={(e) => { setName(e.target.value); setResult(null); }} className={`${FIELD} font-normal`} />
        </label>
        {keyed ? (
          <label className="flex min-w-[120px] flex-col gap-1 text-sm font-semibold text-ink-2">
            키 (비우면 모든 키)
            <input value={key} onChange={(e) => { setKey(e.target.value); setResult(null); }} className={`${FIELD} font-normal`} />
          </label>
        ) : null}
        <button type="submit" disabled={!namespace || !resource || change.isPending} className={BUTTON}>
          {change.isPending ? "확인하는 중" : "확인"}
        </button>
        <Failure error={change.error} />
      </form>

      {result ? (
        <div className="flex flex-col gap-3" aria-label="확인 결과">
          {result.root ? <p className="text-sm font-semibold text-ink">최고 관리자라서 Secret 말고는 모든 것을 할 수 있습니다. Secret 은 받은 권한으로만 봅니다.</p> : null}
          <section>
            <h4 className="mb-1 text-sm font-bold text-st-healthy">{`할 수 있음 ${allowed.length}`}</h4>
            {allowed.length === 0 ? <p className="text-sm text-ink-3">없습니다.</p> : null}
            <ul className="divide-y divide-line rounded-md border border-line">
              {allowed.map((i) => (
                <li key={i.permission} className="px-3 py-2 text-sm">
                  <p className="font-semibold text-ink">{label(i.permission)}</p>
                  {i.via.map((g) => (
                    <p key={g.id} className="text-xs break-all text-ink-2">
                      {`근거: ${label(g.permission)} · ${grantScopeText(g.permission, g.scope, me.catalog, units)}${g.group ? " · 그룹으로 받음" : ""}`}
                    </p>
                  ))}
                  {i.hidden ? <p className="text-xs text-ink-3">{`내가 볼 수 없는 권한 ${i.hidden}개로도 받았습니다.`}</p> : null}
                  {i.kubernetes ? <p className={`text-xs font-semibold ${KUBE[i.kubernetes]?.color ?? "text-ink-3"}`}>{KUBE[i.kubernetes]?.text ?? i.kubernetes}</p> : null}
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h4 className="mb-1 text-sm font-bold text-ink-2">{`할 수 없음 ${denied.length}`}</h4>
            <ul className="flex flex-wrap gap-1.5">
              {denied.map((i) => (
                <li key={i.permission} className="rounded-full bg-raised px-2 py-0.5 text-xs text-ink-2">
                  {label(i.permission)}
                  {i.partial ? " (일부 키만)" : ""}
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
    </div>
  );
}
