# Cloudflare Tunnel Manager

A macOS and Windows tray application for creating, attaching, starting, and stopping remotely managed Cloudflare Tunnel connectors on the local machine.

## Development

Requirements: Node.js, npm, and an existing `cloudflared` installation.

```bash
npm install
npm run dev
```

Quality checks:

```bash
npm run typecheck
npm test
npm run build
npm run package
```

The first-run flow asks for a Cloudflare account ID and a narrowly scoped API token with Cloudflare Tunnel Write, Zone Read, and DNS Write permissions. Tokens are encrypted with Electron `safeStorage` and never exposed back to the renderer.

## Troubleshooting

If a tunneled URL returns `Bad Request - Invalid Hostname` / HTTP 400, the local web server is usually rejecting Cloudflare's public hostname in the `Host` header. For HTTP and HTTPS services, set the route's Host header to the local service host, for example `localhost:3000` for `http://localhost:3000`.
