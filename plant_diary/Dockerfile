FROM python:3.11-alpine
RUN apk add --no-cache ca-certificates
WORKDIR /app

# Download React + fonts once at build time, so the page works without internet
COPY fetch_assets.py ./
RUN python fetch_assets.py

COPY config.json server.py index.html ./
COPY app.js static/app.js
CMD ["python", "-u", "server.py"]
