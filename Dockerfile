# --- Build stage ---
FROM node:22-alpine AS build
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# --- Runtime stage ---
FROM nginx:1.27-alpine AS runtime

# Passé par envsubst au démarrage par l'image nginx (/etc/nginx/templates)
COPY nginx.conf /etc/nginx/templates/default.conf.template
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
ENV ALERTMANAGER_URL=http://alertmanager.monitoring-prod.svc.cluster.local:9093
ENV ODDS_API_URL=http://odds-prod-api.odds-prod.svc.cluster.local:3081
# Vide par défaut (l'API répond alors 404/401) ; fourni par le Secret odds-admin en prod
ENV ODDS_ADMIN_TOKEN=
ENV PROMETHEUS_URL=http://prometheus.monitoring-prod.svc.cluster.local:9090
ENV VIEVIA_API_URL=http://vie-via-api.vie-via-prod.svc.cluster.local:4100
# Fourni par un Secret en prod ; défini vide ici pour que envsubst le remplace toujours
ENV VIEVIA_ADMIN_TOKEN=
ENV UMAMI_URL=http://umami.umami-prod.svc.cluster.local
# Jeton d'API Umami (POST /api/auth/login) ; fourni par le Secret umami-home-links en prod
ENV UMAMI_TOKEN=
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://localhost/ >/dev/null 2>&1 || exit 1

CMD ["nginx", "-g", "daemon off;"]
