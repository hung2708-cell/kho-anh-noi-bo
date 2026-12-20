# =============================================================================
# MULTI-STAGE GOOGLE CLOUD RUN DOCKERFILE (ULTRA-FAST <15MB DISTROLESS IMAGE)
# =============================================================================
FROM golang:1.24-alpine AS builder

WORKDIR /src
RUN apk add --no-cache ca-certificates tzdata

COPY go.mod ./
COPY main.go ./
COPY internal ./internal
COPY web ./web

RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o /out/photo-vault .

# Runtime Stage
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app

COPY --from=builder /out/photo-vault /app/photo-vault

ENV PORT=8080
ENV DATA_DIR=/tmp/vault-data
ENV TZ=Asia/Ho_Chi_Minh

EXPOSE 8080
ENTRYPOINT ["/app/photo-vault"]
