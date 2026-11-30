#!/usr/bin/env node
/**
 * KubeScope mock data generator (deterministic).
 *
 * Produces a realistic, large, multi-namespace dataset:
 *   - dozens of resources per namespace (Deployment/RS/Pod/Service/Ingress/ConfigMap/Secret/PVC/StatefulSet/Node)
 *   - most resources healthy (noise), so failures are NOT trivially obvious
 *   - many concurrent incidents of DIFFERENT types, across namespaces and time
 *   - some incidents resolve, some stay open
 *
 * Everything is derived from per-resource status timelines, so events / graph /
 * snapshots / incidents are mutually consistent (same uids, same times).
 *
 * Usage:
 *   node mock/generate.mjs                 # default scale -> mock/large/
 *   node mock/generate.mjs --apps 12 --ns prod,staging,payments,data,infra
 *   node mock/generate.mjs --out mock/huge --apps 20
 */

import { writeFileSync, mkdirSync } from 'node:fs';

// ---------- args ----------
const argv = process.argv.slice(2);
const getArg = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const OUT = getArg('out', 'mock/large');
const APPS_PER_NS = parseInt(getArg('apps', '8'), 10);
const NAMESPACES = getArg('ns', 'prod,staging,payments,data,monitoring').split(',');
const SEED = parseInt(getArg('seed', '42'), 10);

// ---------- deterministic RNG (mulberry32) ----------
let _s = SEED >>> 0;
const rand = () => { _s |= 0; _s = (_s + 0x6D2B79F5) | 0; let t = Math.imul(_s ^ (_s >>> 15), 1 | _s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const chance = (p) => rand() < p;
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));

// ---------- time helpers (window: 08:30 - 10:00) ----------
const DAY = '2026-06-26';
const T0 = Date.parse(`${DAY}T08:30:00Z`);
const TEND = Date.parse(`${DAY}T10:00:00Z`);
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const at = (hh, mm, ss = 0) => Date.parse(`${DAY}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}Z`);

// ---------- collectors ----------
const resources = new Map();  // uid -> resource
const events = [];
const incidents = [];
let evtSeq = 0;

const STATUS = ['healthy', 'degraded', 'error', 'pending', 'terminating', 'gone'];

function addResource(r) {
  // statusTimeline: ordered [{ at(ms), status }]
  r.statusTimeline = [{ at: T0, status: r.initialStatus || 'healthy' }];
  resources.set(r.uid, r);
  return r;
}
function setStatus(uid, ms, status) {
  const r = resources.get(uid);
  if (r) r.statusTimeline.push({ at: ms, status });
}
function statusAt(r, ms) {
  let s = r.statusTimeline[0].status;
  for (const tr of r.statusTimeline) { if (tr.at <= ms) s = tr.status; else break; }
  return s;
}
function emit(ms, { source = 'kubernetes', type, kind, name, ns, uid, parentId = null, reason, message, severity, metadata = {} }) {
  events.push({
    id: `evt-${String(++evtSeq).padStart(5, '0')}`,
    timestamp: iso(ms), source, type,
    objectKind: kind, objectName: name, namespace: ns,
    uid, parentId, reason, message, severity, metadata,
  });
}

// ---------- cluster nodes (shared) ----------
const NODES = ['node-1', 'node-2', 'node-3', 'node-4', 'node-5'];
for (const n of NODES) addResource({ uid: n, kind: 'Node', name: n, ns: 'cluster', initialStatus: 'healthy' });

// ---------- build healthy baseline topology ----------
const APP_NAMES = ['web', 'api', 'auth', 'cart', 'checkout', 'orders', 'inventory', 'search', 'notify', 'gateway', 'billing', 'ledger', 'worker', 'scheduler', 'reporting', 'cache', 'stream', 'sync', 'export', 'admin'];

const edges = [];
const apps = [];  // {ns, name, deployUid, rsUid, podUids[], svcUid, ingUid, cmUid, secUid, pvcUid, kind}

