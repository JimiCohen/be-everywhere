// The network edge of a LOCAL first-post proof run (D-163). Loaded into the
// backend, the worker and the web server with NODE_OPTIONS=--require.
//
// The app's code runs unchanged, its guard against private addresses
// included. This file only decides where a connection ends up:
//  1. the stand-in's names resolve to 203.0.113.10, a documentation address
//     (RFC 5737) that no machine on the internet has and the app's guard allows;
//  2. a connection to one of those names lands on the stand-in on this Mac;
//  3. every other connection that would leave this Mac is refused, and both
//     kinds are written to a log. So a run cannot reach a real platform.
const dns = require('node:dns');
const net = require('node:net');
const fs = require('node:fs');

const HOSTS = (process.env.STANDIN_HOSTS || '')
  .split(',')
  .map((name) => name.trim().toLowerCase())
  .filter(Boolean);
const PORT = Number(process.env.STANDIN_PORT);
const LOG = process.env.STANDIN_EDGE_LOG;
const DOCUMENTATION_ADDRESS = '203.0.113.10';

if (!HOSTS.length || !PORT || !LOG) {
  throw new Error('edge.cjs needs STANDIN_HOSTS, STANDIN_PORT and STANDIN_EDGE_LOG');
}

const note = (line) => {
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} pid=${process.pid} ${line}\n`);
  } catch {
    // the log is evidence, not a reason to stop the app
  }
};
const bare = (host) => String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const standIn = (host) => HOSTS.includes(bare(host));
const thisMac = (host) => {
  const name = bare(host);
  return !name || name === 'localhost' || name === '::1' || name === '0.0.0.0' || name === '::' || /^127\./.test(name);
};
const refused = (code, host, port) =>
  Object.assign(new Error(`${code} ${host}${port ? `:${port}` : ''} (refused by the local proof edge)`), {
    code,
    hostname: host,
    address: host,
    port,
  });

const realLookup = dns.lookup;
dns.lookup = function lookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  const all = !!options && typeof options === 'object' && options.all;
  if (standIn(hostname)) {
    return process.nextTick(() =>
      all ? callback(null, [{ address: DOCUMENTATION_ADDRESS, family: 4 }]) : callback(null, DOCUMENTATION_ADDRESS, 4)
    );
  }
  if (!thisMac(hostname) && !net.isIP(bare(hostname))) {
    note(`REFUSED lookup ${hostname}`);
    return process.nextTick(() => callback(refused('ENOTFOUND', hostname)));
  }
  return realLookup.call(dns, hostname, options, callback);
};

const realLookupPromise = dns.promises.lookup;
dns.promises.lookup = async function lookup(hostname, options) {
  const all = !!options && typeof options === 'object' && options.all;
  if (standIn(hostname)) {
    return all ? [{ address: DOCUMENTATION_ADDRESS, family: 4 }] : { address: DOCUMENTATION_ADDRESS, family: 4 };
  }
  if (!thisMac(hostname) && !net.isIP(bare(hostname))) {
    note(`REFUSED lookup ${hostname}`);
    throw refused('ENOTFOUND', hostname);
  }
  return realLookupPromise.call(dns.promises, hostname, options);
};

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  // net.connect and tls.connect hand over [options, callback]; callers may also pass options, or (port, host)
  let options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof options === 'number' || (typeof options === 'string' && /^\d+$/.test(options))) {
    options = { port: Number(options), host: typeof args[1] === 'string' ? args[1] : undefined };
    args = [options, args.find((arg) => typeof arg === 'function')].filter(Boolean);
  }
  if (!options || typeof options !== 'object' || options.path) {
    return realConnect.apply(this, args);
  }

  if (standIn(options.host)) {
    // the app's own lookup runs first, guard and all; only its answer is brought home
    const appLookup = options.lookup || dns.lookup;
    const home = (address) => (address === DOCUMENTATION_ADDRESS ? '127.0.0.1' : address);
    note(`to the stand-in ${bare(options.host)}:${options.port}`);
    options.port = PORT;
    options.lookup = (hostname, lookupOptions, callback) =>
      appLookup(hostname, lookupOptions, (error, address, family) => {
        if (error) return callback(error, address, family);
        if (Array.isArray(address)) {
          return callback(null, address.map((entry) => ({ ...entry, address: home(entry.address) })), family);
        }
        return callback(null, home(address), family);
      });
    return realConnect.apply(this, args);
  }

  if (!thisMac(options.host)) {
    note(`REFUSED connect ${bare(options.host)}:${options.port}`);
    process.nextTick(() => this.destroy(refused('ECONNREFUSED', bare(options.host), options.port)));
    return this;
  }
  return realConnect.apply(this, args);
};

note(`edge loaded: ${HOSTS.join(', ')} -> 127.0.0.1:${PORT}`);
