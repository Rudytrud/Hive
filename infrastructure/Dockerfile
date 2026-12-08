# One image for both backend services; the command picks which one runs.
FROM node:22-slim
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
RUN pnpm install --frozen-lockfile --filter "@hive/keeper..." --filter "@hive/indexer..."
USER node
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@hive/keeper", "start"]
