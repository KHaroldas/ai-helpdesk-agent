# Operator dashboard + email intake in a container.
#   docker build -t helpdesk-agent .
#   docker run --env-file .env -e HOST=0.0.0.0 \
#     -e CERT_PATH=/secrets/helpdesk-agent.pem -e DASHBOARD_CERT_PATH=/secrets/helpdesk-dashboard.pem \
#     -v C:/helpdesk-secrets:/secrets:ro -v helpdesk-data:/app/data -v helpdesk-audit:/app/audit \
#     -p 127.0.0.1:3000:3000 helpdesk-agent
FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY evals ./evals

# Run as the unprivileged "node" user, never root. Tickets and the audit log live in volumes.
RUN mkdir -p data audit && chown -R node:node data audit
USER node

ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node_modules/.bin/tsx", "src/server.ts"]
