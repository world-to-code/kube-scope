import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { metaQuery } from "../../api/queries";
import type { AccessPermission, AccessScope, AccessStatement, AccessUnit } from "../../api/types";
import { Combobox } from "../../components/Combobox";
import { Toggle } from "../../components/States";
import { ANY, fitsResource, unitRows, without } from "../../lib/access";
import { ASSIGN_NS, clusterScope, inUnit, isCluster, PROTECTED, target, UNSET } from "../../lib/policy";
import { BUTTON, FIELD } from "./parts";
import { TargetFields } from "./TargetFields";

const isManagement = (s: AccessStatement) => s.resources[0]?.unit !== undefined;

/** 쿠버네티스 권한의 대상. 네임스페이스 전체이고 더 좁힐 수 없다. */
function NamespaceField({ scope, label, assign, onChange }: { scope: AccessScope; label: string; assign: boolean; onChange: (next: AccessScope) => void }) {
  const meta = useQuery(metaQuery(null));
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-ink-2">
      네임스페이스
      <Combobox
        label={`${label} 네임스페이스`}
        placeholder="고르거나 입력 (team-* 가능)"
        free
        value={scope.namespace === UNSET ? "" : scope.namespace}
        options={[
          ...(assign ? [{ value: ASSIGN_NS, label: "할당할 때 정함", note: "역할을 줄 때 고른 네임스페이스" }] : []),
          { value: ANY, label: "모든 네임스페이스" },
          ...(meta.data?.namespaces ?? []).filter((ns) => ns && !PROTECTED.includes(ns)).map((ns) => ({ value: ns, label: ns })),
        ]}
        onChange={(v) => onChange(clusterScope(v || UNSET))}
      />
    </div>
  );
}

