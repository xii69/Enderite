#!/usr/bin/env node
'use strict';
// Minimal front for the panel when no nginx is used (direct mode). It forwards requests, including WebSocket upgrades
// (the console), to the panel on 127.0.0.1 and adds the visitor's address to X-Forwarded-For. That address is what the
// API uses for the IP access policy, sign-in limits and sign-in history: the panel's own /api proxy does not add it.
// With TLS_CERT/TLS_KEY it also terminates HTTPS; with PLAIN_HTTP=1 it serves plain HTTP. No dependencies.
//
// Environment: TLS_CERT, TLS_KEY (PEM files; not with PLAIN_HTTP=1), PLAIN_HTTP, LISTEN_HOST (default 0.0.0.0),
// LISTEN_PORT, TARGET_PORT (127.0.0.1). The certificate is re-read when the files change (e.g. after a renewal).
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');

function config(env = process.env) {
  const need = (k) => { if (!env[k]) throw new Error(`${k} is required`); return env[k]; };
  const port = (k) => { const n = Number(need(k)); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${k} must be a port`); return n; };
  const plain = env.PLAIN_HTTP === '1';
  return { plain, cert: plain ? null : need('TLS_CERT'), key: plain ? null : need('TLS_KEY'), host: env.LISTEN_HOST || '0.0.0.0', port: port('LISTEN_PORT'), target: port('TARGET_PORT') };
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function forwardedHeaders(req, upgrade, proto = 'https') {
  const h = {};
  for (const [k, v] of Object.entries(req.headers)) if (upgrade || !HOP.has(k)) h[k] = v;
  const prior = req.headers['x-forwarded-for'];
  h['x-forwarded-for'] = prior ? `${prior}, ${req.socket.remoteAddress}` : req.socket.remoteAddress;
  h['x-forwarded-proto'] = proto;
  return h;
}

function createProxy(cfg) {
  const proto = cfg.plain ? 'http' : 'https';
  const read = () => ({ cert: fs.readFileSync(cfg.cert), key: fs.readFileSync(cfg.key) });
  const handler = (req, res) => {
    const up = http.request({ host: '127.0.0.1', port: cfg.target, method: req.method, path: req.url, headers: forwardedHeaders(req, false, proto) }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end('The Enderite panel is not answering.'); });
    req.on('aborted', () => up.destroy());
    req.pipe(up);
  };
  // Clients that connect by IP address send no SNI, so the certificate is set on the server itself (not via SNICallback).
  const server = cfg.plain ? http.createServer(handler) : https.createServer({ minVersion: 'TLSv1.2', ...read() }, handler);
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(cfg.target, '127.0.0.1', () => {
      const headers = forwardedHeaders(req, true, proto);
      let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(headers)) for (const x of [].concat(v)) raw += `${k}: ${x}\r\n`;
      up.write(`${raw}\r\n`);
      if (head && head.length) up.write(head);
      socket.pipe(up); up.pipe(socket);
    });
    const end = () => { socket.destroy(); up.destroy(); };
    up.on('error', end); socket.on('error', end); up.on('close', end); socket.on('close', end);
  });
  server.requestTimeout = 0; // long uploads and sockets are bounded by the panel/API, not here
  server.headersTimeout = 30_000;
  if (cfg.plain) { server.reloadCert = () => false; return server; }
  let stamp = `${fs.statSync(cfg.cert).mtimeMs}:${fs.statSync(cfg.key).mtimeMs}`;
  /** Re-reads the certificate when either file changed (a renewal). A broken new pair is ignored; the old one keeps serving. */
  server.reloadCert = () => {
    try {
      const s2 = `${fs.statSync(cfg.cert).mtimeMs}:${fs.statSync(cfg.key).mtimeMs}`;
      if (s2 === stamp) return false;
      server.setSecureContext({ minVersion: 'TLSv1.2', ...read() });
      stamp = s2;
      return true;
    } catch (e) { console.error(`enderite-tls: keeping the old certificate (${e.message})`); return false; }
  };
  const timer = setInterval(server.reloadCert, 60_000); timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

module.exports = { config, createProxy, forwardedHeaders };

if (require.main === module) {
  try {
    const cfg = config();
    createProxy(cfg).listen(cfg.port, cfg.host, () => console.log(`enderite-tls: ${cfg.plain ? 'http' : 'https'}://${cfg.host}:${cfg.port} -> http://127.0.0.1:${cfg.target}`));
  } catch (e) { console.error(`enderite-tls: ${e.message}`); process.exit(1); }
}