let appIdx = 0;
for (const ns of NAMESPACES) {
  for (let a = 0; a < APPS_PER_NS; a++) {
    const name = `${APP_NAMES[appIdx % APP_NAMES.length]}${appIdx >= APP_NAMES.length ? '-' + Math.floor(appIdx / APP_NAMES.length) : ''}`;
    appIdx++;
    const isStateful = chance(0.2);
    const workloadKind = isStateful ? 'StatefulSet' : 'Deployment';
    const deployUid = `${ns}/${workloadKind}/${name}`;
    addResource({ uid: deployUid, kind: workloadKind, name, ns });

    const rsUid = `${ns}/ReplicaSet/${name}-v1`;
    if (!isStateful) { addResource({ uid: rsUid, kind: 'ReplicaSet', name: `${name}-7d9f`, ns }); edges.push({ source: deployUid, target: rsUid, type: 'owns' }); }
    const ownerUid = isStateful ? deployUid : rsUid;

    const replicas = int(2, 4);
    const podUids = [];
    for (let p = 0; p < replicas; p++) {
      const podUid = `${ns}/Pod/${name}-${p}`;
      addResource({ uid: podUid, kind: 'Pod', name: `${name}-7d9f-${String.fromCharCode(97 + p)}${int(10, 99)}`, ns });
      edges.push({ source: ownerUid, target: podUid, type: 'owns' });
      const node = pick(NODES);
      edges.push({ source: podUid, target: node, type: 'runsOn' });
      podUids.push(podUid);
    }

    // shared config
    const cmUid = `${ns}/ConfigMap/${name}-config`;
    addResource({ uid: cmUid, kind: 'ConfigMap', name: `${name}-config`, ns });
    const secUid = `${ns}/Secret/${name}-secret`;
    addResource({ uid: secUid, kind: 'Secret', name: `${name}-secret`, ns });
    for (const pu of podUids) { edges.push({ source: pu, target: cmUid, type: 'mounts' }); edges.push({ source: pu, target: secUid, type: 'mounts' }); }

    let pvcUid = null;
    if (isStateful) {
      pvcUid = `${ns}/PVC/${name}-data`;
      addResource({ uid: pvcUid, kind: 'PVC', name: `${name}-data`, ns });
      edges.push({ source: podUids[0], target: pvcUid, type: 'mounts' });
    }

    // service + ingress (most apps)
    const svcUid = `${ns}/Service/${name}`;
    addResource({ uid: svcUid, kind: 'Service', name, ns });
    for (const pu of podUids) edges.push({ source: svcUid, target: pu, type: 'selects' });
    let ingUid = null;
    if (chance(0.6)) {
      ingUid = `${ns}/Ingress/${name}`;
      addResource({ uid: ingUid, kind: 'Ingress', name, ns });
      edges.push({ source: ingUid, target: svcUid, type: 'routesTo' });
    }

    apps.push({ ns, name, kind: workloadKind, deployUid, rsUid, ownerUid, podUids, svcUid, ingUid, cmUid, secUid, pvcUid });
  }
}

// baseline lifecycle events (a few per app so timeline isn't empty pre-incident)
for (const app of apps) {
  emit(at(8, 30, int(0, 59)), { type: 'LIFECYCLE', kind: app.kind, name: app.name, ns: app.ns, uid: app.deployUid, reason: 'Available', message: `${app.kind} is healthy, ${app.podUids.length}/${app.podUids.length} replicas available`, severity: 'INFO', metadata: { replicas: app.podUids.length } });
}

// ---------- incident scenarios ----------
// Each returns by mutating events + status timelines + pushing an incident record.
function incident(rec) { incidents.push({ id: `inc-${String(incidents.length + 1).padStart(3, '0')}`, ...rec }); }

