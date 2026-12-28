<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

// Audience des sites suivis par Umami (relayée en lecture seule par le nginx de l'image).
const props = defineProps({
  apiPath: { type: String, default: '/umami/api' },
  dashboardUrl: { type: String, default: '' },
  refreshSeconds: { type: Number, default: 300 },
  // Ids Umami à afficher, dans cet ordre ; tous les sites si vide
  websites: { type: Array, default: null },
})

const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const PERIODS = [
  { key: '24h', label: '24 h', span: DAY, unit: 'hour', step: HOUR },
  { key: '7d', label: '7 jours', span: 7 * DAY, unit: 'day', step: DAY },
  { key: '30d', label: '30 jours', span: 30 * DAY, unit: 'day', step: DAY },
]
const PERIOD_STORAGE_KEY = 'home-links-umami-period'

function storedPeriod() {
  try {
    return localStorage.getItem(PERIOD_STORAGE_KEY)
  } catch {
    return null
  }
}

const periodKey = ref(PERIODS.some((p) => p.key === storedPeriod()) ? storedPeriod() : '24h')
const period = computed(() => PERIODS.find((p) => p.key === periodKey.value))
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone

const sites = ref([])
const error = ref('')
const loading = ref(true)
let timer = null

const base = () => props.apiPath.replace(/\/$/, '')

async function get(path) {
  const res = await fetch(`${base()}${path}`)
  if (res.status === 401) throw new Error('Jeton Umami refusé : vérifie UMAMI_TOKEN.')
  if (!res.ok) throw new Error(`Umami a répondu ${res.status}.`)
  return res.json()
}

// Clé d'un créneau telle qu'Umami la renvoie (« 2026-12-28 14:00:00 », heure locale)
function bucketKey(date, unit) {
  const pad = (n) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return unit === 'hour' ? `${day} ${pad(date.getHours())}:00:00` : `${day} 00:00:00`
}

// Umami ne renvoie que les créneaux non vides : on complète avec des zéros pour la courbe
function fillSeries(points, startAt, endAt, { unit, step }) {
  const byKey = new Map(points.map((p) => [p.x, p.y]))
  const cursor = new Date(startAt)
  if (unit === 'hour') cursor.setMinutes(0, 0, 0)
  else cursor.setHours(0, 0, 0, 0)
  const values = []
  for (; cursor.getTime() <= endAt; cursor.setTime(cursor.getTime() + step)) {
    values.push(byKey.get(bucketKey(cursor, unit)) ?? 0)
    // Les jours ne font pas toujours 24 h (changement d'heure) : on se recale à minuit
    if (unit === 'day') cursor.setHours(0, 0, 0, 0)
  }
  return values
}

async function loadSite(website, { startAt, endAt }) {
  const range = `startAt=${startAt}&endAt=${endAt}`
  const p = period.value
  const [stats, active, pageviews, pages] = await Promise.all([
    get(`/websites/${website.id}/stats?${range}`),
    get(`/websites/${website.id}/active`),
    get(`/websites/${website.id}/pageviews?${range}&unit=${p.unit}&timezone=${encodeURIComponent(timezone)}`),
    get(`/websites/${website.id}/metrics?type=path&${range}&limit=1`),
  ])
  return {
    id: website.id,
    name: website.name,
    domain: website.domain,
    active: active.visitors ?? 0,
    visitors: stats.visitors ?? 0,
    previousVisitors: stats.comparison?.visitors ?? null,
    pageviews: stats.pageviews ?? 0,
    visits: stats.visits ?? 0,
    totaltime: stats.totaltime ?? 0,
    topPage: pages[0] ?? null,
    spark: fillSeries(pageviews.sessions ?? [], startAt, endAt, p),
  }
}

async function refresh() {
  if (document.hidden) return
  loading.value = true
  try {
    const endAt = Date.now()
    const startAt = endAt - period.value.span
    const { data } = await get('/websites?pageSize=100')
    const wanted = props.websites?.length
      ? props.websites.map((id) => data.find((w) => w.id === id)).filter(Boolean)
      : data
    const loaded = await Promise.all(wanted.map((w) => loadSite(w, { startAt, endAt })))
    sites.value = props.websites?.length ? loaded : loaded.sort((a, b) => b.visitors - a.visitors)
    error.value = ''
  } catch (err) {
    console.error('Umami injoignable', err)
    error.value = err instanceof TypeError ? 'Umami injoignable.' : err.message
  } finally {
    loading.value = false
  }
}

