<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

// État du VPS lu dans Prometheus (relayé en lecture seule par le nginx de l'image).
const props = defineProps({
  prometheusPath: { type: String, default: '/prometheus' },
  grafanaUrl: { type: String, default: '' },
  refreshSeconds: { type: Number, default: 30 },
  // Alertes qui concernent le serveur lui-même ; les autres (applications) ne passent qu'en orange.
  infraAlerts: { type: Array, default: null },
})

// Règles des groupes node, workloads, backups et certificates de Prometheus (Gitops, monitoring-prod)
const DEFAULT_INFRA_ALERTS = [
  'NodeMemoryHigh', 'NodeDiskLow', 'TargetDown', 'PodCrashLooping', 'PodNotRunning', 'DeploymentUnavailable',
  'BackupTooOld', 'BackupNeverSucceeded', 'BackupJobFailed', 'CertificateExpiringSoon',
]
const MAX_ALERT_NAMES = 2

const ROOT_FS ='mountpoint="/",fstype!~"tmpfs|overlay"'
const NET_DEVICES = 'device!~"lo|veth.*|cni.*|flannel.*|cali.*|docker.*|br-.*|tunl.*|kube-.*"'

// Requêtes instantanées : une valeur numérique chacune (null si la métrique n'existe pas).
const QUERIES = {
  // Rapport temps inactif / temps total : juste même quand les taux sont sous-estimés (série récente)
  cpu: '1 - sum(rate(node_cpu_seconds_total{mode="idle"}[5m])) / sum(rate(node_cpu_seconds_total[5m]))',
  cores: 'count(count by (cpu) (node_cpu_seconds_total))',
  load: 'max(node_load5)',
  mem: '1 - sum(node_memory_MemAvailable_bytes) / sum(node_memory_MemTotal_bytes)',
  memTotal: 'sum(node_memory_MemTotal_bytes)',
  disk: `max(1 - node_filesystem_avail_bytes{${ROOT_FS}} / node_filesystem_size_bytes{${ROOT_FS}})`,
  diskSize: `max(node_filesystem_size_bytes{${ROOT_FS}})`,
  netIn: `sum(rate(node_network_receive_bytes_total{${NET_DEVICES}}[5m]))`,
  netOut: `sum(rate(node_network_transmit_bytes_total{${NET_DEVICES}}[5m]))`,
  uptime: 'time() - max(node_boot_time_seconds)',
  podsRunning: 'sum(kube_pod_status_phase{phase="Running"})',
  podsBad: 'sum(kube_pod_status_phase{phase=~"Pending|Failed|Unknown"})',
  deploysDown: 'count(kube_deployment_status_replicas_unavailable > 0) or vector(0)',
  targetsUp: 'sum(up)',
  targets: 'count(up)',
  certDays: 'min(certmanager_certificate_expiration_timestamp_seconds - time()) / 86400',
}

// Mini-graphes sur 6 h
const RANGE_QUERIES = { cpu: QUERIES.cpu, mem: QUERIES.mem }
const RANGE_SECONDS = 6 * 3600
const RANGE_STEP = 300

const values = ref({})
const series = ref({})
const alerts = ref(null)
const error = ref('')
const loading = ref(true)
const updatedAt = ref(null)
let timer = null

const base = () => `${props.prometheusPath.replace(/\/$/, '')}/api/v1`