function incImagePull(app, start) {
  const newRs = `${app.ns}/ReplicaSet/${app.name}-v2`;
  addResource({ uid: newRs, kind: 'ReplicaSet', name: `${app.name}-8a2c`, ns: app.ns });
  edges.push({ source: app.deployUid, target: newRs, type: 'owns' });
  setStatus(app.deployUid, start, 'degraded');
  setStatus(newRs, start, 'pending');
  emit(start, { type: 'STATE_CHANGE', kind: app.kind, name: app.name, ns: app.ns, uid: app.deployUid, reason: 'ScalingReplicaSet', message: `Scaled up replica set ${app.name}-8a2c to ${app.podUids.length} (image ${app.name}:v2)`, severity: 'INFO', metadata: { image: `${app.name}:v2` } });
  const badPods = [];
  for (let p = 0; p < Math.min(2, app.podUids.length); p++) {
    const pu = `${app.ns}/Pod/${app.name}-v2-${p}`;
    addResource({ uid: pu, kind: 'Pod', name: `${app.name}-8a2c-${String.fromCharCode(99 + p)}${int(10, 99)}`, ns: app.ns });
    edges.push({ source: newRs, target: pu, type: 'owns' });
    edges.push({ source: pu, target: pick(NODES), type: 'runsOn' });
    badPods.push(pu);
    setStatus(pu, start + 30e3, 'pending');
    emit(start + 60e3, { type: 'LIFECYCLE', kind: 'Pod', name: app.name, ns: app.ns, uid: pu, parentId: newRs, reason: 'Pulling', message: `Pulling image "${app.name}:v2"`, severity: 'INFO', metadata: { image: `${app.name}:v2` } });
    setStatus(pu, start + 4 * 60e3, 'error');
    emit(start + 4 * 60e3, { type: 'WARNING', kind: 'Pod', name: app.name, ns: app.ns, uid: pu, parentId: newRs, reason: 'ImagePullBackOff', message: `Back-off pulling image "${app.name}:v2": manifest not found`, severity: 'ERROR', metadata: { image: `${app.name}:v2` } });
    emit(start + 5 * 60e3, { type: 'WARNING', kind: 'Pod', name: app.name, ns: app.ns, uid: pu, parentId: newRs, reason: 'CrashLoopBackOff', message: 'Back-off restarting failed container', severity: 'ERROR', metadata: { restartCount: int(3, 9) } });
  }
  setStatus(newRs, start + 4 * 60e3, 'error');
  const resolved = chance(0.5);
  if (app.ingUid) { setStatus(app.ingUid, start + 6 * 60e3, 'error'); emit(start + 6 * 60e3, { type: 'WARNING', kind: 'Ingress', name: app.name, ns: app.ns, uid: app.ingUid, reason: 'UpstreamUnavailable', message: '503 Service Unavailable: insufficient healthy upstreams', severity: 'ERROR', metadata: { statusCode: 503 } }); }
  if (resolved) {
    const r = start + 9 * 60e3;
    badPods.forEach(pu => setStatus(pu, r, 'gone'));
    setStatus(newRs, r, 'gone'); setStatus(app.deployUid, r + 60e3, 'healthy');
    if (app.ingUid) setStatus(app.ingUid, r + 30e3, 'healthy');
    emit(r, { type: 'STATE_CHANGE', kind: app.kind, name: app.name, ns: app.ns, uid: app.deployUid, reason: 'DeploymentRollback', message: `Rolled back to ${app.name}-7d9f (image ${app.name}:v1)`, severity: 'INFO', metadata: {} });
    emit(r + 60e3, { type: 'LIFECYCLE', kind: app.kind, name: app.name, ns: app.ns, uid: app.deployUid, reason: 'Available', message: 'Recovered, all replicas available', severity: 'INFO', metadata: {} });
  }
  incident({ namespace: app.ns, app: app.name, type: 'ImagePullBackOff', severity: 'ERROR', rootResource: badPods[0], startsAt: iso(start + 4 * 60e3), resolvedAt: resolved ? iso(start + 10 * 60e3) : null, summary: `${app.name}: bad image ${app.name}:v2 -> CrashLoop${app.ingUid ? ' -> Ingress 503' : ''}` });
}

