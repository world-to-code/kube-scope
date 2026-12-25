import { useMemo, type ReactNode } from "react";
import type { KubeEvent, Resource, ResourceDetailResponse, ResourceRef } from "../../api/types";
import { STATUS_BG } from "../../components/statusClasses";
import { CopyTextButton } from "../../components/CopyTextButton";
import { ChevronRightIcon } from "../../components/icons";
import { TimeText } from "../../components/TimeText";
import { describeResource, describeText, type DescribeSection } from "../../lib/describe";
import { containerLines, type ContainerLine, type DetailRow } from "../../lib/detail";
import { formatMemory } from "../../lib/resourceTable";
import { useRefTime } from "../../lib/useRefTime";
import { HpaLine } from "./HpaLine";

/** 오른쪽 칸에 두는 짧은 칸: 기본 정보와 라벨처럼 이름=값 꼴 */
const SIDE = new Set(["basic", "hpa", "labels", "selector", "annotations", "finalizers"]);
/** 이름=값 알약으로 보이는 칸 */
const CHIPS = new Set(["labels", "selector"]);
/** 머리와 숫자 카드에 이미 있는 기본 정보 (화면에서는 빼고, 글로 복사할 때만 넣는다) */
const IN_HEADER = new Set(["이름", "네임스페이스", "종류", "상태", "소유자", "노드", "IP", "준비", "재시작"]);
/** 왼쪽 위에 따로 그리는 칸 */
const OWN = new Set(["containers", "init-containers", "conditions", "events", "workload"]);
/** 기본 정보 격자에 합치는 짧은 설정 칸 (워크로드의 배포 설정) */
const INTO_BASIC = ["workload"];

const CARD = "flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface px-5 py-4";
const TH = "px-3 py-2 text-left text-xs font-semibold whitespace-nowrap text-ink-3";
const TD = "border-t border-line px-3 py-2.5 align-top";

function Value({ row, onSelect }: { row: DetailRow; onSelect: (r: ResourceRef) => void }) {
  if (row.ref)
    return (
      <button type="button" onClick={() => row.ref && onSelect(row.ref)} className="text-left font-semibold break-all text-link hover:underline">
        {row.value || row.ref.name}
      </button>
    );
  if (row.share !== undefined) return <Share row={row} share={row.share} />;
  return <>{row.value || <span className="text-ink-3">(빈 값)</span>}</>;
}

