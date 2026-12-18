"use strict";

// Run only in the isolated world. The page receives its effective timezone,
// never the user's proxy exclusion list.
function resolveDocumentTimezone(config, revision, publish = false, requestUrl = null) {
  function parseIp(host) {
    const literal = host.startsWith("[") && host.endsWith("]")
      ? host.slice(1, -1) : host;

    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(literal)) {
      const octets = literal.split(".").map(Number);
      if (octets.some(octet => octet > 255)) return null;
      const value = octets.reduce((result, octet) => (result << 8n) | BigInt(octet), 0n);
      // Firefox compares both address families as IPv6 (IPv4-mapped addresses).
      return { value: (0xffffn << 32n) | value, ipv4: true };
    }

    if (!literal.includes(":")) return null;
    try {
      // The URL parser validates and canonicalizes IPv6, including embedded IPv4.
      const normalized = new URL(`http://[${literal}]/`).hostname.slice(1, -1);
      const halves = normalized.split("::");
      const left = halves[0] ? halves[0].split(":") : [];
      const right = halves[1] ? halves[1].split(":") : [];
      const groups = halves.length === 2
        ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
        : left;
      const value = groups.reduce((result, group) => (result << 16n) | BigInt("0x" + group), 0n);
      return { value, ipv4: false };
    } catch (error) {
      return null;
    }
  }

  function isLoopback(host, ip) {
    if (ip) {
      if (ip.ipv4) return (ip.value & 0xff000000n) === 0x7f000000n;
      return ip.value === 1n;
    }
    const name = host.endsWith(".") ? host.slice(0, -1) : host;
    return name === "localhost" || name.endsWith(".localhost");
  }

  function parseRule(token) {
    // Match the native syntax: host[/prefix][:port], with bracketed IPv6.
    const match = /^(\[[^\]]+\]|[^:/\[\]]+)(?:\/([^:]+))?(?::([^:]+))?$/.exec(token);
    if (!match) return null;
    const [, name, prefix, port] = match;
    if (name.toLowerCase() === "<local>") return { local: true };

    const ip = parseIp(name);
    const rulePort = port && /^\d+$/.test(port) ? Number(port) : 0;
    if (ip) {
      let bits = prefix && /^\d+$/.test(prefix) ? Number(prefix) : 128;
      // The underlying Firefox proxy filter rejects a zero-length prefix.
      if (bits < 1 || bits > 128) return null;
      if (ip.ipv4 && bits <= 32) bits += 96;
      return { ip, bits, port: rulePort };
    }

    // Only the leading wildcard is recognized by Firefox.
    const domain = name.replace(/^\*/, "").toLowerCase();
    return domain ? { domain, port: rulePort } : null;
  }

  function bypassesProxy(url) {
    const host = url.hostname.toLowerCase();
    if (!host) return true;
    const port = Number(url.port || (["https:", "wss:"].includes(url.protocol) ? 443 : 80));
    const ip = parseIp(host);

    // Firefox bypasses loopback by default, regardless of the user list.
    if (isLoopback(host, ip)) return true;

    for (const token of config.passthrough.split(/[,\s]+/)) {
      if (!token) continue;
      const rule = parseRule(token);
      if (!rule) continue;
      if (rule.local) {
        if (!ip && !host.includes(".")) return true;
        continue;
      }
      if (rule.port && rule.port !== port) continue;
      if (rule.ip) {
        if (!ip) continue;
        const shift = BigInt(128 - rule.bits);
        if ((ip.value >> shift) === (rule.ip.value >> shift)) return true;
      } else if (!ip) {
        if (rule.domain.startsWith(".")) {
          if (host.endsWith(rule.domain)) return true;
        } else if (host === rule.domain || host.endsWith("." + rule.domain)) {
          return true;
        }
      }
    }
    return false;
  }

  function getDocumentUrl() {
    try {
      const url = new URL(location.href);
      if (url.protocol === "http:" || url.protocol === "https:") return url;

      // For inherited-origin documents, use the origin instead of a non-network URL.
      const origin = globalThis.origin || url.origin;
      if (origin && origin !== "null") {
        const inherited = new URL(origin);
        if (inherited.protocol === "http:" || inherited.protocol === "https:") return inherited;
      }
    } catch (error) {
      // A document without an identifiable network origin keeps the system timezone.
    }
    return null;
  }

  let url;
  if (requestUrl !== null) {
    try { url = new URL(requestUrl); } catch (error) { url = null; }
  } else {
    url = getDocumentUrl();
  }
  const bypass = !url || !["http:", "https:", "ws:", "wss:"].includes(url.protocol) ||
    (config.proxyType === "https" && !["https:", "wss:"].includes(url.protocol)) ||
    bypassesProxy(url);
  const timezone = bypass ? "" : config.timezone;

  if (publish) {
    // Either world may execute first. An immediate response and a request
    // listener handle both orders without messaging the background script.
    const request = "toggle-proxy-webext:timezone-request:" + revision;
    const response = "toggle-proxy-webext:timezone-response:" + revision;
    const send = () => document.dispatchEvent(new CustomEvent(response, { detail: timezone }));
    document.addEventListener(request, send, { once: true }, true);
    send();
  }
  return { timezone, bypass, origin: requestUrl === null ? (globalThis.origin || location.origin || "") : "" };
}
