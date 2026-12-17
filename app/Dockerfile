FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

# beveiligingsupdates + npm/yarn weghalen: enkel node is nodig om de app te draaien
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm \
          /usr/local/bin/npm /usr/local/bin/npx \
          /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=builder /app/node_modules ./node_modules
COPY package*.json ./
COPY index.js app.js ./

USER node
EXPOSE 3000
CMD ["node", "index.js"]
