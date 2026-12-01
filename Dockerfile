# ---- MediAccess production image ----
FROM node:22-alpine
ENV NODE_ENV=production TZ=Asia/Kolkata
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package.json ./
# nodemailer is an optional dependency (email channel)
RUN npm install --omit=dev --no-audit --no-fund || true
COPY server ./server
COPY public ./public
# Run as the unprivileged "node" user; persistent data lives in /app/data
RUN mkdir -p /app/data /app/logs && chown -R node:node /app
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
CMD ["node", "--no-warnings=ExperimentalWarning", "server/index.js"]
