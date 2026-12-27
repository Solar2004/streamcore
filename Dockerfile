FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY config ./config
# config/cookies.json is optional and normally mounted as a secret file;
# no source domain is baked into the image.
EXPOSE 7000
CMD ["node", "bin/start.js"]
