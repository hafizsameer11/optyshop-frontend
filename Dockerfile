# Build stage
FROM node:20-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY . .

# Build the application
RUN npm run build

# Production stage: Node serves static files and injects share metadata per product.
FROM node:20-alpine

WORKDIR /app

COPY --from=builder /app/dist ./dist
COPY server.mjs ./server.mjs
COPY server ./server

EXPOSE 80

CMD ["node", "server.mjs"]

