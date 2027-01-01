FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Only the pinned dependencies are installed. The code is imported from /app, so
# the read-only mount in compose.yaml replaces it without a rebuild.
COPY pyproject.toml .
RUN python -c "import tomllib; p = tomllib.load(open('pyproject.toml', 'rb')); \
print(*p['project']['dependencies'], *p['dependency-groups']['dev'], sep='\n')" > /tmp/requirements.txt \
    && pip install -r /tmp/requirements.txt

COPY infoweaver infoweaver

EXPOSE 8080
CMD ["python", "-m", "uvicorn", "infoweaver.api.app:create_app", "--factory", \
     "--host", "0.0.0.0", "--port", "8080", "--timeout-graceful-shutdown", "3"]
