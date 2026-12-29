FROM rust:alpine AS build
RUN apk add --no-cache build-base
WORKDIR /build
COPY crates/conversas/Cargo.* crates/conversas/
COPY crates/conversas/src/ crates/conversas/src/
RUN cargo build --release --locked --manifest-path crates/conversas/Cargo.toml \
    && mkdir -p /runtime/data \
    && cp crates/conversas/target/release/ai-lab-conversas /runtime/ai-lab-conversas

FROM scratch
COPY --from=build --chown=10001:10001 /runtime/ /
USER 10001:10001
ENV CONVERSAS_ENDERECO=0.0.0.0:8080
ENV CONVERSAS_BANCO=/data/conversas.sqlite
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["/ai-lab-conversas"]