async function instant(query) {
  const res = await fetch(`${base()}/query?query=${encodeURIComponent(query)}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json()
  const value = body.data?.result?.[0]?.value?.[1]
  const n = value === undefined ? null : Number(value)
  return Number.isFinite(n) ? n : null
}

async function range(query) {
  const end = Math.floor(Date.now() / 1000)
  const params = new URLSearchParams({ query, start: end - RANGE_SECONDS, end, step: RANGE_STEP })
  const res = await fetch(`${base()}/query_range?${params}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json()
  return (body.data?.result?.[0]?.values ?? []).map(([, v]) => Number(v)).filter(Number.isFinite)
}

// Alertes en cours, une entrée par nom (la plus grave si une règle se déclenche plusieurs fois)
async function firingAlerts() {
  const res = await fetch(`${base()}/query?query=${encodeURIComponent('ALERTS{alertstate="firing"}')}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const byName = new Map()
  for (const { metric } of (await res.json()).data?.result ?? []) {
    const critical = metric.severity === 'critical' || byName.get(metric.alertname)?.critical
    byName.set(metric.alertname, { name: metric.alertname, critical })
  }
  return [...byName.values()]
}

async function refresh() {
  if (document.hidden) return
  try {
    const entries = await Promise.all(Object.entries(QUERIES).map(async ([key, q]) => [key, await instant(q)]))
    const ranges = await Promise.all(Object.entries(RANGE_QUERIES).map(async ([key, q]) => [key, await range(q)]))
    alerts.value = await firingAlerts()
    values.value = Object.fromEntries(entries)
    series.value = Object.fromEntries(ranges)
    error.value = ''
    updatedAt.value = new Date()
  } catch (err) {
    console.error('Prometheus injoignable', err)
    error.value = 'Prometheus injoignable'
  } finally {
    loading.value = false
  }
}

function onVisibility() {
  if (!document.hidden) refresh()
}

onMounted(() => {
  refresh()
  timer = setInterval(refresh, props.refreshSeconds * 1000)
  document.addEventListener('visibilitychange', onVisibility)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisibility)
})

// ---------- Mise en forme ----------

const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)} %`)
function bytes(v, perSecond = false) {
  if (v == null) return '—'
  const units = ['o', 'Ko', 'Mo', 'Go', 'To']
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}${perSecond ? '/s' : ''}`.replace('.', ',')
}
function duration(seconds) {
  if (seconds == null) return '—'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  return d ? `${d} j ${h} h` : `${h} h ${Math.floor((seconds % 3600) / 60)} min`
}

// ok / warn / crit d'après des seuils (valeur croissante = pire, sauf `lowerIsWorse`)
function level(v, warn, crit, lowerIsWorse = false) {
  if (v == null) return 'unknown'
  if (lowerIsWorse) return v <= crit ? 'crit' : v <= warn ? 'warn' : 'ok'
  return v >= crit ? 'crit' : v >= warn ? 'warn' : 'ok'
}

// Une alerte d'infrastructure critique met le VPS en rouge ; une alerte d'application seulement en orange.
const alertsTile = computed(() => {
  const list = alerts.value
  if (list == null) return { key: 'alerts', label: 'Alertes', value: '—', detail: '', state: 'unknown' }
  if (!list.length) return { key: 'alerts', label: 'Alertes', value: 'aucune', detail: 'rien en cours', state: 'ok' }
  const infra = new Set(props.infraAlerts ?? DEFAULT_INFRA_ALERTS)
  const sorted = [...list].sort((a, b) => Number(infra.has(b.name)) - Number(infra.has(a.name)) || Number(b.critical) - Number(a.critical))
  const names = sorted.map((a) => a.name)
  const extra = names.length - MAX_ALERT_NAMES
  return {
    key: 'alerts',
    label: 'Alertes',
    value: `${list.length} en cours`,
    detail: names.slice(0, MAX_ALERT_NAMES).join(', ') + (extra > 0 ? ` +${extra}` : ''),
    title: names.join('\n'),
    state: list.some((a) => infra.has(a.name) && a.critical) ? 'crit' : 'warn',
    // Pour le résumé : « alertes appli » quand aucune ne touche le serveur
    summary: list.some((a) => infra.has(a.name)) ? 'alertes' : 'alertes applicatives',
  }
})

const tiles = computed(() => {
  const v = values.value
  const loadPerCore = v.load != null && v.cores ? v.load / v.cores : null
  const targetsDown = v.targets != null && v.targetsUp != null ? v.targets - v.targetsUp : null
  // Sans kube-state-metrics, l'état des pods est inconnu (deploysDown vaut 0 par défaut)
  const podIssues = v.podsRunning == null ? null : (v.podsBad ?? 0) + (v.deploysDown ?? 0)
  return [
    { key: 'cpu', label: 'CPU', value: pct(v.cpu), detail: v.cores ? `${v.cores} cœurs` : '', state: level(v.cpu, 0.85, 0.95), ratio: v.cpu, spark: series.value.cpu },
    { key: 'mem', label: 'Mémoire', value: pct(v.mem), detail: v.memTotal ? `sur ${bytes(v.memTotal)}` : '', state: level(v.mem, 0.85, 0.95), ratio: v.mem, spark: series.value.mem },
    { key: 'disk', label: 'Disque /', value: pct(v.disk), detail: v.diskSize ? `sur ${bytes(v.diskSize)}` : '', state: level(v.disk, 0.8, 0.9), ratio: v.disk },
    { key: 'load', label: 'Charge (5 min)', value: v.load == null ? '—' : v.load.toFixed(2).replace('.', ','), detail: loadPerCore == null ? '' : `${loadPerCore.toFixed(2).replace('.', ',')} par cœur`, state: level(loadPerCore, 1, 2) },
    { key: 'net', label: 'Réseau', value: `↓ ${bytes(v.netIn, true)}`, detail: `↑ ${bytes(v.netOut, true)}`, state: v.netIn == null ? 'unknown' : 'ok' },
    { key: 'pods', label: 'Pods', value: v.podsRunning == null ? '—' : `${v.podsRunning} actifs`, detail: podIssues == null ? '' : podIssues ? `${podIssues} en difficulté` : 'aucun en difficulté', state: podIssues == null ? 'unknown' : podIssues ? 'warn' : 'ok' },
    { key: 'targets', label: 'Cibles Prometheus', value: v.targets == null ? '—' : `${v.targetsUp}/${v.targets}`, detail: targetsDown ? `${targetsDown} injoignable${targetsDown > 1 ? 's' : ''}` : 'toutes joignables', state: targetsDown == null ? 'unknown' : targetsDown ? 'warn' : 'ok' },
    alertsTile.value,
    { key: 'certs', label: 'Certificats TLS', value: v.certDays == null ? '—' : `${Math.floor(v.certDays)} j`, detail: 'avant le premier à expirer', state: level(v.certDays, 14, 3, true) },
    { key: 'uptime', label: 'Allumé depuis', value: duration(v.uptime), detail: '', state: v.uptime == null ? 'unknown' : 'ok' },
  ]
})

const overall = computed(() => {
  if (error.value) return { state: 'crit', label: 'Prometheus injoignable' }
  if (loading.value) return { state: 'unknown', label: 'Lecture…' }
  const states = tiles.value.map((t) => t.state)
  const bad = tiles.value.filter((t) => t.state === 'crit' || t.state === 'warn').map((t) => t.summary ?? t.label.toLowerCase())
  if (states.includes('crit')) return { state: 'crit', label: `Problème : ${bad.join(', ')}` }
  if (states.includes('warn')) return { state: 'warn', label: `À surveiller : ${bad.join(', ')}` }
  return { state: 'ok', label: 'Tout va bien' }
})

// Polyline SVG normalisée 0–1 sur 100×24
function sparkPoints(values) {
  if (!values || values.length < 2) return ''
  return values
    .map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(24 - Math.min(1, Math.max(0, v)) * 22 - 1).toFixed(1)}`)
    .join(' ')
}