/** 한도 가운데 쓴 몫: 값, 막대, 비율. 90% 넘으면 주의 색 */
function Share({ row, share }: { row: DetailRow; share: number }) {
  const full = share >= 0.9;
  return (
    <span className="inline-flex w-full max-w-md items-center gap-3">
      <span className="tnum w-32 shrink-0">{row.value}</span>
      <span className="h-1.5 min-w-12 flex-1 overflow-hidden rounded-full bg-raised" aria-hidden>
        <span className={`block h-full rounded-full ${full ? "bg-st-degraded" : "bg-accent"}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
      </span>
      <span className="tnum w-10 shrink-0 text-right text-xs">{`${Math.round(share * 100)}%`}</span>
    </span>
  );
}

function Card({ title, note, label, children }: { title: string; note?: string; label?: string; children: ReactNode }) {
  return (
    <section aria-label={label ?? title} className={CARD}>
      <h2 className="text-base font-bold text-ink">{title}</h2>
      {note ? <p className="-mt-1 text-sm text-ink-3">{note}</p> : null}
      {children}
    </section>
  );
}

/** 덜 자주 보는 칸은 접어 둔다. 제목 줄을 누르면 펼친다 */
function Folded({ s, children }: { s: DescribeSection; children: ReactNode }) {
  const count = s.groups.reduce((n, g) => n + g.rows.filter((r) => r.key).length, 0);
  return (
    <details aria-label={s.title} className="group rounded-xl border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3 text-sm font-bold text-ink [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon width={16} height={16} aria-hidden className="shrink-0 text-ink-3 transition-transform group-open:rotate-90" />
        {s.title}
        {count > 0 ? <span className="tnum text-xs font-semibold text-ink-3">{count}</span> : null}
      </summary>
      <div className="flex flex-col gap-3 border-t border-line px-5 py-4">
        {s.note ? <p className="text-sm text-ink-3">{s.note}</p> : null}
        {children}
      </div>
    </details>
  );
}

function Rows({ s, side, onSelect }: { s: DescribeSection; side: boolean; onSelect: (r: ResourceRef) => void }) {
  if (CHIPS.has(s.id) && s.groups.every((g) => !g.title && g.rows.every((r) => r.key))) {
    return (
      <ul className="flex flex-wrap gap-1.5">
        {s.groups.flatMap((g) => g.rows).map((r, i) => (
          <li key={`${r.key}-${i}`} className="max-w-full rounded-md border border-line bg-raised px-2 py-0.5 font-mono text-xs break-all text-ink-2">{`${r.key}=${r.value}`}</li>
        ))}
      </ul>
    );
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      {s.groups.map((g, gi) => (
        <div key={g.title ?? gi}>
          {g.title ? <h3 className="mb-1.5 text-xs font-bold text-ink-2">{g.title}</h3> : null}
          <dl className={side ? "flex flex-col gap-2.5" : "grid gap-x-6 gap-y-2 sm:grid-cols-[minmax(120px,max-content)_minmax(0,1fr)]"}>
            {g.rows.map((r, i) =>
              side ? (
                <div key={`${r.key}-${i}`} className="flex min-w-0 items-baseline justify-between gap-3">
                  {r.key ? <dt className="shrink-0 text-ink-3">{r.key}</dt> : null}
                  <dd className={`min-w-0 text-right break-words whitespace-pre-wrap ${r.tone === "warn" ? "font-bold text-st-degraded" : "text-ink"}`}>
                    <Value row={r} onSelect={onSelect} />
                  </dd>
                </div>
              ) : (
                <div key={`${r.key}-${i}`} className="contents">
                  {r.key ? <dt className="break-all text-ink-3">{r.key}</dt> : null}
                  <dd className={`min-w-0 break-words whitespace-pre-wrap ${r.key ? "" : "sm:col-span-2 "}${r.tone === "warn" ? "font-bold text-st-degraded" : r.key ? "text-ink" : "text-ink-3"}`}>
                    <Value row={r} onSelect={onSelect} />
                  </dd>
                </div>
              ),
            )}
          </dl>
        </div>
      ))}
    </div>
  );
}

/** 메모리는 적힌 단위 그대로("256Mi"), 읽기 어려운 것만 바꾼다 */
const memoryText = (q: string) => (/^\d+(Ki|Mi|Gi|Ti)$/.test(q) ? q : formatMemory(q));

/** 요청·한도 한 칸: 메모리와 CPU 를 두 줄로. 없으면 — */
function Amount({ memory, cpu, mark }: { memory: string; cpu: string; mark: string }) {
  if (!memory && !cpu) return <span className="text-ink-3">—</span>;
  return (
    <span className="flex flex-col">
      <span>{memory ? `${memoryText(memory)}${mark}` : "—"}</span>
      <span className="text-xs text-ink-3">{cpu ? `CPU ${cpu}` : "CPU —"}</span>
    </span>
  );
}

/** 이미지: 이름:태그는 진하게, 저장소 주소는 흐리게. 길면 줄인다 */
function ImageName({ image }: { image: string }) {
  if (!image) return <>—</>;
  const cut = image.lastIndexOf("/");
  const base = cut >= 0 ? image.slice(cut + 1) : image;
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-semibold text-ink">{base}</span>
      {cut >= 0 ? <span className="truncate text-[11px] text-ink-3">{image.slice(0, cut)}</span> : null}
    </span>
  );
}

/** 컨테이너 표: 이름, 이미지, 상태, 요청, 한도, 재시작. 직전 종료와 포트·검사는 그 아래 줄에 */
function Containers({ lines, title }: { lines: readonly ContainerLine[]; title: string }) {
  // 워크로드의 template 처럼 상태가 없는 것은 상태·재시작 열을 뺀다
  const live = lines.some((l) => l.state !== "" || l.restarts !== null);
  return (
    <Card title={title} label="컨테이너">
      <div className="overflow-x-auto">
        <table className="phone-stack max-sm:[&_tr:not(:first-child):not(:has([colspan]))]:border-t max-sm:[&_tr]:border-line w-full min-w-[520px] table-fixed border-separate border-spacing-0 overflow-hidden rounded-lg border border-line text-sm">
          <colgroup>
            <col className={live ? "w-[20%]" : "w-[25%]"} />
            <col className={live ? "w-[26%]" : "w-[39%]"} />
            {live ? <col className="w-[20%]" /> : null}
            <col className={live ? "w-[13%]" : "w-[18%]"} />
            <col className={live ? "w-[13%]" : "w-[18%]"} />
            {live ? <col className="w-[8%]" /> : null}
          </colgroup>
          <thead className="bg-raised">
            <tr>
              <th className={TH}>이름</th>
              <th className={TH}>이미지</th>
              {live ? <th className={TH}>상태</th> : null}
              <th className={TH}>요청</th>
              <th className={TH}>한도</th>
              {live ? <th className={`${TH} text-right`}>재시작</th> : null}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <ContainerRows key={`${l.init ? "init-" : ""}${l.name}`} l={l} live={live} />
            ))}
          </tbody>
        </table>
      </div>
      {lines.some((l) => l.defaulted.length > 0) ? <p className="text-xs text-ink-3">* 표시는 매니페스트에 없고 LimitRange 기본값으로 채워진 값입니다.</p> : null}
    </Card>
  );
}

function ContainerRows({ l, live }: { l: ContainerLine; live: boolean }) {
  const mark = (which: "request" | "limit", name: "memory" | "cpu") => (l.defaulted.includes(`${name} ${which}`) ? " *" : "");
  // "대기 (CrashLoopBackOff)" 는 두 줄로: 상태, 그 아래 이유
  const m = /^(\S+) \((.+)\)$/.exec(l.state);
  return (
    <>
      <tr>
        <td className={`${TD} stack-main font-bold text-ink`}>
          <span className="flex min-w-0 items-center gap-1.5" title={l.name}>
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${l.ready === true ? "bg-st-healthy" : l.ready === false ? "bg-st-error" : "bg-line-strong"}`} />
            <span className="truncate">{l.name}</span>
            {l.init ? <span className="rounded bg-raised px-1 text-[11px] font-semibold text-ink-3">init</span> : null}
          </span>
        </td>
        <td className={`${TD} font-mono text-xs text-ink-2`} title={l.image}>
          <ImageName image={l.image} />
        </td>
        {live ? (
          <td className={`${TD} ${l.warn ? "text-st-degraded" : "text-ink"}`}>
            {m ? (
              <span className="flex min-w-0 flex-col">
                <span className="font-bold">{m[1]}</span>
                <span className="truncate text-xs font-semibold" title={m[2]}>
                  {m[2]}
                </span>
              </span>
            ) : (
              <span className={l.warn ? "font-bold" : ""}>{l.state || "—"}</span>
            )}
          </td>
        ) : null}
        <td data-label="요청" className={`${TD} tnum text-ink`}>
          <Amount memory={l.memory.request} cpu={l.cpu.request} mark={mark("request", "memory") || mark("request", "cpu")} />
        </td>
        <td data-label="한도" className={`${TD} tnum font-semibold text-ink`}>
          <Amount memory={l.memory.limit} cpu={l.cpu.limit} mark={mark("limit", "memory") || mark("limit", "cpu")} />
        </td>
        {live ? <td data-label="재시작" className={`${TD} tnum text-right font-bold ${l.restarts ? "text-st-error" : "text-ink-3"}`}>{l.restarts ?? "—"}</td> : null}
      </tr>
      {l.last || l.setup.length > 0 ? (
        <tr>
          <td colSpan={live ? 6 : 4} className="px-3 pb-2.5 text-xs text-ink-2">
            {l.last ? (
              <p className="break-words">
                <span className="font-semibold text-ink">직전 종료</span> {l.last}
                {l.lastMessage ? <span className="ml-1.5 font-mono break-all text-ink-3">{l.lastMessage}</span> : null}
              </p>
            ) : null}
            {l.setup.length > 0 ? (
              <p className="mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5 text-ink-3">
                {l.setup.map((r, i) => (
                  <span key={`${r.key}-${i}`}>
                    {r.key} <span className="text-ink-2">{r.value}</span>
                  </span>
                ))}
              </p>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** 조건: 종류마다 True/False 알약. 나쁜 쪽은 빨간 점 */
function Conditions({ s }: { s: DescribeSection }) {
  const rows = s.groups.flatMap((g) => g.rows).filter((r) => r.key);
  if (rows.length === 0) return null;
  return (
    <Card title="조건" label={s.title}>
      <ul className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
        {rows.map((r) => {
          const m = /^(\S+)(?: \((.*)\))?$/.exec(r.value);
          const status = m?.[1] ?? r.value;
          const reason = m?.[2] ?? "";
          const bad = r.tone === "warn";
          return (
            <li key={r.key} className="flex min-w-0 flex-col gap-1">
              <span className="truncate text-xs text-ink-3" title={r.key}>
                {r.key}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-bold ${bad ? "border-st-error/30 text-st-error" : "border-line text-ink-2"}`}>
                  <span aria-hidden className={`size-1.5 rounded-full ${bad ? "bg-st-error" : status === "True" ? "bg-st-healthy" : "bg-line-strong"}`} />
                  {status}
                </span>
                {reason ? (
                  <span className="text-xs break-all text-ink-3" title={reason}>
                    {reason}
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** 이벤트: 경고는 점 색으로, 같은 것이 여러 번이면 ×횟수 */
function Events({ events }: { events: readonly KubeEvent[] }) {
  return (
    <Card title="이벤트" label="이벤트">
      {events.length === 0 ? (
        <p className="text-sm text-ink-3">없음</p>
      ) : (
        <ol className="-my-1 flex flex-col divide-y divide-line text-sm">
          {events.map((e) => {
            const warn = e.severity === "WARN";
            return (
              <li key={e.id} className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[72px_minmax(0,1fr)]">
                <span className="tnum text-xs text-ink-3 sm:pt-0.5">
                  <TimeText iso={e.ts} stacked className="[&>span]:font-normal" />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span aria-hidden className={`size-1.5 rounded-full ${warn ? "bg-st-degraded" : "bg-line-strong"}`} />
                    <span className={`font-bold ${warn ? "text-st-degraded" : "text-ink"}`}>{e.reason}</span>
                    {e.count > 1 ? <span className="tnum text-xs font-semibold text-ink-3">{`×${e.count}`}</span> : null}
                    {e.component ? <span className="text-xs text-ink-3">{e.component}</span> : null}
                  </span>
                  <span className="break-words text-ink-2">{e.message}</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

/** 이 리소스가 거느린 것 (Deployment 의 ReplicaSet 같은). 상태 점과 함께 몇 개까지 */
function Children({ items, onSelect }: { items: readonly Resource[]; onSelect: (r: ResourceRef) => void }) {
  const shown = items.slice(0, 8);
  return (
    <Card title={`거느린 리소스 ${items.length}`} label="거느린 리소스">
      <ul className="flex flex-col gap-2 text-sm">
        {shown.map((c) => (
          <li key={c.uid} className="flex min-w-0 items-center gap-2">
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${STATUS_BG[c.status]}`} />
            <span className="shrink-0 text-ink-3">{c.kind}</span>
            <button type="button" onClick={() => onSelect(c)} className="min-w-0 truncate text-left font-semibold text-link hover:underline" title={c.name}>
              {c.name}
            </button>
            {c.reason && c.status !== "healthy" ? <span className="ml-auto shrink-0 text-xs text-ink-3">{c.reason}</span> : null}
          </li>
        ))}
      </ul>
      {items.length > shown.length ? <p className="text-xs text-ink-3">{`외 ${items.length - shown.length}개`}</p> : null}
    </Card>
  );
}

/** 기본 정보: 이름 위·값 아래 칸을 세 줄로. 글로 복사는 머리 오른쪽에 */
function Basic({ rows, copy, onSelect }: { rows: readonly DetailRow[]; copy: string; onSelect: (r: ResourceRef) => void }) {
  return (
    <section aria-label="기본 정보" className={CARD}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-bold text-ink">기본 정보</h2>
        <CopyTextButton text={copy} label="글로 복사" />
      </div>
      {rows.length > 0 ? (
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((r, i) => (
            <div key={`${r.key}-${i}`} className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-xs text-ink-3">{r.key}</dt>
              <dd className={`min-w-0 break-words ${r.tone === "warn" ? "font-bold text-st-degraded" : "text-ink"}`}>
                <Value row={r} onSelect={onSelect} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

/** 소유 사슬: ReplicaSet web-7d9f ← Deployment web */
function Ownership({ owners, onSelect }: { owners: readonly ResourceRef[]; onSelect: (r: ResourceRef) => void }) {
  return (
    <Card title="소유">
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-ink-2">
        {owners.map((o, i) => (
          <span key={o.uid} className="inline-flex items-center gap-1.5">
            {i > 0 ? (
              <span aria-hidden className="text-ink-3">
                ←
              </span>
            ) : null}
            {o.kind}
            <button type="button" onClick={() => onSelect(o)} className="font-bold break-all text-link hover:underline">
              {o.name}
            </button>
          </span>
        ))}
      </p>
    </Card>
  );
}

/**
 * kubectl describe 처럼 한 곳에서 읽는다. 자주 보는 것(컨테이너·조건·이벤트)은 왼쪽 위, 짧은 것은 오른쪽, 덜 보는 것은 접어 둔다.
 * shown 은 머리의 숫자 카드에 이미 나온 이름: 기본 정보에서 뺀다.
 */
export function DescribeView({ data, onSelect, shown = [] }: { data: ResourceDetailResponse; onSelect: (r: ResourceRef) => void; shown?: readonly string[] }) {
  const refTime = useRefTime();
  const sections = useMemo(() => describeResource(data, refTime), [data, refTime]);
  const lines = useMemo(() => containerLines(data.resource.detail), [data.resource.detail]);
  const byId = (id: string) => sections.find((s) => s.id === id);
  const conditions = byId("conditions");
  const rest = sections.filter((s) => !SIDE.has(s.id) && !OWN.has(s.id));
  const basic = byId("basic");
  // 제목 있는 묶음(관리하는 Pod 의 라벨 같은)은 한 칸으로: "app=web, tier=front"
  const merged = INTO_BASIC.flatMap((id) => byId(id)?.groups ?? []).flatMap((g): readonly DetailRow[] => (g.title ? [{ key: g.title, value: g.rows.map((r) => (r.key ? `${r.key}=${r.value}` : r.value)).join(", ") }] : g.rows));
  const basicRows = [...(basic?.groups ?? []).flatMap((g) => g.rows), ...merged].filter((r) => !IN_HEADER.has(r.key) && !shown.includes(r.key) && r.value !== "—");
  const side = sections.filter((s) => SIDE.has(s.id) && s.id !== "basic");
  const card = (s: DescribeSection, isSide: boolean) =>
    s.open === false ? (
      <Folded key={s.id} s={s}>
        <Rows s={s} side={isSide} onSelect={onSelect} />
      </Folded>
    ) : (
      <Card key={s.id} title={s.title} note={s.note}>
        <Rows s={s} side={isSide} onSelect={onSelect} />
      </Card>
    );
  return (
    <div className="px-4 py-4 sm:px-6 md:min-h-0 md:flex-1 md:overflow-y-auto">
      <HpaLine data={data} onSelect={onSelect} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Basic rows={basicRows} copy={describeText(sections)} onSelect={onSelect} />
          {lines.length > 0 ? <Containers lines={lines} title={byId("containers")?.title ?? "컨테이너"} /> : null}
          {conditions ? <Conditions s={conditions} /> : null}
          {rest.filter((s) => s.open !== false).map((s) => card(s, false))}
          <Events events={data.events} />
          {rest.filter((s) => s.open === false).map((s) => card(s, false))}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {data.owners.length > 0 ? <Ownership owners={data.owners} onSelect={onSelect} /> : null}
          {data.children.length > 0 ? <Children items={data.children} onSelect={onSelect} /> : null}
          {side.map((s) => card(s, true))}
        </div>
      </div>
    </div>
  );
}
