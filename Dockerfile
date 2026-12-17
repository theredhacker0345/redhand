# redhand MCP server — stdio transport.
# Starts instantly and answers MCP introspection without a browser; the
# browser attaches lazily on the first tool call (REDHAND_CDP_PORT).
FROM node:22-alpine AS build
RUN npm install -g pnpm@12 --silent
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build
# Deploy only the server package with its production dependencies.
RUN pnpm --filter redhand-mcp deploy --prod /out

FROM node:22-alpine
ENV NODE_ENV=production
COPY --from=build /out /app
WORKDIR /app
USER node
ENTRYPOINT ["node", "dist/bin.js"]
