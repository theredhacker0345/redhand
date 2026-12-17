# redhand MCP server — stdio transport (Glama deployment).
# The published npm package is fully self-contained: the @redhand/* workspace
# packages are esbuild-bundled into dist at publish time, so the image installs
# the pinned release from npm instead of rebuilding the monorepo.
# Starts instantly and answers MCP introspection without a browser; the
# browser attaches lazily on the first tool call.
FROM node:22-alpine
ENV NODE_ENV=production
RUN npm install -g redhand-mcp@4.0.2 --silent
USER node
ENTRYPOINT ["redhand-mcp"]
