import { useId, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { catalogKindsQuery, metaQuery } from "../../api/queries";
import type { AccessMe, AccessScope, AccessUnit } from "../../api/types";
import { ANY, fitsResource, givable, unitRows } from "../../lib/access";
import { Toggle } from "../../components/States";
import { useChange } from "../../lib/useChange";
import { BUTTON, Failure, FIELD, PRIMARY } from "./parts";

function Labeled({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-ink-2">
      {label}
      {children}
      {hint ? <span className="text-xs font-normal text-ink-3">{hint}</span> : null}
    </label>
  );
}

/** 동작을 여러 개 골라 같은 범위로 준다. 동작마다 권한 하나가 되므로 나중에 하나씩 거둘 수 있다. */
export function GrantForm({ me, units, target, onDone }: { me: AccessMe; units: readonly AccessUnit[]; target: { user: string } | { group: string }; onDone: () => void }) {
  const offered = useMemo(() => givable(me), [me]);
  const [management, setManagement] = useState(() => !offered.some((p) => !p.management));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [unit, setUnit] = useState("");
  // 처음 값은 비워 둔다. 고르지 않았는데 "전체" 로 주면 안 된다.
  const [resource, setResource] = useState("");
  const [namespace, setNamespace] = useState("");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [delegable, setDelegable] = useState(false);
  const [expires, setExpires] = useState("");
  const [done, setDone] = useState<readonly string[]>([]);
  const change = useChange();
  const kinds = useQuery(catalogKindsQuery());
  const meta = useQuery(metaQuery(null));
  const listId = useId();

  const listed = (kinds.data?.items ?? []).filter((k) => k.access !== "excluded"); // 수집하지 않는 종류는 줄 것이 없다
  const kind = listed.find((k) => `${k.group}/${k.resource}` === resource);
  const clusterOnly = kind !== undefined && !kind.namespaced;
  const shown = offered.filter((p) => p.management === management && (management || resource === "" || fitsResource(p, resource)));
  const chosen = shown.filter((p) => picked.has(p.id));
  const keyed = chosen.some((p) => p.keyed);
  const ready = chosen.length > 0 && (management ? unit !== "" : resource !== "" && (clusterOnly || namespace !== "") && name.trim() !== "" && (!keyed || key.trim() !== ""));

  const scopeFor = (isKeyed: boolean): AccessScope | { unit: string } => {
    if (management) return { unit };
    const slash = resource.indexOf("/");
    const [group, res] = resource === ANY ? [ANY, ANY] : [resource.slice(0, slash), resource.slice(slash + 1)];
    const scope: AccessScope = { namespace: clusterOnly || namespace === CLUSTER ? "" : namespace.trim(), group, resource: res, name: name.trim() };
    return isKeyed ? { ...scope, key: key.trim() } : scope;
  };

  const give = async () => {
    // 중간에 실패하면 이미 준 것은 남는다. 다시 누르면 남은 것만 준다.
    for (const p of chosen) {
      await api.accessChange("POST", "/grants", {
        ...target, permission: p.id, scope: scopeFor(p.keyed), delegable, ...(expires ? { expires: new Date(expires).toISOString() } : {}),
      });
      setDone((prev) => [...prev, p.label]);
      setPicked((prev) => new Set([...prev].filter((id) => id !== p.id)));
    }
  };

  if (offered.length === 0) return <p className="px-5 py-4 text-sm text-ink-2">나눠 줄 수 있는 권한이 없습니다.</p>;
  return (
    <form
      aria-label="권한 주기"
      className="flex flex-col gap-4 border-t border-line bg-raised px-5 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        setDone([]);
        change.mutate(give, { onSuccess: onDone });
      }}
    >
      <div role="radiogroup" aria-label="권한 종류" className="flex gap-4 text-sm font-semibold">
        {[false, true].filter((m) => offered.some((p) => p.management === m)).map((m) => (
          <label key={String(m)} className="flex items-center gap-2">
            <input
              type="radio"
              name={`${listId}-type`}
              checked={management === m}
              onChange={() => {
                setManagement(m);
                setPicked(new Set());
              }}
            />
            {m ? "사용자와 그룹 관리" : "리소스"}
          </label>
        ))}
      </div>

      {management ? (
        <Labeled label="관리 영역" hint="고른 영역과 그 아래 모든 영역에 적용됩니다.">
          <select value={unit} onChange={(e) => setUnit(e.target.value)} className={FIELD}>
            <option value="">선택하세요</option>
            {unitRows(units).map(({ unit: u, depth }) => (
              <option key={u.id} value={u.id}>
                {"　".repeat(depth) + u.name}
              </option>
            ))}
          </select>
        </Labeled>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Labeled label="리소스 종류">
            <select value={resource} onChange={(e) => setResource(e.target.value)} className={FIELD}>
              <option value="">선택하세요</option>
              <option value={ANY}>모든 종류 (나중에 생기는 것도)</option>
              {listed.map((k) => (
                <option key={`${k.group}/${k.resource}`} value={`${k.group}/${k.resource}`}>
                  {k.kind + (k.group ? ` (${k.group})` : "")}
                </option>
              ))}
            </select>
          </Labeled>
          {clusterOnly ? (
            <p className="self-center text-sm text-ink-2">네임스페이스가 없는 종류입니다.</p>
          ) : (
            <Labeled label="네임스페이스">
              <select value={namespace} onChange={(e) => setNamespace(e.target.value)} className={FIELD}>
                <option value="">선택하세요</option>
                <option value={ANY}>모든 네임스페이스 (나중에 생기는 것도)</option>
                {resource === ANY ? <option value={CLUSTER}>클러스터 범위 리소스 (Node, PV 등)</option> : null}
                {(meta.data?.namespaces ?? []).filter((ns) => ns !== "").map((ns) => (
                  <option key={ns} value={ns}>
                    {ns}
                  </option>
                ))}
              </select>
            </Labeled>
          )}
          <Labeled label="이름" hint="정확한 이름 하나, 또는 * (모든 이름)">
            <input value={name} maxLength={253} onChange={(e) => setName(e.target.value)} className={FIELD} />
          </Labeled>
          {keyed ? (
            <Labeled label="ConfigMap 키" hint="정확한 키 하나, 또는 * (모든 키)">
              <input value={key} maxLength={253} onChange={(e) => setKey(e.target.value)} className={FIELD} />
            </Labeled>
          ) : null}
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-sm font-semibold text-ink-2">허용할 동작</legend>
        <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
          {shown.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={picked.has(p.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(p.id);
                  else next.delete(p.id);
                  setPicked(next);
                }}
              />
              {p.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Labeled label="만료 (비우면 계속)">
          <input type="datetime-local" value={expires} onChange={(e) => setExpires(e.target.value)} className={FIELD} />
        </Labeled>
        <Toggle checked={delegable} onChange={setDelegable} title="받은 사람이 이 범위 안에서 다른 사람에게 다시 줄 수 있습니다">
          다른 사람에게 나눠 줄 수 있게
        </Toggle>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={!ready || change.isPending} className={PRIMARY}>
          {chosen.length > 1 ? `권한 ${chosen.length}개 주기` : "권한 주기"}
        </button>
        <button type="button" onClick={onDone} className={BUTTON}>
          닫기
        </button>
        <Failure error={change.error} />
        {change.isError && done.length > 0 ? <p className="text-sm text-ink-2">이미 준 권한: {done.join(", ")}</p> : null}
      </div>
    </form>
  );
}

const CLUSTER = "_cluster";
