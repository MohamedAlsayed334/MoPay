ARG NODE_IMAGE=node:24-alpine
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json server.js http.js electroco.js aquaco.js topupnet.js ./
USER node
EXPOSE 4000
CMD ["node", "server.js"]