function incOOM(app, start) {
  const pu = pick(app.podUids);
  let restarts = 0;
  for (let i = 0; i < int(3, 6); i++) {
    const t = start + i * 90e3;
    restarts++;
    setStatus(pu, t, i % 2 === 0 ? 'error' : 'degraded');
    emit(t, { type: 'WARNING', kind: 'Pod', name: resources.get(pu).name, ns: app.ns, uid: pu, parentId: app.ownerUid, reason: 'OOMKilled', message: `Container killed: memory limit exceeded (restart #${restarts})`, severity: 'ERROR', metadata: { restartCount: restarts, memoryLimit: '256Mi' } });
  }
  setStatus(app.deployUid, start, 'degraded');
  const resolved = chance(0.4);
  if (resolved) { const r = start + 8 * 60e3; setStatus(pu, r, 'healthy'); setStatus(app.deployUid, r, 'healthy'); emit(r, { type: 'LIFECYCLE', kind: 'Pod', name: resources.get(pu).name, ns: app.ns, uid: pu, reason: 'Running', message: 'Container stable after limit bump', severity: 'INFO', metadata: {} }); }
  incident({ namespace: app.ns, app: app.name, type: 'OOMKilled', severity: 'ERROR', rootResource: pu, startsAt: iso(start), resolvedAt: resolved ? iso(start + 8 * 60e3) : null, summary: `${app.name}: pod OOMKilled x${restarts} (256Mi limit)` });
}

function incFailedScheduling(app, start) {
  const node = pick(NODES);
  setStatus(node, start, 'degraded');
  emit(start, { type: 'WARNING', kind: 'Node', name: node, ns: 'cluster', uid: node, reason: 'MemoryPressure', message: `Node ${node} under memory pressure`, severity: 'WARN', metadata: {} });
  const pu = `${app.ns}/Pod/${app.name}-scaleup`;
  addResource({ uid: pu, kind: 'Pod', name: `${app.name}-7d9f-z${int(10, 99)}`, ns: app.ns });
  edges.push({ source: app.ownerUid, target: pu, type: 'owns' });
  setStatus(pu, start, 'pending');
  for (let i = 0; i < int(2, 4); i++) emit(start + i * 60e3, { type: 'WARNING', kind: 'Pod', name: resources.get(pu).name, ns: app.ns, uid: pu, parentId: app.ownerUid, reason: 'FailedScheduling', message: '0/5 nodes available: insufficient cpu, insufficient memory', severity: 'WARN', metadata: {} });
  setStatus(app.deployUid, start, 'degraded');
  incident({ namespace: app.ns, app: app.name, type: 'FailedScheduling', severity: 'WARN', rootResource: pu, startsAt: iso(start), resolvedAt: null, summary: `${app.name}: pod Pending — insufficient cluster cpu/memory (${node} pressure)` });
}

function incPvcPending(app, start) {
  if (!app.pvcUid) return incOOM(app, start);
  setStatus(app.pvcUid, start, 'pending');
  setStatus(app.podUids[0], start, 'pending');
  setStatus(app.deployUid, start, 'degraded');
  emit(start, { type: 'WARNING', kind: 'PVC', name: resources.get(app.pvcUid).name, ns: app.ns, uid: app.pvcUid, reason: 'ProvisioningFailed', message: 'waiting for a volume to be created (storageclass "fast" has no provisioner)', severity: 'ERROR', metadata: { storageClass: 'fast' } });
  emit(start + 60e3, { type: 'WARNING', kind: 'Pod', name: resources.get(app.podUids[0]).name, ns: app.ns, uid: app.podUids[0], parentId: app.ownerUid, reason: 'FailedMount', message: `Unable to attach or mount volumes: unbound PersistentVolumeClaim`, severity: 'ERROR', metadata: {} });
  incident({ namespace: app.ns, app: app.name, type: 'PVCPending', severity: 'ERROR', rootResource: app.pvcUid, startsAt: iso(start), resolvedAt: null, summary: `${app.name}: PVC unbound (storageclass "fast" missing provisioner) -> pod stuck` });
}

