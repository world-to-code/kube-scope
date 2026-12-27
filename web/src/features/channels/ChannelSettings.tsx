import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { api } from "../../api/client";
import { channelHooksQuery } from "../../api/queries";
import type {
  Channel,
  ChannelHook,
  ChannelMatcher,
  ChannelRoute,
} from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { useNow } from "../../lib/clock";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { useDebouncedCallback } from "../../lib/hooks";
import { channelRights } from "../../lib/access";
import { BUTTON, Confirm, FIELD, Failure, PRIMARY } from "../access/parts";

/** 공용 입력 칸에서 w-full 을 뺀 것. 둘 다 두면 w-full 이 이긴다. */
const sized = (w: string) => FIELD.replace("w-full", w);

const UNSORTED = "unsorted";
const DAYS = [30, 90, 180, 365] as const;
const OPS: ChannelMatcher["op"][] = ["=", "!=", "=~", "!~"];
const SOURCE_TEXT: Record<ChannelRoute["source"], string> = {
  any: "모든 알림 (Alertmanager·챗봇)",
  alertmanager: "Alertmanager 알림만",
  chatops: "챗봇 글만",
  siem: "보안 관제 경보만",
};
const OP_TEXT: Record<ChannelMatcher["op"], string> = {
  "=": "= 같음",
  "!=": "!= 다름",
  "=~": "=~ 정규식에 맞음",
  "!~": "!~ 정규식에 안 맞음",
};
/** 자주 쓰는 라벨 이름 (직접 써도 된다) */
const LABELS = [
  "namespace",
  "alertname",
  "severity",
  "category",
  "pod",
  "deployment",
  "service",
  "job",
  "node",
];

/** 받는 토큰이 곧 만료된다고 볼 때 (14일) */
const SOON_MS = 14 * 86_400_000;

export function ChannelSettings({ channel }: { channel: Channel }) {
  if (channel.id === UNSORTED) {
    return (
      <>
        <p className="text-sm text-ink-2">
          아래 토큰으로 들어온 글은 채널마다의 연결 조건으로 나뉘고, 어느
          조건에도 맞지 않으면 이곳에 모입니다. Alertmanager 에는 보통 이 토큰
          하나를 줍니다.
        </p>
        <Hooks channel="" />
      </>
    );
  }
  return <SettingsTabs channel={channel} />;
}

type SettingsView = "general" | "hooks" | "delete";
const VIEWS: { key: SettingsView; label: string }[] = [
  { key: "general", label: "이름과 연결 조건" },
  { key: "hooks", label: "받는 토큰" },
  { key: "delete", label: "지우기" },
];