const updatedLabel = computed(() =>
  updatedAt.value ? updatedAt.value.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''
)
</script>

<template>
  <section class="health" :class="`health--${overall.state}`" aria-label="État du VPS">
    <div class="health-head">
      <div class="health-status">
        <span class="dot" :class="`dot--${overall.state}`" aria-hidden="true"></span>
        <div>
          <h2 class="health-title">État du VPS</h2>
          <p class="health-summary">{{ overall.label }}</p>
        </div>
      </div>
      <div class="health-meta">
        <span v-if="updatedLabel">Mis à jour à {{ updatedLabel }}</span>
        <button type="button" class="btn-ghost" :disabled="loading" @click="refresh">Actualiser</button>
        <a v-if="grafanaUrl" :href="grafanaUrl" target="_blank" rel="noopener noreferrer" class="btn-ghost">Grafana ↗</a>
      </div>
    </div>

    <div class="health-grid">
      <div v-for="tile in tiles" :key="tile.key" class="metric" :class="`metric--${tile.state}`" :title="tile.title">
        <span class="metric-label">{{ tile.label }}</span>
        <span class="metric-value">{{ tile.value }}</span>
        <span v-if="tile.detail" class="metric-detail">{{ tile.detail }}</span>
        <span v-if="tile.ratio != null" class="bar" aria-hidden="true">
          <span class="bar-fill" :style="{ width: `${Math.min(100, Math.round(tile.ratio * 100))}%` }"></span>
        </span>
        <svg v-if="tile.spark?.length > 1" class="spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
          <polyline :points="sparkPoints(tile.spark)" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
        </svg>
        <span v-if="tile.spark?.length > 1" class="spark-label">6 dernières heures</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.health {
  --state: var(--dim);
  margin-bottom: 2rem;
  padding: 1rem 1.1rem 1.1rem;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-left: 3px solid var(--state);
}

