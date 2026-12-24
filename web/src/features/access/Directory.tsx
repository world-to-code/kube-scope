import { useState, type DragEvent } from "react";
import { api } from "../../api/client";
import type { AccessDirectory, AccessGroup, AccessUnit, AccessUser } from "../../api/types";
import { grantsOf, presence, unitRows, type Kind } from "../../lib/access";
import { useChange } from "../../lib/useChange";
import { BUTTON, Confirm, Failure, FIELD, NameForm, PRIMARY } from "./parts";

type Making = "unit" | Kind;
const MAKE: ReadonlyArray<{ what: Making; label: string; permission: string; path: string }> = [
  { what: "user", label: "사용자", permission: "user.create", path: "/users" },
  { what: "group", label: "그룹", permission: "group.create", path: "/groups" },
  { what: "unit", label: "하위 영역", permission: "unit.create", path: "/units" },
];

/** 끌고 있는 사람. from 은 꺼내 온 그룹이고, 그룹에 없던 사람이면 빈 문자열이다. */
interface Dragging { user: string; from: string }
interface Drop extends Dragging { to: string }

function UnitTools({ unit }: { unit: AccessUnit }) {
  const [open, setOpen] = useState<"closed" | "menu" | "rename" | Making>("closed");
  const makes = MAKE.filter((m) => unit.can.includes(m.permission));
  const rename = unit.can.includes("unit.update");
  const remove = unit.can.includes("unit.delete") && unit.parent !== "";
  const close = () => setOpen("closed");
  const making = MAKE.find((m) => m.what === open);
  const path = `/units/${encodeURIComponent(unit.id)}`;
  const any = makes.length > 0 || rename || remove;
  // 할 수 있는 것이 만들기 하나뿐이면 메뉴를 거치지 않고 바로 연다
  const only = makes.length === 1 && !rename && !remove ? makes[0] : undefined;
  return (
    <>
      <div className="flex min-h-11 items-center justify-between gap-2 px-4 py-1.5">
        <h3 className="min-w-0 truncate text-sm font-bold text-ink">{unit.name}</h3>
        {only ? (
          <button type="button" aria-expanded={open !== "closed"} aria-label={`${unit.name}에 ${only.label} 만들기`} onClick={() => setOpen(open === "closed" ? only.what : "closed")} className={`${BUTTON} h-8`}>
            {`+ ${only.label}`}
          </button>
        ) : any ? (
          <button type="button" aria-expanded={open !== "closed"} aria-label={`${unit.name} 영역 관리`} onClick={() => setOpen(open === "closed" ? "menu" : "closed")} className={`${BUTTON} h-8`}>
            관리
          </button>
        ) : null}
      </div>
      {open === "closed" ? null : (
        <div className="border-t border-line bg-raised px-4 py-3">
          {making ? (
            <NameForm key={making.what} label={`새 ${making.label} 이름`} submit="만들기" onDone={close} run={(name) => api.accessChange("POST", making.path, { unit: unit.id, name })} />
          ) : open === "rename" ? (
            <NameForm label="새 영역 이름" initial={unit.name} submit="저장" onDone={close} run={(name) => api.accessChange("PUT", `${path}/name`, { name })} />
          ) : (
            <div className="flex flex-wrap gap-2">
              {makes.map((m) => (
                <button key={m.what} type="button" onClick={() => setOpen(m.what)} className={BUTTON}>
                  {m.label} 만들기
                </button>
              ))}
              {rename ? (
                <button type="button" onClick={() => setOpen("rename")} className={BUTTON}>
                  이름 바꾸기
                </button>
              ) : null}
              {remove ? <Confirm label="영역 삭제" name={unit.name} warning="비어 있는 영역만 지울 수 있습니다." run={() => api.accessChange("DELETE", path)} /> : null}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** 놓은 뒤 한 번 더 확인한다. 그룹에 넣는 것은 그 그룹의 권한을 주는 일이다. */
function ConfirmDrop({ drop, d, canRemove, onDone }: { drop: Drop; d: AccessDirectory; canRemove: boolean; onDone: () => void }) {
  const change = useChange();
  const name = d.users.find((u) => u.id === drop.user)?.name ?? "";
  const to = d.groups.find((g) => g.id === drop.to)?.name ?? "";
  const from = d.groups.find((g) => g.id === drop.from)?.name ?? "";
  const n = grantsOf(d, "group", drop.to).length;
  const run = (path: string, body: object) => change.mutate(() => api.accessChange("POST", path, body), { onSuccess: onDone });
  return (
    <div role="group" aria-label="그룹에 넣기 확인" className="flex flex-col gap-2 border-y border-line bg-accent-soft px-4 py-3 text-sm text-ink">
      <p className="break-words">
        <strong>{name}</strong>에게 <strong>{to}</strong> 그룹의 권한을 줍니다 (내가 볼 수 있는 권한 {n}개).
        {from && canRemove ? ` 옮기면 ${from} 그룹의 권한은 없어집니다.` : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        {from && canRemove ? (
          <button type="button" disabled={change.isPending} onClick={() => run("/members/move", { user: drop.user, from: drop.from, to: drop.to })} className={PRIMARY}>
            옮기기
          </button>
        ) : null}
        <button type="button" disabled={change.isPending} onClick={() => run("/members", { group: drop.to, user: drop.user })} className={from && canRemove ? BUTTON : PRIMARY}>
          {from ? "두 그룹에 모두 넣기" : "넣기"}
        </button>
        <button type="button" onClick={onDone} className={BUTTON}>
          취소
        </button>
      </div>
      <Failure error={change.error} />
    </div>
  );
}

/** 영역 → 그룹 → 사람. 그룹에 든 사람은 그룹 안에, 아직 아무 그룹에도 없는 사람은 영역 아래에 나온다. */
/** now 는 목록을 받은 때다: 렌더링 중에 시계를 읽지 않는다. */
export function Directory({ d, now, selected, onSelect }: { d: AccessDirectory; now: number; selected: string; onSelect: (kind: Kind, id: string) => void }) {
  const [find, setFind] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [drag, setDrag] = useState<Dragging | null>(null);
  const [over, setOver] = useState("");
  const [drop, setDrop] = useState<Drop | null>(null);

  const can = (unit: string, p: string) => d.units.find((u) => u.id === unit)?.can.includes(p) ?? false;
  const unitOf = (user: string) => d.users.find((u) => u.id === user)?.unit ?? "";
  const peopleIn = new Map<string, AccessUser[]>();
  for (const m of d.members) {
    const u = d.users.find((v) => v.id === m.user);
    if (u) peopleIn.set(m.group, [...(peopleIn.get(m.group) ?? []), u]);
  }
  const grouped = new Set(d.members.map((m) => m.user));
  const q = find.trim().toLowerCase();
  const hit = (name: string) => name.toLowerCase().includes(q);

  // 버튼과 마찬가지로 안내일 뿐이다. 옮길 수 있는지는 서버가 다시 판정한다.
  const accepts = (g: AccessGroup, v: Dragging | null) =>
    v !== null && can(g.unit, "group.member.add") && can(unitOf(v.user), "group.member.add") && !(peopleIn.get(g.id) ?? []).some((u) => u.id === v.user);
  const removable = (v: Drop) => {
    const from = d.groups.find((g) => g.id === v.from);
    return from !== undefined && can(from.unit, "group.member.remove") && can(unitOf(v.user), "group.member.remove");
  };
  const stop = () => {
    setDrag(null);
    setOver("");
  };

  const person = (u: AccessUser, from: string) => {
    const draggable = can(u.unit, "group.member.add");
    const current = selected === `user:${u.id}`;
    return (
      <li key={u.id}>
        <button
          type="button"
          draggable={draggable}
          aria-current={current ? "true" : undefined}
          onDragStart={(e: DragEvent) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", u.name); // 값이 없으면 끌기를 시작하지 않는 브라우저가 있다
            setDrop(null);
            setDrag({ user: u.id, from });
          }}
          onDragEnd={stop}
          onClick={() => onSelect("user", u.id)}
          className={`flex min-h-10 w-full items-center justify-between gap-3 py-1.5 pr-4 text-left text-base ${from ? "pl-10" : "pl-4"} ${draggable ? "cursor-grab" : ""} ${drag?.user === u.id ? "opacity-50" : ""} ${current ? "bg-accent-soft font-bold text-accent" : "text-ink hover:bg-raised"}`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <PresenceDot user={u} now={now} />
            <span className="min-w-0 truncate">{u.name}</span>
          </span>
          <span className="shrink-0 text-xs font-medium text-ink-3">{u.root ? "최고 관리자" : u.disabled ? "사용 중지" : "사용자"}</span>
        </button>
      </li>
    );
  };

  const groupItem = (g: AccessGroup) => {
    const people = peopleIn.get(g.id) ?? [];
    const open = q !== "" || !closed.has(g.id);
    const current = selected === `group:${g.id}`;
    const ok = accepts(g, drag);
    return (
      <li
        key={g.id}
        data-group={g.id}
        onDragOver={(e) => {
          if (!ok) return;
          e.preventDefault(); // 놓을 수 있다는 표시
          e.dataTransfer.dropEffect = "move";
          setOver(g.id);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((v) => (v === g.id ? "" : v));
        }}
        onDrop={(e) => {
          if (!ok || !drag) return;
          e.preventDefault();
          setDrop({ ...drag, to: g.id });
          stop();
        }}
        className={ok ? (over === g.id ? "bg-accent-soft outline-2 -outline-offset-2 outline-accent" : "outline-1 -outline-offset-1 outline-line-strong outline-dashed") : ""}
      >
        <div className={`flex items-center ${current ? "bg-accent-soft" : "hover:bg-raised"}`}>
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${g.name} 구성원 ${open ? "접기" : "펼치기"}`}
            disabled={q !== ""}
            onClick={() => {
              const next = new Set(closed);
              if (open) next.add(g.id);
              else next.delete(g.id);
              setClosed(next);
            }}
            className="flex h-10 w-10 shrink-0 items-center justify-center text-ink-2"
          >
            <span aria-hidden className={`inline-block transition-transform ${open ? "rotate-90" : ""}`}>
              ›
            </span>
          </button>
          <button
            type="button"
            aria-current={current ? "true" : undefined}
            onClick={() => onSelect("group", g.id)}
            className={`flex min-h-10 min-w-0 flex-1 items-center justify-between gap-3 py-1.5 pr-4 text-left text-base ${current ? "font-bold text-accent" : "font-semibold text-ink"}`}
          >
            <span className="min-w-0 truncate">{g.name}</span>
            <span className="shrink-0 text-xs font-medium text-ink-3">그룹 · {people.length}명</span>
          </button>
        </div>
        {drop?.to === g.id ? <ConfirmDrop key={`${drop.user}-${drop.from}`} drop={drop} d={d} canRemove={removable(drop)} onDone={() => setDrop(null)} /> : null}
        {open ? (
          <ul aria-label={`${g.name} 구성원`}>
            {people.filter((u) => hit(g.name) || hit(u.name)).map((u) => person(u, g.id))}
            {people.length === 0 ? <li className="py-1.5 pl-10 text-sm text-ink-3">구성원이 없습니다.</li> : null}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <input type="search" aria-label="사람이나 그룹 검색" placeholder="사람이나 그룹 검색" value={find} onChange={(e) => setFind(e.target.value)} className={FIELD} />
      {d.groups.length > 0 && d.users.some((u) => can(u.unit, "group.member.add")) ? (
        <p className="hidden text-xs text-ink-3 sm:block">사람을 끌어서 그룹에 놓으면 넣거나 옮길 수 있습니다. 그룹이나 사람을 눌러서도 할 수 있습니다.</p>
      ) : null}
      {unitRows(d.units).map(({ unit, depth }) => {
        const groups = d.groups.filter((g) => g.unit === unit.id && (hit(g.name) || (peopleIn.get(g.id) ?? []).some((u) => hit(u.name))));
        const loose = d.users.filter((u) => u.unit === unit.id && !grouped.has(u.id) && hit(u.name));
        if (q !== "" && groups.length + loose.length === 0) return null;
        return (
          <section key={unit.id} aria-label={`${unit.name} 영역`} style={{ marginLeft: Math.min(depth, 4) * 14 }} className="overflow-hidden rounded-lg border border-line bg-surface">
            <UnitTools unit={unit} />
            {groups.length > 0 ? <ul className="border-t border-line py-1">{groups.map(groupItem)}</ul> : null}
            {loose.length > 0 ? (
              <div className="border-t border-line py-1">
                <h4 className="px-4 pt-1.5 text-xs font-bold text-ink-3">그룹에 없는 사람</h4>
                <ul aria-label={`${unit.name} 영역에서 그룹에 없는 사람`}>{loose.map((u) => person(u, ""))}</ul>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** 접속 중이면 초록 점, 로그인만 유지 중이면 빈 점. 색만으로 알리지 않게 제목을 단다. */
export function PresenceDot({ user, now }: { user: AccessUser; now: number }) {
  const p = presence(user, now);
  if (p === "offline") return <span aria-hidden className="size-2 shrink-0" />;
  const label = p === "online" ? "접속 중" : "로그인 유지 중";
  return (
    <span role="img" aria-label={label} title={label} className={`size-2 shrink-0 rounded-full ${p === "online" ? "bg-st-healthy" : "border border-ink-3"}`} />
  );
}
