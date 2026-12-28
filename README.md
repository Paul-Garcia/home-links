# home-links

Un petit dashboard (Vite + Vue 3) pour accéder rapidement à tous les outils de ton archi DevOps (Harbor, ArgoCD, Umami, Rancher, etc.).

Tous les liens sont configurables via un unique fichier JSON, sans avoir à toucher au code.

## Démarrer

```bash
npm install
npm run dev
```

## Configurer les liens

Édite `public/links.json`. Le fichier est chargé au runtime (fetch), donc en dev un simple refresh du navigateur suffit — pas besoin de rebuild.

```json
{
  "title": "DevOps Links",
  "subtitle": "Tous mes outils d'infra, au même endroit",
  "categories": [
    {
      "name": "GitOps & CI/CD",
      "links": [
        {
          "name": "ArgoCD",
          "url": "https://argocd.example.com",
          "description": "Déploiement continu GitOps",
          "icon": "🚀",
          "color": "#ef7b4d"
        }
      ]
    }
  ]
}
```

Champs par lien :

- `name` (obligatoire) : nom affiché
- `url` (obligatoire) : lien cliquable
- `description` (optionnel) : sous-titre
- `icon` (optionnel) : soit un emoji/caractère, soit un chemin/URL vers un logo (`.svg`, `.png`, `.webp`...). Toute valeur commençant par `/`, `./`, `http://` ou `https://` est traitée comme une image et affichée dans un chip blanc arrondi ; sinon elle est affichée telle quelle (emoji).
- `color` (optionnel) : couleur d'accent au survol de la carte

La barre de recherche filtre sur le nom, la description et l'URL.

### Logos des outils

Les logos fournis par défaut (`public/icons/*.svg` : ArgoCD, Harbor, Rancher, Umami) viennent de la librairie open source [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) (Apache-2.0), qui référence plus de 1800 logos d'outils self-hosted.

Pour ajouter le logo d'un nouvel outil :

```bash
curl -o public/icons/<nom>.svg https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/<nom>.svg
```