function selectPeriod(key) {
  periodKey.value = key
  try {
    localStorage.setItem(PERIOD_STORAGE_KEY, key)
  } catch {
    // Stockage indisponible : la période revient à 24 h au prochain chargement
  }
  refresh()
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

const numberFormat = new Intl.NumberFormat('fr-FR')
const count = (n) => numberFormat.format(n)

function delta(site) {
  const prev = site.previousVisitors
  if (prev == null) return null
  if (prev === 0) return site.visitors ? { label: 'nouveau', trend: 'up' } : null
  const change = Math.round(((site.visitors - prev) / prev) * 100)
  if (change === 0) return { label: '=', trend: 'flat' }
  return { label: `${change > 0 ? '+' : ''}${change} %`, trend: change > 0 ? 'up' : 'down' }
}

function avgVisit(site) {
  if (!site.visits || !site.totaltime) return '—'
  const seconds = Math.round(site.totaltime / site.visits)
  return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')}` : `${seconds} s`
}

const totals = computed(() => ({
  active: sites.value.reduce((sum, s) => sum + s.active, 0),
  visitors: sites.value.reduce((sum, s) => sum + s.visitors, 0),
}))

// Polyline SVG sur 100×24, mise à l'échelle sur le maximum de la série
function sparkPoints(values) {
  if (!values || values.length < 2) return ''
  const max = Math.max(...values, 1)
  return values
    .map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(23 - (v / max) * 21).toFixed(1)}`)
    .join(' ')
}

function siteUrl(site) {
  return props.dashboardUrl ? `${props.dashboardUrl.replace(/\/$/, '')}/websites/${site.id}` : null
}
</script>

<template>
  <section class="audience" aria-labelledby="audience-title">
    <div class="audience-head">
      <div>
        <h2 id="audience-title" class="audience-title">Audience</h2>
        <p class="audience-summary">
          <template v-if="error">Hors ligne</template>
          <template v-else-if="loading && !sites.length">Lecture…</template>
          <template v-else>
            {{ count(totals.active) }} en ligne, {{ count(totals.visitors) }} visiteur{{ totals.visitors > 1 ? 's' : '' }}
            sur {{ period.label }}
          </template>
        </p>
      </div>
      <div class="audience-meta">
        <div class="tabs" role="tablist" aria-label="Période">
          <button
            v-for="p in PERIODS"
            :key="p.key"
            type="button"
            role="tab"
            class="tab"
            :aria-selected="periodKey === p.key"
            @click="selectPeriod(p.key)"
          >
            {{ p.label }}
          </button>
        </div>
        <button type="button" class="btn-ghost" :disabled="loading" @click="refresh">Actualiser</button>
        <a v-if="dashboardUrl" :href="dashboardUrl" target="_blank" rel="noopener noreferrer" class="btn-ghost">Umami ↗</a>
      </div>
    </div>

    <p v-if="error" class="audience-error">{{ error }}</p>
    <p v-else-if="!loading && !sites.length" class="audience-empty">Aucun site suivi dans Umami.</p>

    <div v-else class="sites" :class="{ 'sites--loading': loading }">
      <div class="site site--head" aria-hidden="true">
        <span>Site</span>
        <span class="num">En ligne</span>
        <span class="num">Visiteurs</span>
        <span class="num">Vues</span>
        <span class="num">Visite moy.</span>
        <span>Tendance</span>
        <span>Page la plus vue</span>
      </div>
      <component
        :is="siteUrl(site) ? 'a' : 'div'"
        v-for="site in sites"
        :key="site.id"
        class="site"
        :href="siteUrl(site)"
        :target="siteUrl(site) ? '_blank' : undefined"
        :rel="siteUrl(site) ? 'noopener noreferrer' : undefined"
      >
        <span class="site-name">
          <strong>{{ site.name }}</strong>
          <span v-if="site.domain && site.domain !== site.name" class="site-domain">{{ site.domain }}</span>
        </span>
        <span class="num" data-label="En ligne">
          <span><span class="live" :class="{ 'live--on': site.active }" aria-hidden="true"></span>{{ count(site.active) }}</span>
        </span>
        <span class="num" data-label="Visiteurs">
          <strong>{{ count(site.visitors) }}</strong>
          <span v-if="delta(site)" class="delta" :class="`delta--${delta(site).trend}`">{{ delta(site).label }}</span>
        </span>
        <span class="num" data-label="Vues">{{ count(site.pageviews) }}</span>
        <span class="num" data-label="Visite moy.">{{ avgVisit(site) }}</span>
        <svg class="spark" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" :aria-label="`Visiteurs de ${site.name} sur ${period.label}`">
          <polyline :points="sparkPoints(site.spark)" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
        </svg>
        <span class="top-page" data-label="Page la plus vue" :title="site.topPage?.x">
          <template v-if="site.topPage">{{ site.topPage.x }} <span class="dim">({{ count(site.topPage.y) }})</span></template>
          <template v-else>—</template>
        </span>
      </component>
    </div>
  </section>
</template>

<style scoped>
.audience {
  margin-bottom: 2rem;
  padding: 1rem 1.1rem 0.6rem;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
}

.audience-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem 1rem;
  margin-bottom: 0.6rem;
}

.audience-title {
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 700;
  margin: 0;
}

.audience-summary {
  margin: 0.15rem 0 0;
  font-size: 0.85rem;
  color: var(--dim);
}

.audience-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.6rem;
}

.audience-error,
.audience-empty {
  margin: 0 0 0.5rem;
  font-size: 0.85rem;
}

.audience-error {
  color: var(--danger);
}

.audience-empty {
  color: var(--dim);
}

/* Une ligne par site : grille partagée entre l'en-tête et les lignes */
.site {
  display: grid;
  grid-template-columns: minmax(140px, 1.4fr) 70px 110px 70px 90px minmax(90px, 1fr) minmax(120px, 1.2fr);
  align-items: center;
  gap: 0.9rem;
  padding: 0.6rem 0.4rem;
  border-top: 1px solid var(--line);
  border-radius: 6px;
  font-size: 0.88rem;
  transition: background 0.12s ease;
}

a.site:hover,
a.site:focus-visible {
  background: var(--surface-2);
  outline: none;
}

a.site:focus-visible {
  box-shadow: inset 0 0 0 2px var(--signal);
}

.site--head {
  border-top: none;
  padding-top: 0.2rem;
  padding-bottom: 0.4rem;
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--dim);
}

.sites--loading {
  opacity: 0.6;
  transition: opacity 0.15s ease;
}

.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.site-name {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.site-name strong,
.site-domain,
.top-page {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.site-name strong {
  font-weight: 600;
}

.site-domain {
  font-size: 0.76rem;
  color: var(--dim);
}

.live {
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  margin-right: 0.3rem;
  border-radius: 50%;
  background: var(--line);
  vertical-align: 1px;
}

.live--on {
  background: #5fcf8a;
  box-shadow: 0 0 0 3px color-mix(in srgb, #5fcf8a 22%, transparent);
}

.delta {
  display: inline-block;
  margin-left: 0.35rem;
  font-size: 0.74rem;
  font-weight: 600;
}

.delta--up {
  color: #5fcf8a;
}

.delta--down {
  color: var(--danger);
}

.delta--flat {
  color: var(--dim);
}

.spark {
  width: 100%;
  height: 24px;
  color: var(--signal);
}

.top-page {
  font-size: 0.82rem;
}

.dim {
  color: var(--dim);
}

.tabs {
  display: flex;
  gap: 0.25rem;
  padding: 0.2rem;
  border-radius: 9px;
  background: var(--bg);
  border: 1px solid var(--line);
}

.tab {
  padding: 0.25rem 0.65rem;
  border: none;
  border-radius: 7px;
  background: none;
  color: var(--dim);
  font: inherit;
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
}

.tab[aria-selected='true'] {
  background: var(--surface-2);
  color: var(--text);
}

.tab:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 1px;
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

/* Petit écran : chaque site devient une carte compacte, chiffres étiquetés */
@media (max-width: 760px) {
  .site--head {
    display: none;
  }

  .site {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.5rem 0.75rem;
  }

  .site-name,
  .spark,
  .top-page {
    grid-column: 1 / -1;
  }

  .num {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    text-align: left;
  }

  .num::before,
  .top-page::before {
    content: attr(data-label);
    font-size: 0.7rem;
    font-weight: 600;
    color: var(--dim);
  }

  .top-page::before {
    margin-right: 0.4rem;
  }

  .delta {
    margin-left: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .site,
  .sites--loading {
    transition: none;
  }
}
</style>