/** 채널 설정 탭 셋. 고른 탭은 주소의 view 에 남는다 (예전 링크의 focus=hooks 도 받는 토큰으로). */
function SettingsTabs({ channel }: { channel: Channel }) {
  const rights = channelRights(channel);
  const views = VIEWS.filter((v) => ({ general: rights.edit, hooks: rights.hook, delete: rights.remove })[v.key]);
  const [params, setParams] = useSearchParams();
  const asked = params.get("view") ?? (params.get("focus") === "hooks" ? "hooks" : "general");
  const view: SettingsView = views.find((v) => v.key === asked)?.key ?? views[0]?.key ?? "general";
  const go = (v: SettingsView) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete("focus");
        if (v === "general") n.delete("view");
        else n.set("view", v);
        return n;
      },
      { replace: true },
    );
  return (
    <>
      <div role="tablist" aria-label="채널 설정" className="flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
        {views.map((v) => (
          <button
            key={v.key}
            type="button"
            role="tab"
            aria-selected={view === v.key}
            onClick={() => go(v.key)}
            className={`-mb-px inline-flex h-11 shrink-0 items-center border-b-2 px-3 text-sm font-semibold ${view === v.key ? "border-ink font-bold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={VIEWS.find((v) => v.key === view)?.label} className="flex flex-col gap-5">
        {view === "general" ? (
          <General channel={channel} />
        ) : view === "hooks" ? (
          <Hooks channel={channel.id} />
        ) : (
          <section className="rounded-lg border border-line bg-surface px-5 py-4">
            <h2 className="mb-2 text-base font-bold text-ink">채널 지우기</h2>
            <DeleteChannel channel={channel} />
          </section>
        )}
      </div>
    </>
  );
}

function DeleteChannel({ channel }: { channel: Channel }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  return (
    <Confirm
      label="지우기"
      name={channel.name}
      warning="채널의 기록, 연결 조건, 이 채널의 받는 토큰이 모두 사라집니다."
      run={async () => {
        await api.deleteChannel(channel.id);
        await client.invalidateQueries({ queryKey: ["channels"] });
        void navigate("/channels");
      }}
    />
  );
}

function General({ channel }: { channel: Channel }) {
  const [name, setName] = useState(channel.name);
  const [description, setDescription] = useState(channel.description);
  const [routes, setRoutes] = useState<ChannelRoute[]>(channel.routes ?? []);
  const [saved, setSaved] = useState(false);
  const change = useChange();
  const client = useQueryClient();
  const setRoute = (i: number, r: ChannelRoute) =>
    setRoutes(routes.map((x, j) => (j === i ? r : x)));
  return (
    <section
      className="rounded-lg border border-line bg-surface"
      aria-labelledby="general-title"
    >
      <h2
        id="general-title"
        className="border-b border-line px-5 py-3 text-base font-bold text-ink"
      >
        이름과 연결 조건
      </h2>
      <form
        className="flex flex-col gap-4 px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(false);
          change.mutate(async () => {
            await api.updateChannel(channel.id, {
              name: name.trim(),
              description: description.trim(),
              routes,
            });
            await client.invalidateQueries({ queryKey: ["channels"] });
            setSaved(true);
          });
        }}
      >
        <div className="flex flex-wrap gap-3">
          <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm text-ink-2">
            이름
            <input
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              className={FIELD}
            />
          </label>
          <label className="flex min-w-[240px] flex-[2] flex-col gap-1 text-sm text-ink-2">
            설명
            <input
              value={description}
              maxLength={300}
              onChange={(e) => setDescription(e.target.value)}
              className={FIELD}
            />
          </label>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-bold text-ink">연결 조건</p>
          <p className="text-sm text-ink-2">
            조건 하나 안의 라벨이 모두 맞으면 이 채널로 옵니다. 조건이 여러 개면
            하나만 맞아도 됩니다. 알림 하나가 여러 채널에 갈 수 있습니다.{" "}
            <code className="font-mono text-xs">=~</code> 는 값 전체가 정규식에
            맞아야 합니다 (예:{" "}
            <code className="font-mono text-xs">critical|warning</code>).
          </p>
          <datalist id="channel-label-names">
            {LABELS.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
          {routes.length === 0 ? (
            <p className="text-sm text-ink-3">
              조건이 없습니다. 이 채널에 묶인 받는 토큰으로 들어온 글만 옵니다.
            </p>
          ) : null}
          {routes.map((r, i) => (
            <fieldset
              key={i}
              className="flex flex-col gap-2 rounded-md border border-line p-3"
            >
              <legend className="px-1 text-sm font-bold text-ink-2">{`조건 ${i + 1}`}</legend>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-ink-2">받을 것</span>
                <select
                  aria-label={`조건 ${i + 1} 출처`}
                  value={r.source}
                  onChange={(e) =>
                    setRoute(i, {
                      ...r,
                      source: e.target.value as ChannelRoute["source"],
                    })
                  }
                  className={`${sized("w-auto")}`}
                >
                  {(Object.keys(SOURCE_TEXT) as ChannelRoute["source"][]).map(
                    (s) => (
                      <option key={s} value={s}>
                        {SOURCE_TEXT[s]}
                      </option>
                    ),
                  )}
                </select>
                <button
                  type="button"
                  className={`${BUTTON} ml-auto`}
                  onClick={() => setRoutes(routes.filter((_, j) => j !== i))}
                >
                  조건 빼기
                </button>
              </div>
              {r.matchers.map((m, k) => {
                const setM = (v: ChannelMatcher) =>
                  setRoute(i, {
                    ...r,
                    matchers: r.matchers.map((x, j) => (j === k ? v : x)),
                  });
                const at = `조건 ${i + 1} 라벨 ${k + 1}`;
                return (
                  <div key={k} className="flex flex-wrap items-center gap-2">
                    <input
                      aria-label={`${at} 이름`}
                      value={m.label}
                      placeholder="namespace"
                      onChange={(e) => setM({ ...m, label: e.target.value })}
                      list="channel-label-names"
                      className={`${sized("w-44")} font-mono`}
                    />
                    <select
                      aria-label={`${at} 비교`}
                      value={m.op}
                      onChange={(e) =>
                        setM({
                          ...m,
                          op: e.target.value as ChannelMatcher["op"],
                        })
                      }
                      className={sized("w-48")}
                    >
                      {OPS.map((o) => (
                        <option key={o} value={o}>
                          {OP_TEXT[o]}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`${at} 값`}
                      value={m.value}
                      placeholder="demo"
                      onChange={(e) => setM({ ...m, value: e.target.value })}
                      className={`${sized("min-w-40")} flex-1 font-mono`}
                    />
                    <button
                      type="button"
                      aria-label={`${at} 빼기`}
                      className={BUTTON}
                      disabled={r.matchers.length === 1}
                      onClick={() =>
                        setRoute(i, {
                          ...r,
                          matchers: r.matchers.filter((_, j) => j !== k),
                        })
                      }
                    >
                      빼기
                    </button>
                  </div>
                );
              })}
              <div>
                <button
                  type="button"
                  className={BUTTON}
                  onClick={() =>
                    setRoute(i, {
                      ...r,
                      matchers: [
                        ...r.matchers,
                        { label: "", op: "=", value: "" },
                      ],
                    })
                  }
                >
                  라벨 더하기
                </button>
              </div>
            </fieldset>
          ))}
          <div>
            <button
              type="button"
              className={BUTTON}
              onClick={() =>
                setRoutes([
                  ...routes,
                  {
                    source: "any",
                    matchers: [{ label: "namespace", op: "=", value: "" }],
                  },
                ])
              }
            >
              조건 더하기
            </button>
          </div>
          <RoutePreviewLine channel={channel.id} routes={routes} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={!name.trim() || change.isPending}
            className={PRIMARY}
          >
            저장
          </button>
          {saved && !change.isPending ? (
            <p role="status" className="text-sm text-st-healthy">
              저장했습니다. 새로 들어오는 글부터 적용됩니다.
            </p>
          ) : null}
          <Failure error={change.error} />
        </div>
      </form>
    </section>
  );
}

/** 저장 전에 조건을 지난 7일의 글에 대어 본다. 입력이 멈춘 뒤 0.5초에 묻는다. */
function RoutePreviewLine({ channel, routes }: { channel: string; routes: ChannelRoute[] }) {
  const ready = routes.length > 0 && routes.every((r) => r.matchers.every((m) => m.label.trim() !== ""));
  const key = JSON.stringify(routes);
  const [asked, setAsked] = useState(key);
  const settle = useDebouncedCallback((k: string) => setAsked(k), 500);
  useEffect(() => settle(key), [key, settle]);
  const q = useQuery({
    queryKey: ["routePreview", channel, asked],
    queryFn: () => api.previewRoutes(channel, JSON.parse(asked) as ChannelRoute[]),
    enabled: ready && asked === key,
    staleTime: 60_000,
    retry: false,
  });
  if (!ready) return null;
  let text = "지난 7일 글에 대어 보는 중…";
  if (q.isError) text = "조건을 확인하세요 (정규식이나 라벨 이름이 맞지 않습니다).";
  else if (q.data) {
    const d = q.data;
    text = `지난 7일이면: 알림 ${d.total}건 가운데 ${d.match}건이 이 채널로 옵니다`;
    if (d.unsorted > 0) text += ` · 그중 ${d.unsorted}건은 지금 기타 알림에 있습니다`;
    if (d.partial) text += " (최근 2만 건만 셈)";
  }
  return (
    <p role="status" aria-label="지난 7일이면" className={`rounded-md bg-raised px-3 py-2 text-sm ${q.isError ? "text-st-error" : "text-ink-2"}`}>
      {text}
    </p>
  );
}

/** 받는 토큰. channel 이 비면 연결 조건으로 나누는 토큰 (최고 관리자). */
function Hooks({ channel }: { channel: string }) {
  const now = useNow();
  const list = useQuery(channelHooksQuery(channel));
  const client = useQueryClient();
  const change = useChange();
  const [label, setLabel] = useState("");
  const [days, setDays] = useState<number>(180);
  const [made, setMade] = useState<{ token: string; info: ChannelHook } | null>(
    null,
  );
  const items = list.data?.items ?? [];
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["channels", "hooks", channel] });
  const [params] = useSearchParams();
  const focus = params.get("focus") === "hooks";
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) box.current?.scrollIntoView({ block: "start" });
  }, [focus]);
  return (
    <section
      ref={box}
      className="rounded-lg border border-line bg-surface"
      aria-labelledby="hooks-title"
    >
      <h2
        id="hooks-title"
        className="border-b border-line px-5 py-3 text-base font-bold text-ink"
      >{`받는 토큰 ${items.length}개`}</h2>
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-sm text-ink-2">
          Alertmanager 나 챗봇이 클러스터 안에서{" "}
          <code className="font-mono text-xs">
            http://backend.&lt;네임스페이스&gt;.svc:8080/hooks/alertmanager
          </code>{" "}
          (챗봇은 <code className="font-mono text-xs">/hooks/messages</code>) 로
          글을 넣을 때 씁니다.
          {channel
            ? " 이 토큰으로 들어온 글은 연결 조건과 관계없이 이 채널에만 들어갑니다."
            : ""}{" "}
          토큰은 글을 넣기만 하고, 사람의 권한은 없습니다.
        </p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate(async () => {
              setMade(await api.createChannelHook(channel, label.trim(), days));
              setLabel("");
              await refresh();
            });
          }}
        >
          <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm text-ink-2">
            이름 (어디서 쓰는지)
            <input
              value={label}
              maxLength={64}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="예: alertmanager"
              className={FIELD}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            유효 기간
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className={`${sized("w-auto")}`}
            >
              {DAYS.map((d) => (
                <option key={d} value={d}>{`${d}일`}</option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={!label.trim() || change.isPending}
            className={PRIMARY}
          >
            토큰 만들기
          </button>
        </form>
        <Failure error={change.error} />
        {made ? (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-md border border-accent bg-accent-soft p-3"
          >
            <p className="text-sm font-bold text-ink">{`"${made.info.name}" 토큰입니다. 이 화면을 떠나면 다시 볼 수 없습니다.`}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 font-mono text-xs break-all">
                {made.token}
              </code>
              <CopyTextButton text={made.token} label="토큰 복사" />
              <button
                type="button"
                className={BUTTON}
                onClick={() => setMade(null)}
              >
                닫기
              </button>
            </div>
          </div>
        ) : null}
        {items.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {items.map((h) => {
              const exp = parseTime(h.expiresAt) ?? 0;
              const used = parseTime(h.lastUsedAt);
              return (
                <li
                  key={h.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                >
                  <span className="min-w-0">
                    <span className="block font-bold break-all text-ink">
                      {h.name}
                    </span>
                    <span className="block text-ink-3">
                      {/* 곧 만료(14일 안)와 아직 쓰지 않음은 호박색으로 */}
                      <span title={formatFull(exp)} className={exp < now ? "font-semibold text-st-error" : exp - now < SOON_MS ? "font-semibold text-st-degraded" : undefined}>
                        {exp < now
                          ? "만료됨"
                          : `만료 ${formatRelative(exp, now)}`}
                      </span>
                      {" · "}
                      {used === null ? (
                        <span className="font-semibold text-st-degraded">아직 쓰지 않음</span>
                      ) : (
                        <span
                          title={formatFull(used)}
                        >{`마지막 사용 ${formatRelative(used, now)}`}</span>
                      )}
                    </span>
                  </span>
                  <Confirm
                    label="지우기"
                    name={h.name}
                    warning="이 토큰으로 보내던 곳은 더 이상 글을 넣지 못합니다."
                    run={async () => {
                      await api.revokeChannelHook(h.id);
                      await refresh();
                    }}
                  />
                </li>
              );
            })}
          </ul>
        ) : list.isPending ? null : (
          <p className="text-sm text-ink-3">받는 토큰이 없습니다.</p>
        )}
      </div>
    </section>
  );
}
