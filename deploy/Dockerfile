# syntax=docker/dockerfile:1
# bloodhog in one image: one program is the server, its web pages, the browser script and the command line.
#
#   docker build -f deploy/Dockerfile -t bloodhog:local .
#   docker run -p 127.0.0.1:8080:8080 -v bloodhog-data:/data bloodhog:local
#
# Building needs about 4 GB of memory. Both stages use the same Debian on purpose: the program needs
# glibc 2.38 or newer, so it does not start on bookworm or Alpine. The tag has no digest on purpose
# either: a release then has Debian's current security fixes, and the release itself is pinned.
FROM debian:trixie-slim AS build
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates clang curl git libc6-dev lld \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY workspace.blood ./
COPY scripts/install-blood.sh scripts/
RUN scripts/install-blood.sh /opt/blood
# With AUTO off, a compiler that does not match workspace.blood is an error and not a download.
ENV PATH=/opt/blood:$PATH BLOOD_TOOLCHAIN_AUTO=0
# Blood's own default needs AVX2 on amd64 and ARMv8.2 on arm64. Without them the program dies at the
# start with SIGILL, as on a VM that hides its CPU or on a Raspberry Pi 4. `generic` runs everywhere.
ARG BLOOD_CPU=generic
# Compiler workers. Empty means as many as the memory allows; 2 keeps a shared machine responsive.
ARG BLOOD_JOBS=
COPY . .
RUN if [ -n "$BLOOD_JOBS" ]; then export BLOOD_JOBS; else unset BLOOD_JOBS; fi; \
    export BLOOD_CPU; scripts/build.sh /out

FROM debian:trixie-slim
# The program reads the certificates for its own HTTPS requests and does not use sqlite3, which is here
# for whoever has to look into the database.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates sqlite3 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o 10001 -g 10001 -m 0700 /data
COPY --from=build /out /opt/bloodhog
RUN ln -s /opt/bloodhog/bloodhog /usr/local/bin/bloodhog
# The command line keeps its token in /tmp: it is for this container and gone with it.
ENV BLOODHOG_PORT=8080 BLOODHOG_DATA=/data BLOODHOG_CONFIG_DIR=/tmp/bloodhog
# A new named volume takes the owner of this folder, so nothing has to start as root.
USER 10001:10001
WORKDIR /data
VOLUME ["/data"]
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --start-interval=1s --retries=3 \
    CMD ["bloodhog", "healthcheck"]
ENTRYPOINT ["bloodhog"]
CMD ["serve"]
