<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import OfferAlerts from './OfferAlerts.vue'
import UmamiStats from './UmamiStats.vue'
import VpsHealth from './VpsHealth.vue'

const AUTH_STORAGE_KEY = 'home-links-unlocked'
// Signature des silences posés depuis cette page, pour ne jamais toucher aux silences créés à la main
const SILENCE_AUTHOR = 'home-links'
const SILENCE_DURATION_MS = 10 * 365 * 24 * 3600 * 1000

const title = ref('DevOps Links')
const subtitle = ref('')
const categories = ref([])
const search = ref('')
const loadError = ref(false)
const loading = ref(true)

const auth = ref(null)
const unlocked = ref(false)
const passwordInput = ref('')
const authError = ref(false)

const notifications = ref(null)
const offerAlerts = ref(null)
const health = ref(null)
const analytics = ref(null)
// alertname -> ids des silences actifs posés par home-links
const silences = ref({})
const notifLoading = ref(false)
const notifError = ref('')
const notifBusy = ref({})
// alertname des alertes qui se déclenchent en ce moment
const firing = ref(new Set())
const searchInput = ref(null)

const FEEDBACK_PREVIEW = 8
const feedback = ref(null)
const feedbackItems = ref([])
const feedbackKind = ref('suggestion')
const feedbackLoading = ref(false)
const feedbackError = ref('')
const feedbackExpanded = ref(false)

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function loadLinks() {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}links.json?t=${Date.now()}`)
    if (!res.ok) throw new Error(res.statusText)
    const data = await res.json()
    title.value = data.title ?? title.value
    subtitle.value = data.subtitle ?? ''
    categories.value = data.categories ?? []
    auth.value = data.auth?.enabled ? data.auth : null
    notifications.value = data.notifications?.enabled ? data.notifications : null
    feedback.value = data.feedback?.enabled ? data.feedback : null
    offerAlerts.value = data.offerAlerts?.enabled ? data.offerAlerts : null
    health.value = data.health?.enabled ? data.health : null
    analytics.value = data.analytics?.enabled ? data.analytics : null

    if (auth.value) {
      unlocked.value = localStorage.getItem(AUTH_STORAGE_KEY) === auth.value.passwordHash
    } else {
      unlocked.value = true
    }
  } catch (err) {
    console.error('Impossible de charger links.json', err)
    loadError.value = true
  } finally {
    loading.value = false
  }
}

function onKeydown(event) {
  const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)
  if (event.key === '/' && !typing && searchInput.value) {
    event.preventDefault()
    searchInput.value.focus()
  }
}

onMounted(() => {
  loadLinks()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function alertmanagerUrl(path) {
  const base = (notifications.value.alertmanagerPath ?? '/alertmanager').replace(/\/$/, '')
  return `${base}/api/v2${path}`
}

function isOwnSilence(silence) {
  const [matcher, ...rest] = silence.matchers ?? []
  return (
    silence.status?.state === 'active' &&
    silence.createdBy === SILENCE_AUTHOR &&
    rest.length === 0 &&
    matcher?.name === 'alertname' &&
    !matcher.isRegex &&
    matcher.isEqual !== false
  )
}

async function loadSilences() {
  notifLoading.value = true
  notifError.value = ''
  try {
    const res = await fetch(alertmanagerUrl('/silences'))
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const map = {}
    for (const silence of await res.json()) {
      if (!isOwnSilence(silence)) continue
      ;(map[silence.matchers[0].value] ??= []).push(silence.id)
    }
    silences.value = map

    const alertsRes = await fetch(alertmanagerUrl('/alerts?active=true&silenced=true'))
    if (alertsRes.ok) {
      firing.value = new Set((await alertsRes.json()).map((a) => a.labels?.alertname))
    }
  } catch (err) {
    console.error('Impossible de joindre Alertmanager', err)
    notifError.value = 'Alertmanager injoignable, impossible de lire l’état des notifications.'
  } finally {
    notifLoading.value = false
  }
}

async function toggleAlert(name) {
  notifBusy.value = { ...notifBusy.value, [name]: true }
  notifError.value = ''
  try {
    const ids = silences.value[name] ?? []
    if (ids.length) {
      for (const id of ids) {
        const res = await fetch(alertmanagerUrl(`/silence/${id}`), { method: 'DELETE' })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
      }
    } else {
      const now = Date.now()
      const res = await fetch(alertmanagerUrl('/silences'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          matchers: [{ name: 'alertname', value: name, isRegex: false, isEqual: true }],
          startsAt: new Date(now).toISOString(),
          endsAt: new Date(now + SILENCE_DURATION_MS).toISOString(),
          createdBy: SILENCE_AUTHOR,
          comment: 'Notifications Discord désactivées depuis home-links',
        }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    }
  } catch (err) {
    console.error('Impossible de modifier le silence', err)
    notifError.value = `Impossible de modifier les notifications de ${name}.`
  } finally {
    await loadSilences()
    notifBusy.value = { ...notifBusy.value, [name]: false }
  }
}

watch(unlocked, (isUnlocked) => {
  if (isUnlocked && notifications.value) loadSilences()
  if (isUnlocked && feedback.value) loadFeedback()
})

async function loadFeedback() {
  feedbackLoading.value = true
  feedbackError.value = ''
  try {
    const res = await fetch(feedback.value.path ?? '/odds/api/v1/feedback')
    if (res.status === 404) {
      throw new Error('Lecture désactivée : ADMIN_TOKEN n’est pas défini dans odds-api.')
    }
    if (res.status === 401) {
      throw new Error('Jeton refusé : ODDS_ADMIN_TOKEN de home-links ne correspond pas à ADMIN_TOKEN d’odds-api.')
    }
    if (!res.ok) throw new Error(`L’API Odds a répondu ${res.status}.`)
    feedbackItems.value = (await res.json()).items ?? []
  } catch (err) {
    console.error('Impossible de lire les retours Odds', err)
    feedbackError.value =
      err instanceof TypeError ? 'API Odds injoignable.' : err.message
  } finally {
    feedbackLoading.value = false
  }
}

const feedbackCounts = computed(() => {
  const counts = { suggestion: 0, bug: 0 }
  for (const item of feedbackItems.value) counts[item.kind] = (counts[item.kind] ?? 0) + 1
  return counts
})

const feedbackOfKind = computed(() =>
  feedbackItems.value.filter((item) => item.kind === feedbackKind.value)
)

const visibleFeedback = computed(() =>
  feedbackExpanded.value ? feedbackOfKind.value : feedbackOfKind.value.slice(0, FEEDBACK_PREVIEW)
)

function selectFeedbackKind(kind) {
  feedbackKind.value = kind
  feedbackExpanded.value = false
}

const dateFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })

function formatDate(iso) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : dateFormat.format(date)
}

function hasDetails(item) {
  return Boolean(item.handSummary || item.context || item.app?.userAgent)
}

const alertGroups = computed(() => {
  const groups = new Map()
  for (const alert of notifications.value?.alerts ?? []) {
    const group = alert.group ?? 'Autres'
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(alert)
  }
  return [...groups].map(([name, alerts]) => ({ name, alerts }))
})

const mutedCount = computed(
  () => (notifications.value?.alerts ?? []).filter((a) => silences.value[a.name]?.length).length
)

async function submitPassword() {
  authError.value = false
  const hash = await sha256Hex(passwordInput.value)

  if (hash === auth.value.passwordHash) {
    localStorage.setItem(AUTH_STORAGE_KEY, hash)
    unlocked.value = true
  } else {
    authError.value = true
  }

  passwordInput.value = ''
}

function lock() {
  localStorage.removeItem(AUTH_STORAGE_KEY)
  unlocked.value = false
}

const filteredCategories = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return categories.value

  return categories.value
    .map((cat) => ({
      ...cat,
      links: cat.links.filter((link) =>
        [link.name, link.description, link.url]
          .filter(Boolean)
          .some((field) => field.toLowerCase().includes(q))
      ),
    }))
    .filter((cat) => cat.links.length > 0)
})

const firstMatch = computed(() =>
  search.value.trim() ? filteredCategories.value[0]?.links[0] ?? null : null
)

function openFirstMatch() {
  if (firstMatch.value) window.open(firstMatch.value.url, '_blank', 'noopener')
}

function clearSearch() {
  search.value = ''
  searchInput.value?.blur()
}

watch(unlocked, async (isUnlocked) => {
  if (!isUnlocked) return
  await nextTick()
  searchInput.value?.focus()
})

const totalLinks = computed(() =>
  categories.value.reduce((sum, cat) => sum + cat.links.length, 0)
)

function hostOf(url) {
  try {
    const { host, pathname } = new URL(url)
    return pathname.length > 1 ? `${host}${pathname}` : host
  } catch {
    return url
  }
}

function monogram(name) {
  const words = name.split(/[\s-]+/).filter(Boolean)
  return words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)
}

function isImageIcon(icon) {
  return typeof icon === 'string' && /^(https?:\/\/|\/|\.\/|\.\.\/)/.test(icon)
}
</script>

<template>
  <p v-if="loading" class="boot">Chargement…</p>

  <div v-else-if="auth && !unlocked" class="lock-screen">
    <form class="lock-card" @submit.prevent="submitPassword">
      <h1 class="brand">{{ title }}</h1>
      <p class="lock-hint">Entre le mot de passe pour afficher les liens.</p>
      <input
        v-model="passwordInput"
        type="password"
        placeholder="Mot de passe"
        class="field"
        autocomplete="current-password"
        autofocus
      />
      <button type="submit" class="btn-primary">Déverrouiller</button>
      <p v-if="authError" class="error-text">Mot de passe incorrect.</p>
    </form>
  </div>

  <div v-else class="shell">
    <header class="topbar">
      <div class="brand-block">
        <h1 class="brand">{{ title }}</h1>
        <p v-if="subtitle" class="tagline">{{ subtitle }}</p>
      </div>

      <label class="search">
        <svg class="search-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path
            d="M21 21l-4.35-4.35m1.35-5.15a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
        </svg>
        <input
          ref="searchInput"
          v-model="search"
          type="search"
          placeholder="Rechercher un outil"
          aria-label="Rechercher un outil"
          @keydown.enter.prevent="openFirstMatch"
          @keydown.esc="clearSearch"
        />
        <kbd v-if="!search" class="kbd">/</kbd>
        <span v-else-if="firstMatch" class="search-hint">Entrée ouvre {{ firstMatch.name }}</span>
      </label>
    </header>

    <VpsHealth
      v-if="health"
      :prometheus-path="health.prometheusPath"
      :grafana-url="health.grafanaUrl"
      :refresh-seconds="health.refreshSeconds"
      :infra-alerts="health.infraAlerts"
    />

    <UmamiStats
      v-if="analytics"
      :api-path="analytics.apiPath"
      :dashboard-url="analytics.dashboardUrl"
      :refresh-seconds="analytics.refreshSeconds"
      :websites="analytics.websites"
    />

    <div class="layout" :class="{ 'layout--solo': !notifications }">
      <main class="links">
        <p v-if="loadError" class="notice notice--error">
          Impossible de charger <code>links.json</code>. Vérifie que le fichier existe dans
          <code>public/links.json</code>.
        </p>

        <p v-else-if="totalLinks === 0" class="notice">
          Aucun lien configuré. Ajoute des entrées dans <code>public/links.json</code>.
        </p>

        <p v-else-if="filteredCategories.length === 0" class="notice">
          Aucun outil ne correspond à « {{ search }} ». Échap pour effacer.
        </p>

        <section
          v-for="cat in filteredCategories"
          :key="cat.name"
          class="category"
          :class="{ 'category--wide': cat.links.length > 2 }"
        >
          <h2 class="category-title">
            {{ cat.name }} <span class="count">{{ cat.links.length }}</span>
          </h2>
          <div class="grid">
            <a
              v-for="link in cat.links"
              :key="link.url"
              :href="link.url"
              target="_blank"
              rel="noopener noreferrer"
              class="tile"
              :class="{ 'tile--target': link === firstMatch }"
              :style="{ '--tone': link.color || '#8f98ab' }"
            >
              <span class="mark" :class="{ 'mark--image': isImageIcon(link.icon) }">
                <img
                  v-if="isImageIcon(link.icon)"
                  :src="link.icon"
                  alt=""
                  loading="lazy"
                />
                <template v-else>{{ link.icon || monogram(link.name) }}</template>
              </span>
              <span class="tile-text">
                <span class="tile-name">{{ link.name }}</span>
                <span v-if="link.description" class="tile-desc">{{ link.description }}</span>
                <span class="tile-host">{{ hostOf(link.url) }}</span>
              </span>
            </a>
          </div>
        </section>

        <section
          v-if="feedback && !search.trim()"
          class="category category--wide feedback"
          aria-labelledby="feedback-title"
        >
          <div class="feedback-head">
            <h2 id="feedback-title" class="category-title">{{ feedback.title ?? 'Retours Odds' }}</h2>
            <div class="tabs" role="tablist">
              <button
                v-for="kind in ['suggestion', 'bug']"
                :key="kind"
                type="button"
                role="tab"
                class="tab"
                :aria-selected="feedbackKind === kind"
                @click="selectFeedbackKind(kind)"
              >
                {{ kind === 'suggestion' ? 'Suggestions' : 'Bugs' }}
                <span class="count">{{ feedbackCounts[kind] }}</span>
              </button>
            </div>
            <button
              type="button"
              class="btn-ghost"
              :disabled="feedbackLoading"
              @click="loadFeedback"
            >
              Actualiser
            </button>
          </div>

          <p v-if="feedbackError" class="error-text">{{ feedbackError }}</p>
          <p v-else-if="feedbackLoading && !feedbackItems.length" class="notice">Lecture…</p>
          <p v-else-if="!feedbackOfKind.length" class="notice">
            {{ feedbackKind === 'suggestion' ? 'Aucune suggestion reçue.' : 'Aucun bug signalé.' }}
          </p>

          <ol v-else class="feedback-list">
            <li v-for="item in visibleFeedback" :key="item.id" class="feedback-item">
              <p class="feedback-text">{{ item.text }}</p>
              <div class="feedback-meta">
                <time :datetime="item.receivedAt">{{ formatDate(item.receivedAt) }}</time>
                <span v-if="item.app?.name">{{ item.app.name }}</span>
                <span v-if="item.app?.language">{{ item.app.language }}</span>
              </div>
              <details v-if="hasDetails(item)" class="feedback-details">
                <summary>Détails</summary>
                <p v-if="item.handSummary" class="feedback-hand">{{ item.handSummary }}</p>
                <p v-if="item.app?.userAgent" class="feedback-ua">{{ item.app.userAgent }}</p>
                <pre v-if="item.context">{{ JSON.stringify(item.context, null, 2) }}</pre>
              </details>
            </li>
          </ol>

          <button
            v-if="feedbackOfKind.length > FEEDBACK_PREVIEW"
            type="button"
            class="btn-ghost feedback-more"
            @click="feedbackExpanded = !feedbackExpanded"
          >
            {{ feedbackExpanded ? 'Réduire' : `Afficher les ${feedbackOfKind.length}` }}
          </button>
        </section>
      </main>

      <aside v-if="notifications && alertGroups.length" class="alerts">
        <div class="alerts-head">
          <div>
            <h2 class="alerts-title">Alertes Discord</h2>
            <p class="alerts-status">
              <template v-if="notifLoading && !Object.keys(silences).length">Lecture…</template>
              <template v-else-if="notifError">Hors ligne</template>
              <template v-else-if="mutedCount === 0">Toutes envoyées</template>
              <template v-else>
                {{ mutedCount }} coupée{{ mutedCount > 1 ? 's' : '' }} sur
                {{ notifications.alerts.length }}
              </template>
            </p>
          </div>
          <button
            type="button"
            class="btn-ghost"
            :disabled="notifLoading"
            title="Relire l'état depuis Alertmanager"
            @click="loadSilences"
          >
            Actualiser
          </button>
        </div>

        <p v-if="notifError" class="error-text alerts-error">{{ notifError }}</p>

        <div v-for="group in alertGroups" :key="group.name" class="alert-group">
          <h3 class="alert-group-title">{{ group.name }}</h3>
          <label
            v-for="alert in group.alerts"
            :key="alert.name"
            class="alert-row"
            :class="{ 'alert-row--muted': silences[alert.name]?.length }"
          >
            <span class="alert-text">
              <span class="alert-name">
                {{ alert.name }}
                <span v-if="firing.has(alert.name)" class="firing" title="Alerte en cours">
                  en cours
                </span>
              </span>
              <span v-if="alert.description" class="alert-desc">{{ alert.description }}</span>
            </span>
            <input
              type="checkbox"
              class="switch"
              :checked="!silences[alert.name]?.length"
              :disabled="notifLoading || notifBusy[alert.name] || !!notifError"
              :aria-label="`Envoyer ${alert.name} sur Discord`"
              @change="toggleAlert(alert.name)"
            />
          </label>
        </div>
      </aside>
    </div>

    <OfferAlerts v-if="offerAlerts" :api-path="offerAlerts.apiPath" />

    <footer class="footer">
      <span>Pour ajouter un lien, modifie <code>public/links.json</code> dans le repo.</span>
      <button v-if="auth" type="button" class="btn-ghost" @click="lock">Verrouiller</button>
    </footer>
  </div>
</template>

<style scoped>
.boot {
  padding: 6rem 1rem;
  text-align: center;
  color: var(--dim);
}

/* ---------- Structure ---------- */

.shell {
  max-width: 1280px;
  margin: 0 auto;
  padding: 2.5rem 1.5rem 3rem;
}

.topbar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 1.5rem 2rem;
  flex-wrap: wrap;
  padding-bottom: 1.75rem;
  margin-bottom: 2rem;
  border-bottom: 1px solid var(--line);
}

.brand {
  font-family: var(--font-display);
  font-size: clamp(2rem, 4.5vw, 3rem);
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.03em;
  margin: 0;
  color: var(--text);
}

.tagline {
  margin: 0.6rem 0 0;
  color: var(--dim);
  font-size: 1rem;
}

.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 2.5rem;
  align-items: start;
}

.layout--solo {
  grid-template-columns: minmax(0, 1fr);
}

@media (max-width: 960px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* ---------- Recherche ---------- */

.search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 0 1 380px;
  min-width: min(100%, 260px);
}

.search-icon {
  position: absolute;
  left: 0.9rem;
  color: var(--dim);
  pointer-events: none;
}

.search input,
.field {
  width: 100%;
  padding: 0.8rem 1rem 0.8rem 2.6rem;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.search input::-webkit-search-cancel-button {
  display: none;
}

.search input::placeholder,
.field::placeholder {
  color: var(--dim);
}

.search input:focus,
.field:focus {
  border-color: var(--signal);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--signal) 22%, transparent);
}

.kbd {
  position: absolute;
  right: 0.7rem;
  min-width: 1.5rem;
  padding: 0.1rem 0.4rem;
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--dim);
  font: inherit;
  font-size: 0.8rem;
  text-align: center;
  pointer-events: none;
}

.search-hint {
  position: absolute;
  right: 0.8rem;
  max-width: 50%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 0.78rem;
  color: var(--signal);
  pointer-events: none;
}

/* ---------- Liens ---------- */

.notice {
  color: var(--dim);
  padding: 2rem 0;
}

.notice--error {
  color: var(--danger);
}

.notice code,
.footer code {
  font-size: 0.9em;
  background: var(--surface);
  padding: 0.1rem 0.35rem;
  border-radius: 5px;
  border: 1px solid var(--line);
}

/* Les petites catégories se rangent par deux, les grosses prennent toute la largeur */
.links {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr));
  gap: 2.25rem 1.5rem;
  align-items: start;
}

.links > .notice,
.category--wide {
  grid-column: 1 / -1;
}

.category:not(.category--wide) .grid {
  grid-template-columns: minmax(0, 1fr);
}

.category-title {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 700;
  margin: 0 0 0.85rem;
}

.count {
  font-family: var(--font-body);
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--dim);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 250px), 1fr));
  gap: 0.6rem;
}

.tile {
  display: flex;
  align-items: flex-start;
  gap: 0.8rem;
  padding: 0.85rem 0.95rem;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-left: 3px solid var(--tone);
  transition: background 0.12s ease, border-color 0.12s ease;
}

.tile:hover,
.tile:focus-visible {
  background: var(--surface-2);
  border-color: color-mix(in srgb, var(--tone) 60%, var(--line));
  border-left-color: var(--tone);
  outline: none;
}

.tile--target {
  border-color: var(--signal);
  border-left-color: var(--signal);
  background: var(--surface-2);
}

.mark {
  width: 2.4rem;
  height: 2.4rem;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: color-mix(in srgb, var(--tone) 22%, var(--surface));
  color: color-mix(in srgb, var(--tone) 55%, white);
  font-family: var(--font-display);
  font-weight: 800;
  font-size: 0.95rem;
  text-transform: capitalize;
}

.mark--image {
  background: #fff;
  padding: 5px;
}

.mark--image img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.tile-text {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.tile-name {
  font-weight: 600;
  font-size: 0.98rem;
  line-height: 1.25;
}

.tile-desc {
  font-size: 0.84rem;
  color: var(--dim);
  line-height: 1.35;
}

.tile-host {
  font-size: 0.76rem;
  color: color-mix(in srgb, var(--dim) 75%, var(--bg));
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* ---------- Retours Odds ---------- */

.feedback-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem 1rem;
  margin-bottom: 0.85rem;
}

.feedback-head .category-title {
  margin: 0;
}

.tabs {
  display: flex;
  gap: 0.25rem;
  padding: 0.2rem;
  border-radius: 9px;
  background: var(--surface);
  border: 1px solid var(--line);
  margin-right: auto;
}

.tab {
  display: flex;
  align-items: baseline;
  gap: 0.4rem;
  padding: 0.3rem 0.75rem;
  border: none;
  border-radius: 7px;
  background: none;
  color: var(--dim);
  font: inherit;
  font-size: 0.85rem;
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

.feedback .notice {
  padding: 0.5rem 0;
}

.feedback-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
}

.feedback-item {
  padding: 0.85rem 1rem;
}

.feedback-item + .feedback-item {
  border-top: 1px solid var(--line);
}

.feedback-text {
  margin: 0;
  max-width: 75ch;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.feedback-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.9rem;
  margin-top: 0.4rem;
  font-size: 0.78rem;
  color: var(--dim);
}

.feedback-details {
  margin-top: 0.4rem;
  font-size: 0.8rem;
  color: var(--dim);
}

.feedback-details summary {
  cursor: pointer;
  width: fit-content;
}

.feedback-details summary:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 2px;
}

.feedback-hand,
.feedback-ua {
  margin: 0.5rem 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.feedback-hand {
  color: var(--text);
}

.feedback-details pre {
  margin: 0.5rem 0 0;
  padding: 0.6rem 0.75rem;
  max-height: 260px;
  overflow: auto;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--line);
  font-size: 0.75rem;
}

.feedback-more {
  margin-top: 0.75rem;
}

/* ---------- Alertes ---------- */

.alerts {
  position: sticky;
  top: 1.5rem;
  max-height: calc(100vh - 3rem);
  overflow-y: auto;
  padding: 1.1rem 1.1rem 0.4rem;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
}

@media (max-width: 960px) {
  .alerts {
    position: static;
    max-height: none;
  }
}

.alerts-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 0.75rem;
}

.alerts-title {
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 700;
  margin: 0;
}

.alerts-status {
  margin: 0.2rem 0 0;
  font-size: 0.82rem;
  color: var(--dim);
}

.alerts-error {
  margin: 0 0 0.75rem;
}

.alert-group {
  padding: 0.6rem 0 0.2rem;
  border-top: 1px solid var(--line);
}

.alert-group-title {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--dim);
  margin: 0 0 0.2rem;
}

.alert-row {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  padding: 0.5rem 0;
  cursor: pointer;
}

.alert-text {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
  flex: 1;
}

.alert-name {
  font-size: 0.9rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.alert-desc {
  font-size: 0.8rem;
  color: var(--dim);
  line-height: 1.3;
}

.alert-row--muted .alert-name {
  color: var(--dim);
  text-decoration: line-through;
  text-decoration-color: color-mix(in srgb, var(--dim) 60%, transparent);
}

.firing {
  display: inline-block;
  margin-left: 0.35rem;
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: color-mix(in srgb, var(--danger) 18%, transparent);
  color: var(--danger);
  font-size: 0.72rem;
  font-weight: 600;
  vertical-align: 1px;
  text-decoration: none;
}

.switch {
  appearance: none;
  flex-shrink: 0;
  width: 2.3rem;
  height: 1.3rem;
  margin: 0;
  border-radius: 999px;
  background: var(--line);
  position: relative;
  cursor: pointer;
  transition: background 0.15s ease;
}

.switch::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: calc(1.3rem - 6px);
  height: calc(1.3rem - 6px);
  border-radius: 50%;
  background: var(--text);
  transition: transform 0.15s ease;
}

.switch:checked {
  background: var(--signal);
}

.switch:checked::after {
  background: var(--bg);
  transform: translateX(1rem);
}

.switch:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.switch:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 2px;
}

/* ---------- Boutons, footer ---------- */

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
  transition: border-color 0.15s ease, color 0.15s ease;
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

.btn-primary {
  width: 100%;
  padding: 0.8rem;
  border-radius: 10px;
  border: none;
  background: var(--signal);
  color: var(--bg);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}

.btn-primary:hover {
  filter: brightness(1.08);
}

.btn-primary:focus-visible {
  outline: 2px solid var(--text);
  outline-offset: 2px;
}

.error-text {
  color: var(--danger);
  font-size: 0.85rem;
  margin: 0;
}

.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 3rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--line);
  color: var(--dim);
  font-size: 0.85rem;
}

/* ---------- Écran de verrouillage ---------- */

.lock-screen {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 1.5rem;
}

.lock-card {
  width: 100%;
  max-width: 340px;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.lock-card .brand {
  font-size: 2.4rem;
}

.lock-hint {
  margin: 0 0 0.5rem;
  color: var(--dim);
}

.lock-card .field {
  padding-left: 1rem;
}

@media (prefers-reduced-motion: reduce) {
  * {
    transition: none !important;
  }
}
</style>
