# O DuckDB traz um binário para glibc: por isso a imagem slim, e não a alpine.
FROM node:24-slim AS pacotes
WORKDIR /app
COPY package.json package-lock.json ./
COPY services/dados/package.json services/dados/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @ai-lab/dados

FROM node:24-slim
# O serviço não instala nada: sem npm e yarn, a imagem tem menos a corrigir.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* \
 && mkdir /data && chown node:node /data
WORKDIR /app
COPY --from=pacotes /app/node_modules node_modules
COPY --chmod=444 services/dados/package.json services/dados/*.mjs ./
ENV DADOS_ENTRADA=/data/dados DADOS_ESTADO=/data/estado DADOS_ENDERECO=0.0.0.0
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
