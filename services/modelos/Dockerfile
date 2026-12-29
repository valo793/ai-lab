FROM node:24-alpine
# O serviço não instala nada: sem npm e yarn, a imagem tem menos a corrigir.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
WORKDIR /app
COPY --chmod=444 services/modelos/package.json services/modelos/models.mjs services/modelos/server.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
