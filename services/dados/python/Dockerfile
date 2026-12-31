FROM python:3.13-slim

# O pacote openjdk-21-jre-headless é do Debian trixie.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openjdk-21-jre-headless \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir pandas==2.3.3 pyarrow==22.0.0 pyspark==4.3.0

ENV SPARK_LOCAL_IP=127.0.0.1 SPARK_LOCAL_DIRS=/tmp TMPDIR=/tmp HOME=/tmp TZ=UTC
COPY --chmod=0444 services/dados/executar.py /executar.py
WORKDIR /tmp
USER 65534:65534
ENTRYPOINT ["timeout", "-k", "5", "110", "python", "-I", "-X", "utf8", "/executar.py"]
