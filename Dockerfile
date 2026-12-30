FROM --platform=$BUILDPLATFORM node:26-trixie-slim AS panel
WORKDIR /build
COPY panel/package.json panel/package-lock.json panel/
RUN npm --prefix panel ci --no-audit --no-fund
COPY . .
RUN npm --prefix panel run build

FROM node:26-trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git less openssh-client procps ripgrep tini \
  && rm -rf /var/lib/apt/lists/* \
  && groupmod -n a2a node \
  && usermod -l a2a -d /home/a2a -m -s /bin/bash node \
  && git config --system --add safe.directory '*'
WORKDIR /app
COPY package.json cli.js server.js mcp-server.js agent-card.json agent.json LICENSE README.md CHANGELOG.md ./
COPY src src
COPY personas personas
COPY preset-templates preset-templates
COPY team-templates team-templates
COPY panel/src/assets/service-logos/LICENSE panel/src/assets/service-logos/LICENSE
COPY --from=panel /build/panel/dist panel/dist
COPY docker docker
RUN chmod -R a+rX /app \
  && install -m 755 docker/a2a-panel.sh /usr/local/bin/a2a-panel \
  && install -m 755 docker/agents.sh /usr/local/bin/a2a-agents \
  && install -m 755 docker/entrypoint.sh /usr/local/bin/a2a-entrypoint \
  && ln -s a2a-panel /usr/local/bin/a2a
ENV NODE_ENV=production \
  LANG=C.UTF-8 \
  SHELL=/bin/bash \
  HOME=/home/a2a \
  PATH=/home/a2a/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  A2A_DOCKER=1 \
  A2A_HOME=/home/a2a/.a2a-panel \
  A2A_PORT=5188
EXPOSE 5188
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s CMD ["node", "/app/docker/health.js"]
ENTRYPOINT ["tini", "--", "a2a-entrypoint"]
CMD ["node", "/app/docker/start.js"]