function incConfigMissing(app, start) {
  setStatus(app.cmUid, start, 'gone');
  const pu = pick(app.podUids);
  setStatus(pu, start, 'error');
  setStatus(app.deployUid, start, 'degraded');
  emit(start, { type: 'WARNING', kind: 'ConfigMap', name: resources.get(app.cmUid).name, ns: app.ns, uid: app.cmUid, reason: 'Deleted', message: `ConfigMap ${app.name}-config deleted`, severity: 'WARN', metadata: {} });
  emit(start + 30e3, { type: 'WARNING', kind: 'Pod', name: resources.get(pu).name, ns: app.ns, uid: pu, parentId: app.ownerUid, reason: 'CreateContainerConfigError', message: `configmap "${app.name}-config" not found`, severity: 'ERROR', metadata: {} });
  incident({ namespace: app.ns, app: app.name, type: 'CreateContainerConfigError', severity: 'ERROR', rootResource: app.cmUid, startsAt: iso(start), resolvedAt: null, summary: `${app.name}: ConfigMap deleted -> CreateContainerConfigError` });
}

function incReadinessFlap(app, start) {
  const pu = pick(app.podUids);
  for (let i = 0; i < int(4, 7); i++) {
    const t = start + i * 75e3;
    const bad = i % 2 === 0;
    setStatus(pu, t, bad ? 'degraded' : 'healthy');
    emit(t, { type: bad ? 'WARNING' : 'LIFECYCLE', kind: 'Pod', name: resources.get(pu).name, ns: app.ns, uid: pu, parentId: app.ownerUid, reason: bad ? 'Unhealthy' : 'Ready', message: bad ? 'Readiness probe failed: HTTP 500 from /healthz' : 'Readiness probe succeeded', severity: bad ? 'WARN' : 'INFO', metadata: {} });
  }
  setStatus(app.svcUid, start, 'degraded');
  emit(start + 30e3, { type: 'WARNING', kind: 'Service', name: app.name, ns: app.ns, uid: app.svcUid, reason: 'EndpointsFlapping', message: 'Ready endpoints flapping between 2 and 3', severity: 'WARN', metadata: {} });
  incident({ namespace: app.ns, app: app.name, type: 'ReadinessFlapping', severity: 'WARN', rootResource: pu, startsAt: iso(start), resolvedAt: null, summary: `${app.name}: readiness probe flapping (HTTP 500 /healthz) -> endpoints unstable` });
}

function incNodeNotReady(node, start) {
  setStatus(node, start, 'error');
  emit(start, { type: 'WARNING', kind: 'Node', name: node, ns: 'cluster', uid: node, reason: 'NodeNotReady', message: `Node ${node} status is now: NotReady (kubelet stopped posting status)`, severity: 'ERROR', metadata: {} });
  // evict pods running on it
  let evicted = 0;
  for (const e of edges) {
    if (e.type === 'runsOn' && e.target === node) {
      const r = resources.get(e.source);
      if (!r) continue;
      setStatus(e.source, start + 60e3, 'error');
      emit(start + 60e3, { type: 'WARNING', kind: 'Pod', name: r.name, ns: r.ns, uid: e.source, reason: 'NodeNotReady', message: `Pod evicted: node ${node} NotReady`, severity: 'ERROR', metadata: {} });
      evicted++;
    }
  }
  incident({ namespace: 'cluster', app: node, type: 'NodeNotReady', severity: 'ERROR', rootResource: node, startsAt: iso(start), resolvedAt: null, summary: `${node} NotReady -> ${evicted} pods evicted across namespaces` });
}