/** 역할의 항목 하나: 대상과 권한. 기간은 할당할 때 정한다. */
export function StatementFields({ value, index, offered, units, onChange, onRemove }: {
  value: AccessStatement;
  index: number;
  offered: readonly AccessPermission[];
  units: readonly AccessUnit[];
  onChange: (next: AccessStatement) => void;
  onRemove: (() => void) | null;
}) {
  const actionsId = useId();
  const management = isManagement(value);
  const cluster = isCluster(value, offered);
  const shown = offered.filter(
    (p) => p.management === management && (p.cluster ?? false) === cluster && (management || cluster || value.actions.includes(p.id) || value.resources.every((r) => !r.resource || fitsResource(p, `${r.group}/${r.resource}`))),
  );
  const keyed = value.actions.some((a) => offered.find((p) => p.id === a)?.keyed);
  const setResources = (resources: AccessScope[]) => onChange({ ...value, resources });
  // 키까지 나누는 동작과 아닌 동작은 대상의 모양이 달라 한 묶음에 넣을 수 없다.
  const toggle = (p: AccessPermission, on: boolean) => {
    const keep = value.actions.filter((a) => a !== p.id && (!on || (offered.find((v) => v.id === a)?.keyed ?? false) === p.keyed));
    const actions = on ? [...keep, p.id] : keep;
    const needsKey = actions.some((a) => offered.find((v) => v.id === a)?.keyed);
    onChange({
      ...value,
      actions,
      resources: needsKey
        ? value.resources.map((r) => without(r, "owner"))
        : value.resources.map((r) => without(r, "key")),
    });
  };
  return (
    <section aria-label={`권한 묶음 ${index + 1}`} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-ink">{management ? "사용자·채널·기록·설정" : cluster ? "쿠버네티스 권한 (RBAC)" : "리소스"}</h4>
        {onRemove ? (
          <button type="button" aria-label={`권한 묶음 ${index + 1} 빼기`} onClick={onRemove} className={BUTTON}>
            빼기
          </button>
        ) : null}
      </div>
      {cluster ? (
        <p className="text-sm text-ink-2">
          값, 로그, YAML 을 읽거나 워크로드를 바꾸려면 KubeScope 권한과 이 권한이 모두 있어야 합니다. 이 권한만으로는 KubeScope 에 아무것도 보이지 않습니다. 받은 사람의 신원에 고른 동작의 권한이 네임스페이스 전체에 생기고, 이름이나 키로 좁히는 일은 KubeScope 권한이 합니다.
        </p>
      ) : null}
      <div className="grid gap-x-6 gap-y-2 border-t border-line pt-4 md:grid-cols-[148px_minmax(0,1fr)]">
        <h5 className="text-sm font-bold text-ink">{management ? "관리 영역" : cluster ? "네임스페이스" : "대상"}</h5>
        <div className="flex min-w-0 flex-col gap-2">
      {value.resources.map((r, i) => (
        <div key={i} className={value.resources.length > 1 ? "flex flex-col gap-2 rounded-md border border-line p-3" : "flex flex-col gap-2"}>
          {value.resources.length > 1 ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-ink-3">{`대상 ${i + 1}`}</span>
              <button type="button" aria-label={`대상 ${i + 1} 빼기`} onClick={() => setResources(value.resources.filter((_, j) => j !== i))} className="h-7 rounded px-2 text-xs font-semibold text-ink-2 hover:bg-raised hover:text-ink">
                빼기
              </button>
            </div>
          ) : null}
          {management ? (
            <label className="flex flex-col gap-1 text-sm font-semibold text-ink-2">
              관리 영역
              <select value={r.unit} onChange={(e) => setResources(value.resources.map((v, j) => (j === i ? { ...v, unit: e.target.value } : v)))} className={`${FIELD} font-normal`}>
                <option value="">선택하세요</option>
                {unitRows(units).map(({ unit, depth }) => (
                  <option key={unit.id} value={unit.id}>
                    {"　".repeat(depth) + unit.name}
                  </option>
                ))}
              </select>
            </label>
          ) : cluster ? (
            <NamespaceField scope={r} label={`대상 ${i + 1}`} assign onChange={(next) => setResources(value.resources.map((v, j) => (j === i ? next : v)))} />
          ) : (
            <TargetFields scope={r} keyed={keyed} label={`대상 ${i + 1}`} assign onChange={(next) => setResources(value.resources.map((v, j) => (j === i ? next : v)))} />
          )}
        </div>
      ))}
      <button type="button" onClick={() => setResources([...value.resources, management ? inUnit() : cluster ? clusterScope(UNSET) : target()])} className={`${BUTTON} self-start`}>
        대상 추가
      </button>
        </div>
      </div>

      <div role="group" aria-labelledby={actionsId} className="grid gap-x-6 gap-y-2 border-t border-line pt-4 md:grid-cols-[148px_minmax(0,1fr)]">
        <h5 id={actionsId} className="text-sm font-bold text-ink">권한</h5>
        <div className="min-w-0">
        <div className="grid gap-x-4 sm:grid-cols-2">
          {shown.map((p) => {
            return (
              <label key={p.id} className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-sm text-ink hover:bg-raised">
                <input type="checkbox" className="mt-1" checked={value.actions.includes(p.id)} onChange={(e) => toggle(p, e.target.checked)} />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5 font-semibold">
                    {p.label}
                    {p.change ? <span className="rounded-full bg-st-degraded-soft px-1.5 py-px text-2xs font-bold text-st-degraded">기간 필수</span> : null}
                  </span>
                  {p.help ? <span className="block text-xs leading-5 text-ink-3">{p.help}</span> : null}
                </span>
              </label>
            );
          })}
        </div>
        </div>
      </div>

      <div className="grid gap-x-6 gap-y-2 border-t border-line pt-4 md:grid-cols-[148px_minmax(0,1fr)]">
        <h5 className="text-sm font-bold text-ink">나눠 주기</h5>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Toggle checked={value.delegable} onChange={(delegable) => onChange({ ...value, delegable })} title="받은 사람이 이 범위 안에서 다른 사람에게 다시 줄 수 있습니다">
          다른 사람에게 나눠 줄 수 있게
        </Toggle>
      </div>
      </div>
    </section>
  );
}
