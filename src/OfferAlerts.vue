<script setup>
import { computed, onMounted, ref } from 'vue'

// Alertes Discord sur les nouvelles offres VIE/VIA : gérées dans l'API vie-via, relayée
// par le nginx de l'image (qui ajoute le jeton admin), comme pour Alertmanager.
const props = defineProps({
  apiPath: { type: String, default: '/vievia' },
})

const EMPTY = { name: '', enabled: true, q: '', countries: [], kind: '', minPay: null, minPower: null, webhookUrl: '' }

const rules = ref([])
const countries = ref([])
const kinds = ref([])
const hasDefaultWebhook = ref(false)
const loading = ref(true)
const error = ref('')
const notice = ref('')
const busy = ref(false)
const form = ref({ ...EMPTY })
const editing = ref(null)
const resetWebhook = ref(false)
const formOpen = ref(false)

const euros = (n) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n)
const dateTime = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })

async function call(path, init = {}) {
  const res = await fetch(`${props.apiPath.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json' },
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const message = Array.isArray(body.message) ? body.message.join(', ') : body.message
    throw new Error(message || `HTTP ${res.status}`)
  }
  return res.status === 204 ? null : res.json()
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const [alerts, facets] = await Promise.all([call('/alerts'), call('/offers/facets')])
    rules.value = alerts.rules
    hasDefaultWebhook.value = alerts.hasDefaultWebhook
    countries.value = facets.countries.map((c) => c.name)
    kinds.value = facets.kinds
  } catch (err) {
    console.error('API vie-via injoignable', err)
    error.value = `API vie-via injoignable : ${err.message}`
  } finally {
    loading.value = false
  }
}

onMounted(load)

async function run(action, success) {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
    notice.value = success
    await load()
    return true
  } catch (err) {
    error.value = err.message
    return false
  } finally {
    busy.value = false
  }
}

function openNew() {
  editing.value = null
  form.value = { ...EMPTY, countries: [] }
  formOpen.value = true
}

function openEdit(rule) {
  editing.value = rule
  resetWebhook.value = false
  form.value = {
    name: rule.name,
    enabled: rule.enabled,
    q: rule.q,
    countries: [...rule.countries],
    kind: rule.kind,
    minPay: rule.minPay,
    minPower: rule.minPower,
    webhookUrl: '',
  }
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
  editing.value = null
}

function addCountry(event) {
  const value = event.target.value
  if (value && !form.value.countries.includes(value)) form.value.countries.push(value)
  event.target.value = ''
}

// v-model.number donne '' quand le champ est vidé : l'API attend null.
const amount = (value) => (value === '' || value === null || value === undefined ? null : Number(value))

async function submit() {
  const body = { ...form.value, minPay: amount(form.value.minPay), minPower: amount(form.value.minPower) }
  const ok = editing.value
    ? await run(
        () => call(`/alerts/${editing.value.id}`, { method: 'PATCH', body: JSON.stringify({ ...body, resetWebhook: resetWebhook.value }) }),
        `Alerte « ${body.name} » enregistrée`
      )
    : await run(() => call('/alerts', { method: 'POST', body: JSON.stringify(body) }), `Alerte « ${body.name} » créée`)
  if (ok) closeForm()
}

function toggle(rule) {
  return run(
    () => call(`/alerts/${rule.id}`, { method: 'PATCH', body: JSON.stringify({ ...rule, webhookUrl: '', enabled: !rule.enabled }) }),
    rule.enabled ? `« ${rule.name} » en pause` : `« ${rule.name} » réactivée`
  )
}

function test(rule) {
  return run(() => call(`/alerts/${rule.id}/test`, { method: 'POST' }), `Test envoyé sur Discord pour « ${rule.name} »`)
}

function remove(rule) {
  if (!confirm(`Supprimer l’alerte « ${rule.name} » ?`)) return
  return run(() => call(`/alerts/${rule.id}`, { method: 'DELETE' }), `« ${rule.name} » supprimée`)
}

function summary(rule) {
  return [
    rule.countries.length ? rule.countries.join(', ') : 'Tous les pays',
    rule.kind || 'VIE et VIA',
    rule.q && `« ${rule.q} »`,
    rule.minPay != null && `indemnité ≥ ${euros(rule.minPay)}`,
    rule.minPower != null && `pouvoir d’achat ≥ ${euros(rule.minPower)}`,
  ]
    .filter(Boolean)
    .join(' · ')
}

const activeCount = computed(() => rules.value.filter((r) => r.enabled).length)
</script>

<template>
  <section class="offer-alerts">
    <div class="oa-head">
      <div>
        <h2 class="oa-title">Alertes offres VIE/VIA</h2>
        <p class="oa-status">
          <template v-if="loading && !rules.length">Lecture…</template>
          <template v-else-if="error && !rules.length">Hors ligne</template>
          <template v-else>
            {{ activeCount }} active{{ activeCount > 1 ? 's' : '' }} sur {{ rules.length }} · nouvelles offres envoyées
            sur Discord après chaque collecte
          </template>
        </p>
      </div>
      <div class="oa-actions">
        <button type="button" class="btn-ghost" :disabled="loading" @click="load">Actualiser</button>
        <button type="button" class="btn-accent" :disabled="!!error && !rules.length" @click="openNew">Nouvelle alerte</button>
      </div>
    </div>

    <p v-if="error" class="error-text oa-msg">{{ error }}</p>
    <p v-else-if="notice" class="oa-notice oa-msg">{{ notice }}</p>

    <form v-if="formOpen" class="oa-form" @submit.prevent="submit">
      <h3 class="oa-form-title">{{ editing ? `Modifier « ${editing.name} »` : 'Nouvelle alerte' }}</h3>
      <label class="wide">
        Nom
        <input v-model="form.name" class="input" required maxlength="100" placeholder="Ex. : Asie, IT, bon pouvoir d’achat" />
      </label>
      <label class="wide">
        Mots-clés <span class="hint">tous doivent apparaître</span>
        <input v-model="form.q" class="input" maxlength="200" placeholder="Ex. : devops logiciel" />
      </label>
      <label class="wide">
        Pays <span class="hint">aucun = tous</span>
        <select class="input" @change="addCountry">
          <option value="">Ajouter un pays…</option>
          <option v-for="c in countries.filter((c) => !form.countries.includes(c))" :key="c" :value="c">{{ c }}</option>
        </select>
        <span v-if="form.countries.length" class="chips">
          <button
            v-for="c in form.countries"
            :key="c"
            type="button"
            class="chip"
            :aria-label="`Retirer ${c}`"
            @click="form.countries = form.countries.filter((x) => x !== c)"
          >
            {{ c }} ✕
          </button>
        </span>
      </label>
      <label>
        Type
        <select v-model="form.kind" class="input">
          <option value="">VIE et VIA</option>
          <option v-for="k in kinds" :key="k" :value="k">{{ k }}</option>
        </select>
      </label>
      <label>
        Indemnité min. (€)
        <input v-model.number="form.minPay" class="input" type="number" min="0" step="50" placeholder="Aucune" />
      </label>
      <label>
        Pouvoir d’achat min. (€)
        <input v-model.number="form.minPower" class="input" type="number" min="0" step="50" placeholder="Aucun" />
      </label>
      <label class="wide">
        Webhook Discord
        <span class="hint">{{ hasDefaultWebhook ? 'vide = salon par défaut' : 'aucun salon par défaut configuré : obligatoire' }}</span>
        <input
          v-model="form.webhookUrl"
          class="input"
          type="url"
          :required="!hasDefaultWebhook && !editing?.webhook"
          :placeholder="editing?.webhook ? `Actuel : ${editing.webhook} (vide = le garder)` : 'https://discord.com/api/webhooks/…'"
        />
        <span v-if="editing?.webhook && hasDefaultWebhook" class="check">
          <input v-model="resetWebhook" type="checkbox" /> Revenir au salon par défaut
        </span>
      </label>
      <label class="check wide"><input v-model="form.enabled" type="checkbox" /> Active</label>
      <div class="oa-actions wide">
        <button type="submit" class="btn-accent" :disabled="busy">{{ editing ? 'Enregistrer' : 'Créer l’alerte' }}</button>
        <button type="button" class="btn-ghost" @click="closeForm">Annuler</button>
      </div>
    </form>

    <p v-if="!loading && !error && !rules.length && !formOpen" class="oa-empty">Aucune alerte pour l’instant.</p>

    <ul v-if="rules.length" class="oa-rules">
      <li v-for="rule in rules" :key="rule.id" :class="{ 'oa-rule--off': !rule.enabled }">
        <div class="oa-rule-text">
          <span class="oa-rule-name">
            {{ rule.name }}
            <span v-if="!rule.enabled" class="paused">en pause</span>
          </span>
          <span class="oa-rule-desc">{{ summary(rule) }}</span>
          <span class="oa-rule-meta">
            {{ rule.matching }} offre{{ rule.matching > 1 ? 's' : '' }} aujourd’hui · {{ rule.sentCount }} envoyée{{ rule.sentCount > 1 ? 's' : '' }}
            <template v-if="rule.lastSentAt"> · dernier envoi {{ dateTime(rule.lastSentAt) }}</template>
            · {{ rule.webhook ? `salon ${rule.webhook}` : 'salon par défaut' }}
          </span>
        </div>
        <div class="oa-actions">
          <input
            type="checkbox"
            class="switch"
            :checked="rule.enabled"
            :disabled="busy"
            :aria-label="`Activer ${rule.name}`"
            @change="toggle(rule)"
          />
          <button type="button" class="btn-ghost" :disabled="busy" @click="test(rule)">Tester</button>
          <button type="button" class="btn-ghost" :disabled="busy" @click="openEdit(rule)">Modifier</button>
          <button type="button" class="btn-ghost btn-danger" :disabled="busy" @click="remove(rule)">Supprimer</button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.offer-alerts {
  margin-top: 2.5rem;
  padding: 1.1rem 1.2rem;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
}

.oa-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.oa-title {
  font-family: var(--font-display);
  font-size: 1.1rem;
  font-weight: 700;
  margin: 0;
}

.oa-status,
.oa-empty {
  margin: 0.2rem 0 0;
  font-size: 0.82rem;
  color: var(--dim);
}

.oa-empty {
  margin-top: 1rem;
}

.oa-msg {
  margin: 0.9rem 0 0;
}

.oa-notice {
  color: var(--signal);
  font-size: 0.85rem;
}

.oa-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

/* ---------- Formulaire ---------- */

.oa-form {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.85rem 1rem;
  margin-top: 1rem;
  padding: 1rem;
  border-radius: 12px;
  background: var(--surface-2);
  border: 1px solid var(--line);
}

.oa-form-title {
  grid-column: 1 / -1;
  margin: 0;
  font-size: 0.95rem;
}

.oa-form label {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--dim);
}

.oa-form .wide {
  grid-column: 1 / -1;
}

@media (max-width: 700px) {
  .oa-form {
    grid-template-columns: minmax(0, 1fr);
  }
}

.hint {
  font-weight: 400;
}

.input {
  width: 100%;
  padding: 0.6rem 0.8rem;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-weight: 400;
  outline: none;
}

.input:focus {
  border-color: var(--signal);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--signal) 22%, transparent);
}

.input::placeholder {
  color: var(--dim);
}

.oa-form .check {
  flex-direction: row;
  align-items: center;
  gap: 0.5rem;
  font-weight: 500;
  color: var(--text);
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.chip {
  border: 1px solid color-mix(in srgb, var(--signal) 45%, var(--line));
  background: color-mix(in srgb, var(--signal) 14%, transparent);
  color: var(--text);
  border-radius: 999px;
  padding: 0.2rem 0.65rem;
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
}

/* ---------- Liste ---------- */

.oa-rules {
  list-style: none;
  margin: 1rem 0 0;
  padding: 0;
}

.oa-rules li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
  padding: 0.75rem 0;
  border-top: 1px solid var(--line);
}

.oa-rule-text {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
  flex: 1 1 320px;
}

.oa-rule-name {
  font-weight: 600;
  font-size: 0.95rem;
}

.oa-rule-desc {
  font-size: 0.84rem;
  line-height: 1.35;
}

.oa-rule-meta {
  font-size: 0.78rem;
  color: var(--dim);
}

.oa-rule--off .oa-rule-name,
.oa-rule--off .oa-rule-desc {
  color: var(--dim);
}

.paused {
  display: inline-block;
  margin-left: 0.35rem;
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: var(--line);
  color: var(--dim);
  font-size: 0.72rem;
  font-weight: 600;
}

/* ---------- Boutons (mêmes codes que la page) ---------- */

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

.btn-danger:hover:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}

.btn-accent {
  background: var(--signal);
  color: var(--bg);
  border: none;
  padding: 0.4rem 0.9rem;
  border-radius: 8px;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}

.btn-accent:hover:not(:disabled) {
  filter: brightness(1.08);
}

.btn-ghost:disabled,
.btn-accent:disabled {
  opacity: 0.5;
  cursor: wait;
}

.error-text {
  color: var(--danger);
  font-size: 0.85rem;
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
</style>
