import {
  Boxes,
  Layers,
  Box,
  FileCog,
  KeyRound,
  Network,
  Globe,
  Server,
  Database,
  HardDrive,
  CalendarClock,
  Briefcase,
  Gauge,
  Shield,
  UserCog,
  KeySquare,
  Link2,
  Disc,
  CircleDot,
  FolderTree,
  type LucideIcon,
} from "lucide-react";
import { STATUS_COLORS, type ObjectKind, type Status } from "@/lib/kubescope-data";

export const KIND_ICONS: Record<ObjectKind, LucideIcon> = {
  Deployment: Boxes,
  ReplicaSet: Layers,
  StatefulSet: Database,
  DaemonSet: Layers,
  Pod: Box,
  Job: Briefcase,
  CronJob: CalendarClock,
  HorizontalPodAutoscaler: Gauge,
  ConfigMap: FileCog,
  Secret: KeyRound,
  Service: Network,
  Endpoints: CircleDot,
  Ingress: Globe,
  NetworkPolicy: Shield,
  ServiceAccount: UserCog,
  Role: KeySquare,
  RoleBinding: Link2,
  PVC: HardDrive,
  PersistentVolume: Disc,
  StorageClass: Disc,
  Namespace: FolderTree,
  Node: Server,
};

export function KindIcon({
  kind,
  className,
  style,
}: {
  kind: ObjectKind;
  className?: string;
  style?: React.CSSProperties;
}) {
  const Icon = KIND_ICONS[kind] ?? Box;
  return <Icon className={className} style={style} />;
}

export function StatusDot({ status, size = 8 }: { status: Status; size?: number }) {
  const faded = status === "gone";
  return (
    <span
      title={status}
      style={{
        display: "inline-block",
        width: size,
        height: size,
        borderRadius: 999,
        backgroundColor: STATUS_COLORS[status],
        opacity: faded ? 0.4 : 1,
        boxShadow: faded ? "none" : `0 0 6px var(--ks-status-${status}-glow)`,
        flexShrink: 0,
      }}
    />
  );
}

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 ks-text-label font-medium uppercase tracking-wide"
      style={{
        color: STATUS_COLORS[status],
        backgroundColor: `var(--ks-status-${status}-bg)`,
        border: `1px solid var(--ks-status-${status}-ring)`,
      }}
    >
      <StatusDot status={status} size={7} />
      {status}
    </span>
  );
}
