FROM node:26-alpine
WORKDIR /app
COPY ./ /app/
RUN npm ci --omit=dev
# App files stay root-owned (read-only to the runtime user); the app only writes to /tmp.
USER node
EXPOSE 3001
CMD ["node", "app.js"]