puis référence-le dans `links.json` avec `"icon": "/icons/<nom>.svg"`. Cherche le nom exact sur [dashboardicons.com](https://dashboardicons.com).

### Mot de passe d'accès

Un écran de mot de passe basique protège l'accès à la page. Il est configurable dans `links.json` :

```json
{
  "auth": {
    "enabled": true,
    "passwordHash": "<sha256 du mot de passe>"
  }
}
```

Pour changer le mot de passe, génère le hash SHA-256 puis remplace `passwordHash` :

```bash
printf '%s' 'monNouveauMotDePasse' | sha256sum
```

Pour désactiver la protection, passe `enabled` à `false` (ou supprime le bloc `auth`).

**Important : ce n'est pas une vraie protection de sécurité.** L'app est une SPA 100% statique : le fichier `links.json` (donc le hash) et tout le JS sont téléchargeables par n'importe qui ayant accès réseau à la page, et le hash pourrait être cassé par une attaque par dictionnaire/brute-force hors-ligne. Ça sert juste à éviter qu'un clic accidentel ou une personne non-technique tombe sur la page. Pour une vraie protection, mets une couche devant (Basic Auth nginx, middleware Traefik `forward-auth`/`basicAuth`, VPN, etc.).

## Build de production

```bash
npm run build
npm run preview
```

Le fichier `public/links.json` est copié tel quel dans `dist/`, tu peux donc aussi le modifier directement après le build (ex: monté en volume Docker) sans rebuild.

## Docker

```bash
docker compose up -d --build
```

L'app est alors dispo sur [http://localhost:8080](http://localhost:8080). `public/links.json` est monté en volume (lecture seule) dans le conteneur : tu peux l'éditer sur l'hôte, un simple refresh du navigateur suffit (le fichier est servi avec `Cache-Control: no-store`).

Build/run manuel sans compose :

```bash
docker build -t home-links .
docker run --rm -p 8080:80 -v $(pwd)/public/links.json:/usr/share/nginx/html/links.json:ro home-links
```

## CI/CD

Le workflow `.github/workflows/docker-build.yml` build l'image Docker et la pousse sur Harbor (`${HARBOR_REGISTRY}/${HARBOR_PROJECT}/home-links:latest`) à chaque push, puis met à jour le manifeste ArgoCD dans le repo `Paul-Garcia/Gitops` (`apps/home-links/prod|dev/deployment.yaml`) avec le digest de l'image.

Secrets/variables GitHub à configurer sur le repo :

- `HARBOR_USERNAME`, `HARBOR_PASSWORD` — identifiants du registre Harbor
- `GITOPS_TOKEN` — token avec accès push sur `Paul-Garcia/Gitops`
- (optionnel) variables `HARBOR_REGISTRY`, `HARBOR_PROJECT` si différentes des valeurs par défaut (`harbor.kirby.love` / `library`)

Assure-toi que le fichier `apps/home-links/prod/deployment.yaml` (et `dev/`) existe côté repo GitOps, avec une ligne `image: ...home-links...` à faire correspondre par le `sed` du workflow.

### Notifications Discord

La page affiche des interrupteurs pour couper ou réactiver, alerte par alerte, les notifications Discord envoyées par Alertmanager. Seules les alertes listées dans `links.json` apparaissent :

```json
{
  "notifications": {
    "enabled": true,
    "alertmanagerPath": "/alertmanager",
    "alerts": [
      { "name": "BackupTooOld", "description": "Aucune sauvegarde réussie depuis 26 h", "group": "Sauvegardes" }
    ]
  }
}
```

- `name` (obligatoire) : le nom exact de l'alerte Prometheus (`alertname`)
- `description` / `group` (optionnels) : texte affiché et regroupement

Couper une alerte crée un **silence** Alertmanager (`alertname=<name>`, signé `home-links`, 10 ans) ; la réactiver l'expire. Les silences posés à la main dans Alertmanager ne sont jamais touchés.

Le nginx de l'image relaie `/alertmanager/api/v2/` vers `ALERTMANAGER_URL` (par défaut `http://alertmanager.monitoring-prod.svc.cluster.local:9093`). En dev : `ALERTMANAGER_URL=http://localhost:9093 npm run dev`.

⚠️ L'API d'Alertmanager n'est protégée que par l'allowlist Tailscale de l'ingress (le mot de passe de la page est purement côté navigateur).

### Alertes offres VIE/VIA

La section « Alertes offres VIE/VIA » gère les alertes Discord de [vie-via-sorter](https://github.com/Paul-Garcia/vie-via-sorter) : filtres (mots-clés, pays, VIE/VIA, indemnité et pouvoir d'achat minimum), salon Discord par alerte, pause, test et suppression. Après chaque collecte, l'API vie-via poste les nouvelles offres qui correspondent.

```json
{
  "offerAlerts": { "enabled": true, "apiPath": "/vievia" }
}
```

Le nginx de l'image relaie `/vievia/alerts…`, `/vievia/offers/facets` `/vievia/session` (utilisé par l'extension vie-via pour transmettre la session Business France), `/vievia/mcp` et `/vievia/cvs…` (serveur MCP de candidature pour Claude, CV) vers `VIEVIA_API_URL` (par défaut `http://vie-via-api.vie-via-prod.svc.cluster.local:4100`) en ajoutant `Authorization: Bearer $VIEVIA_ADMIN_TOKEN` : la page n'a pas de jeton à saisir, et aucune autre route de l'API n'est relayée. `VIEVIA_ADMIN_TOKEN` doit valoir l'`ADMIN_TOKEN` de l'API vie-via (Secret `vie-via-alerts` en prod). En dev : `VIEVIA_API_URL=http://localhost:4100 VIEVIA_ADMIN_TOKEN=… npm run dev`.

⚠️ Comme pour Alertmanager, l'accès n'est protégé que par l'allowlist Tailscale de l'ingress.

### État du VPS

Le bloc « État du VPS » en haut de page résume la santé du serveur à partir de Prometheus : CPU, mémoire, disque `/`, charge, réseau, pods (kube-state-metrics), cibles Prometheus, alertes en cours, expiration des certificats TLS et uptime, avec des mini-graphes CPU/mémoire sur 6 h. Un voyant global passe à l'orange (à surveiller) ou au rouge (problème) selon des seuils simples (CPU/mémoire ≥ 85 %, disque ≥ 80 %, charge ≥ 1 par cœur, cible injoignable, certificat < 14 jours…). Rafraîchi toutes les 30 s, en pause quand l'onglet est masqué.

La tuile « Alertes » liste les alertes Prometheus en cours (toutes au survol). Seules les alertes d'infrastructure critiques passent le voyant au rouge ; celles des applications (Chuchu…) le passent à l'orange (« alertes applicatives »). Les alertes d'infrastructure sont par défaut celles des groupes `node`, `workloads`, `backups` et `certificates` ; la liste se remplace par `"infraAlerts": ["NodeMemoryHigh", …]` dans le bloc `health`.

```json
{
  "health": {
    "enabled": true,
    "prometheusPath": "/prometheus",
    "grafanaUrl": "https://monitor.kirby.love",
    "refreshSeconds": 30
  }
}
```

Le nginx de l'image relaie uniquement `GET /prometheus/api/v1/query` et `query_range` vers `PROMETHEUS_URL` (par défaut `http://prometheus.monitoring-prod.svc.cluster.local:9090`) : lecture seule, protégée comme le reste par l'allowlist Tailscale. En dev : `PROMETHEUS_URL=http://localhost:9090 npm run dev`.

### Retours Odds (suggestions et bugs)

La section « Retours Odds » liste les suggestions et les bugs envoyés depuis l'app de poker, lus via l'API admin d'odds-api (`GET /api/v1/feedback`). Rien n'est lu directement dans Postgres.

```json
{
  "feedback": { "enabled": true, "title": "Retours Odds", "path": "/odds/api/v1/feedback" }
}
```

nginx relaie `/odds/api/v1/feedback` (GET uniquement) vers `ODDS_API_URL` et ajoute lui-même `Authorization: Bearer $ODDS_ADMIN_TOKEN` : le jeton ne passe jamais par le navigateur. Il doit être identique à `ADMIN_TOKEN` d'odds-api (Secret `odds-admin` dans Gitops). Sans jeton, odds-api répond 404 et la page l'indique.

### Audience (Umami)

Le bloc « Audience » affiche, pour chaque site suivi par Umami : visiteurs en ligne, visiteurs et vues sur la période (24 h, 7 jours ou 30 jours) avec l'évolution par rapport à la période précédente, durée moyenne de visite, courbe des visiteurs et page la plus vue. Un clic sur un site ouvre son tableau de bord Umami.

```json
{
  "analytics": {
    "enabled": true,
    "apiPath": "/umami/api",
    "dashboardUrl": "https://umami.kirby.love",
    "refreshSeconds": 300,
    "websites": ["<id Umami>"]
  }
}
```

`websites` est optionnel : sans lui, tous les sites sont affichés, triés par nombre de visiteurs.

nginx relaie uniquement les lectures `GET /umami/api/websites` et `/umami/api/websites/<id>/(stats|active|pageviews|metrics)` vers `UMAMI_URL`, en ajoutant `Authorization: Bearer $UMAMI_TOKEN`. Le jeton s'obtient avec `POST /api/auth/login` sur Umami ; en prod il vient du Secret `umami-home-links`.