// ---------- assign incidents ----------
const scenarios = [incImagePull, incOOM, incFailedScheduling, incPvcPending, incConfigMissing, incReadinessFlap];
// shuffle apps deterministically and afflict ~35%
const shuffled = [...apps].sort(() => rand() - 0.5);
const afflicted = Math.max(6, Math.floor(apps.length * 0.35));
for (let i = 0; i < afflicted; i++) {
  const app = shuffled[i];
  const fn = pick(scenarios);
  const start = at(int(8, 9), int(40, 59) % 60, 0) + (chance(0.5) ? 0 : 30e3);
  fn(app, Math.min(start, TEND - 12 * 60e3));
}
// one cluster-wide node failure
incNodeNotReady(pick(NODES), at(9, 12, 0));

// ---------- derive graph (status at peak time) ----------
const PEAK = at(9, 20, 0);
const graphNodes = [...resources.values()].map(r => ({
  id: r.uid, kind: r.kind, name: r.name, namespace: r.ns, status: statusAt(r, PEAK),
})).filter(n => n.status !== 'gone');
const liveIds = new Set(graphNodes.map(n => n.id));
const graphEdges = edges.filter(e => liveIds.has(e.source) && liveIds.has(e.target));

// ---------- derive time-travel snapshots ----------
const FRAME_TIMES = [];
for (let t = T0; t <= TEND; t += 10 * 60e3) FRAME_TIMES.push(t); // every 10 min
const frames = FRAME_TIMES.map(t => {
  const nodes = {};
  let err = 0, deg = 0;
  for (const r of resources.values()) {
    const s = statusAt(r, t);
    if (s === 'gone') continue;
    nodes[r.uid] = s;
    if (s === 'error') err++; else if (s === 'degraded' || s === 'pending') deg++;
  }
  return { at: iso(t), label: `${err} error / ${deg} degraded resources`, overallStatus: err > 0 ? 'error' : deg > 0 ? 'degraded' : 'healthy', errorCount: err, degradedCount: deg, nodes };
});

// ---------- namespace summary ----------
const nsSummary = NAMESPACES.map(ns => {
  const inc = incidents.filter(i => i.namespace === ns);
  const res = [...resources.values()].filter(r => r.ns === ns);
  const open = inc.filter(i => !i.resolvedAt).length;
  return { namespace: ns, resources: res.length, incidents: inc.length, openIncidents: open, status: open > 0 ? (inc.some(i => i.severity === 'ERROR' && !i.resolvedAt) ? 'error' : 'degraded') : 'healthy' };
});

// ---------- sort + write ----------
events.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
incidents.sort((a, b) => a.startsAt.localeCompare(b.startsAt));

mkdirSync(OUT, { recursive: true });
const write = (f, o) => writeFileSync(`${OUT}/${f}`, JSON.stringify(o, null, 1));
write('events.json', events);
write('graph.json', { at: iso(PEAK), namespaces: NAMESPACES, nodes: graphNodes, edges: graphEdges });
write('snapshots.json', { window: { from: iso(T0), to: iso(TEND) }, frameMinutes: 10, frames });
write('incidents.json', incidents);
write('namespaces.json', nsSummary);

// ---------- report ----------
const byKind = {};
for (const r of resources.values()) byKind[r.kind] = (byKind[r.kind] || 0) + 1;
console.log(`KubeScope mock generated -> ${OUT}/`);
console.log(`  namespaces : ${NAMESPACES.join(', ')}`);
console.log(`  resources  : ${resources.size}  (${Object.entries(byKind).map(([k, v]) => `${k}:${v}`).join(', ')})`);
console.log(`  events     : ${events.length}`);
console.log(`  incidents  : ${incidents.length}  (open: ${incidents.filter(i => !i.resolvedAt).length})`);
console.log(`  snapshots  : ${frames.length} frames over ${iso(T0)}..${iso(TEND)}`);
console.log(`  by namespace:`);
for (const n of nsSummary) console.log(`    ${n.namespace.padEnd(12)} res:${String(n.resources).padStart(3)}  incidents:${n.incidents} (open ${n.openIncidents})  ${n.status}`);
