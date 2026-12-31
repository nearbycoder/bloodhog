# syntax=docker/dockerfile:1
# The website of the project in one image: a small program and the files it serves, and nothing to set.
#
#   docker build -f deploy/site.Dockerfile -t bloodhog-site:local .
#   docker run --read-only -p 127.0.0.1:8080:8080 bloodhog-site:local
#
# The first stage is that of deploy/Dockerfile, which says why it is Debian trixie on both sides, why
# there is no digest, and what the two arguments do. What the build sees is in
# deploy/site.Dockerfile.dockerignore.
FROM debian:trixie-slim AS build
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates clang curl git libc6-dev lld \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY workspace.blood ./
COPY scripts/install-blood.sh scripts/
RUN scripts/install-blood.sh /opt/blood
ENV PATH=/opt/blood:$PATH BLOOD_TOOLCHAIN_AUTO=0
ARG BLOOD_CPU=generic
ARG BLOOD_JOBS=
# All members of the workspace, or Blood does not open it. A new text on the website changes none of them.
COPY package.lock ./
COPY app app
COPY bench bench
COPY examples examples
COPY pkg pkg
RUN if [ -n "$BLOOD_JOBS" ]; then export BLOOD_JOBS; else unset BLOOD_JOBS; fi; \
    export BLOOD_CPU; mkdir /out && blood pkg fetch && blood build app/site --release --offline -o /out/bloodhog-site
COPY site /out/site
RUN chmod -R a+rX /out

FROM debian:trixie-slim
COPY --from=build /out /opt/bloodhog-site
ENV BLOODHOG_SITE_DIR=/opt/bloodhog-site/site BLOODHOG_SITE_PORT=8080
USER 10001:10001
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --start-interval=1s --retries=3 \
    CMD ["/opt/bloodhog-site/bloodhog-site", "healthcheck"]
ENTRYPOINT ["/opt/bloodhog-site/bloodhog-site"]
CMD ["serve"]
