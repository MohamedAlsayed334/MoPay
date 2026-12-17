ARG NODE_IMAGE=node:24-alpine
FROM ${NODE_IMAGE}
WORKDIR /app
COPY server.js ./
USER node
EXPOSE 4000
CMD ["node", "server.js"]
