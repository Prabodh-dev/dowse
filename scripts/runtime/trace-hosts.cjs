// Preloaded with `node --require` (npm and every script it runs inherit it through NODE_OPTIONS).
// Appends the host name of every HTTP(S) request to the file named by DOWSE_TRACE_HOSTS, so
// "was anything downloaded at install time, and from where?" has a plain answer.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

const file = process.env.DOWSE_TRACE_HOSTS;

function hostOf(args) {
  const [first, second] = args;
  try {
    if (typeof first === 'string') return new URL(first).hostname;
    if (first instanceof URL) return first.hostname;
    if (first && (first.hostname || first.host)) return String(first.hostname || first.host);
    if (second && (second.hostname || second.host)) return String(second.hostname || second.host);
  } catch {
    /* fall through */
  }
  return 'unknown';
}

function wrap(module, name) {
  const original = module[name];
  module[name] = function traced(...args) {
    if (file) fs.appendFileSync(file, `${hostOf(args)}\n`);
    return original.apply(this, args);
  };
}
for (const module of [http, https]) {
  wrap(module, 'request');
  wrap(module, 'get');
}
if (typeof globalThis.fetch === 'function') {
  const original = globalThis.fetch;
  globalThis.fetch = function traced(input, ...rest) {
    try {
      const url = typeof input === 'string' ? input : (input.url ?? String(input));
      if (file) fs.appendFileSync(file, `${new URL(url).hostname}\n`);
    } catch {
      /* ignore */
    }
    return original.call(this, input, ...rest);
  };
}
