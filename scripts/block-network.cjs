// Preloaded with `node --require` (also inside worker threads, through NODE_OPTIONS) to show that a
// command works with no network at all: every attempt to open a connection throws instead.
'use strict';
const net = require('node:net');
const dns = require('node:dns');
const tls = require('node:tls');

const blocked = (what) => {
  throw new Error(`network blocked by block-network.cjs: ${what}`);
};

net.Socket.prototype.connect = function connect() {
  return blocked('net.Socket.connect');
};
net.connect = net.createConnection = () => blocked('net.connect');
tls.connect = () => blocked('tls.connect');
dns.lookup = () => blocked('dns.lookup');
dns.resolve = () => blocked('dns.resolve');
dns.promises.lookup = () => blocked('dns.promises.lookup');
dns.promises.resolve = () => blocked('dns.promises.resolve');
globalThis.fetch = () => Promise.reject(new Error('network blocked by block-network.cjs: fetch'));
