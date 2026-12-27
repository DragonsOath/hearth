# The Hearth image: the same release archive the Linux installer uses (attested by release.yml),
# on Node.js 24, with the Docker command line so Hearth can see and run the host's containers.
#
#   scripts/pack-release.sh 0.97.0
#   docker build -f deploy/docker/Dockerfile --build-arg VERSION=0.97.0 -t hearth .
#
# docs/DOCKER.md says how to run it, what each mount is for, and what access it gives Hearth.
ARG VERSION

# The Docker command line and its Compose plugin, from Docker's own image (static programs).
# Pinned by digest (security checklist F14: 27.5.1 carried 99 high or critical advisories in old Go
# and libraries). The CLI agrees an API version with the host's Docker, so older engines still work.
FROM docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 AS docker-cli

FROM node:24-bookworm-slim
ARG VERSION
# curl: the health check and Claude Code's installer. smartmontools: drive health, when the
# container is given the drives. git: Ember's project work. tini: a proper PID 1, so stops are clean.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git smartmontools tini \
  && apt-get clean && find /var/lib/apt/lists -type f -delete
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose

ADD hearth-${VERSION}-linux.tar.gz /opt/
RUN mv "/opt/hearth-${VERSION}-linux" /opt/hearth
COPY --chmod=755 deploy/docker/entrypoint.sh /usr/local/bin/hearth-entrypoint

WORKDIR /opt/hearth
# Listens on the home network: the container is the boundary, and sign-in guards everything.
ENV HEARTH_CONTAINER=1 \
    NODE_ENV=production \
    DC_HOST=0.0.0.0 \
    DC_PORT=7400 \
    DC_DATA_DIR=/data \
    PUID=1000 \
    PGID=1000
VOLUME /data
EXPOSE 7400
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD curl -sf "http://127.0.0.1:${DC_PORT}/api/health" | grep -qv '"status":"down"' || exit 1

LABEL org.opencontainers.image.title="Hearth" \
      org.opencontainers.image.description="Your homelab's AI companion: builds, watches and fixes your self-hosted apps." \
      org.opencontainers.image.source="https://github.com/DragonsOath/hearth" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/hearth-entrypoint"]
CMD ["node", "apps/server/dist/index.js"]
