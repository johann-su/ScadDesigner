# Static build served by nginx: the app with the in-browser (WebAssembly) engine only. The OpenSCAD WebAssembly build and BOSL2 are fetched at build time (see scripts/fetch-openscad.mjs).
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run fetch:openscad && npm run build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
