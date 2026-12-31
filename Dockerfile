FROM node:26-alpine AS deps
WORKDIR /app
# pnpm switches itself to the version package.json's packageManager names.
RUN npm install --global pnpm
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

# The panel's client, built here so its packages, all dev dependencies, stay
# out of the image.
FROM node:26-alpine AS web
WORKDIR /app
RUN npm install --global pnpm
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY vite.config.ts ./
COPY web ./web
RUN pnpm build

FROM node:26-alpine
WORKDIR /app
# Builds a recording's mix.
RUN apk add --no-cache ffmpeg
# The release tag, which the panel shows.
ARG VERSION=dev
ENV NODE_ENV=production VERSION=$VERSION
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY --from=web /app/web/dist ./web/dist
# A new recordings volume takes its owner from this folder.
RUN install -d -o node /recordings
USER node
CMD ["node", "src/index.ts"]
