FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

# beveiligingsupdates voor de basisimage (helpt tegen Trivy-bevindingen)
RUN apk upgrade --no-cache

COPY --from=builder /app/node_modules ./node_modules
COPY package*.json ./
COPY index.js app.js ./

USER node
EXPOSE 3000
CMD ["node", "index.js"]
