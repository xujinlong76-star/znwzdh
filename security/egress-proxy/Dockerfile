FROM golang:1.24-alpine AS build
WORKDIR /src
COPY security/egress-proxy/go.mod ./
COPY security/egress-proxy/main.go security/egress-proxy/main_test.go ./
RUN CGO_ENABLED=0 go test ./...
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/egress-proxy .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/egress-proxy /egress-proxy
USER nonroot:nonroot
EXPOSE 3128
ENTRYPOINT ["/egress-proxy"]
