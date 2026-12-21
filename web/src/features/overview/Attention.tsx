import type { ReactNode } from "react";
import { Link, type To } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { fixesQuery, quarantineQuery } from "../../api/queries";
import { ChevronRightIcon, PullRequestIcon, ShieldIcon } from "../../components/icons";
import { CLUSTER_NAMESPACE_PARAM } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { HUMAN_TURN } from "../fixes/fixFlow";

function Tile({ label, icon, tone, title, detail, to }: { label: string; icon: ReactNode; tone: string; title: string; detail: string; to: To }) {
  return (
    <section aria-label={label} className="min-w-0 flex-1 basis-80">
      <Link to={to} className="group flex h-full min-w-0 items-center gap-3 rounded-xl border border-line bg-surface shadow-card px-4 py-3 hover:border-accent">
        <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${tone}`}>{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-bold text-ink">{title}</span>
          <span className="truncate text-xs text-ink-2" title={detail}>
            {detail}
          </span>
        </span>
        <ChevronRightIcon width={16} height={16} className="shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-accent" />
      </Link>
    </section>
  );
}

/** 사람이 손대야 하는 것: 격리된 채 남은 파드, 정할 차례인 수정안. 없으면 자리를 차지하지 않는다. */
export function Attention() {
  const [url] = useUrlState();
  const namespace = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
  const held = (useQuery(quarantineQuery(url.namespace, url.at)).data?.items ?? []).filter((q) => q.state === "held");
  const fixesOn = useFixesVisible() && url.at === null;
  const fixes = useQuery({ ...fixesQuery(true, namespace), enabled: fixesOn }).data?.items ?? [];
  const turn = fixesOn ? fixes.filter((f) => HUMAN_TURN.has(f.state)) : [];
  if (held.length === 0 && turn.length === 0) return null;
  const jail = new URLSearchParams(carrySearch(url));
  jail.set("view", "quarantine");
  const mine = new URLSearchParams({ view: "turn", ...(namespace ? { namespace } : {}) });
  const size = { width: 18, height: 18 };
  return (
    <div className="flex flex-wrap gap-4">
      {held.length > 0 ? (
        <Tile
          label="격리된 파드"
          icon={<ShieldIcon {...size} />}
          tone="bg-st-error-soft text-st-error"
          title={`격리된 파드 ${held.length}개`}
          detail={held.map((q) => `${q.pod.namespace}/${q.pod.name}${q.reason ? ` · ${q.reason}` : ""}`).join(", ")}
          to={{ pathname: "/security", search: `?${jail.toString()}` }}
        />
      ) : null}
      {turn.length > 0 ? (
        <Tile
          label="정할 수정안"
          icon={<PullRequestIcon {...size} />}
          tone="bg-st-degraded-soft text-st-degraded"
          title={`정할 수정안 ${turn.length}개`}
          detail={turn.map((f) => f.title || f.id.slice(0, 8)).join(", ")}
          to={{ pathname: "/fixes", search: `?${mine.toString()}` }}
        />
      ) : null}
    </div>
  );
}