.health--ok {
  --state: #5fcf8a;
}
.health--warn {
  --state: var(--signal);
}
.health--crit {
  --state: var(--danger);
}

.health-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem 1rem;
  flex-wrap: wrap;
  margin-bottom: 0.9rem;
}

.health-status {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.dot {
  width: 0.8rem;
  height: 0.8rem;
  border-radius: 50%;
  background: var(--dim);
  flex-shrink: 0;
}
.dot--ok {
  background: #5fcf8a;
  box-shadow: 0 0 0 4px color-mix(in srgb, #5fcf8a 20%, transparent);
}
.dot--warn {
  background: var(--signal);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--signal) 22%, transparent);
}
.dot--crit {
  background: var(--danger);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--danger) 22%, transparent);
}

.health-title {
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 700;
  margin: 0;
}

.health-summary {
  margin: 0.15rem 0 0;
  font-size: 0.85rem;
  color: var(--state);
}

.health-meta {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.78rem;
  color: var(--dim);
}

.health-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 0.6rem;
}

.metric {
  --tone: var(--dim);
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.7rem 0.8rem;
  border-radius: 10px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  min-width: 0;
}

.metric--ok {
  --tone: #5fcf8a;
}
.metric--warn {
  --tone: var(--signal);
  border-color: color-mix(in srgb, var(--signal) 55%, var(--line));
}
.metric--crit {
  --tone: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 60%, var(--line));
}

.metric-label {
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--dim);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.metric-value {
  font-family: var(--font-display);
  font-size: 1.3rem;
  font-weight: 700;
  line-height: 1.15;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.metric--warn .metric-value,
.metric--crit .metric-value {
  color: var(--tone);
}

.metric-detail {
  font-size: 0.76rem;
  color: var(--dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar {
  margin-top: 0.35rem;
  height: 4px;
  border-radius: 999px;
  background: var(--line);
  overflow: hidden;
}

.bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--tone);
}

.spark {
  width: 100%;
  height: 24px;
  margin-top: 0.4rem;
  color: var(--tone);
  opacity: 0.85;
}

.spark-label {
  font-size: 0.68rem;
  color: color-mix(in srgb, var(--dim) 75%, var(--bg));
}

.btn-ghost {
  flex-shrink: 0;
  background: none;
  border: 1px solid var(--line);
  color: var(--dim);
  padding: 0.35rem 0.8rem;
  border-radius: 8px;
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
  white-space: nowrap;
}

.btn-ghost:hover:not(:disabled),
.btn-ghost:focus-visible {
  border-color: var(--signal);
  color: var(--text);
  outline: none;
}

.btn-ghost:disabled {
  opacity: 0.5;
  cursor: wait;
}
</style>
