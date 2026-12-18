"use strict";

const SETTINGS_KEY = "settingsV1";
const DEFAULT_STORE = "firefox-default";
const PRIVATE_STORE = "firefox-private";
const PROFILE_TYPES = ["socks5", "socks4", "http", "https", "direct"];

class ValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}

function emptySettings() {
  return { profiles: [], defaultProfileId: null, bindings: [], domains: [], reload: false };
}

function normalizeHost(input) {
  const host = String(input || "").trim();
  if (!host || /[\s/@?#]/.test(host)) throw new Error("Enter a hostname or IP address, without a scheme.");
  if (host.includes(":") && !host.startsWith("[")) {
    return new URL("http://[" + host + "]/").hostname;
  }
  const url = new URL("http://" + host + "/");
  if (url.port || url.username || url.password) throw new Error("Enter the port separately.");
  return url.hostname;
}

function normalizeProfile(profile) {
  const name = String(profile.name || "").trim();
  if (!name) throw new ValidationError("name", "Enter a profile name.");
  const type = profile.type;
  if (!PROFILE_TYPES.includes(type)) throw new ValidationError("type", "Invalid proxy type.");
  const direct = type === "direct";
  let host = "";
  if (!direct) {
    try {
      host = normalizeHost(profile.host);
    } catch (error) {
      throw new ValidationError("host", "Enter a valid hostname or IP address, without a scheme or port.");
    }
  }
  const port = direct ? null : Number(profile.port);
  if (!direct && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new ValidationError("port", "Enter a port between 1 and 65535.");
  }
  const timezone = String(profile.timezone || "");
  if (timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    } catch (error) {
      throw new ValidationError("timezone", "Choose a valid timezone.");
    }
  }
  return {
    id: String(profile.id || crypto.randomUUID()),
    name, type, host, port,
    proxyDNS: !direct && profile.proxyDNS !== false,
    timezone,
    passthrough: String(profile.passthrough || "")
  };
}

function normalizeDomain(input) {
  let domain = String(input || "").trim().toLowerCase();
  const wildcard = domain.startsWith("*.");
  if (wildcard) domain = domain.slice(2);
  if (!domain || /[\s,/@?#*\\%]/.test(domain)) throw new Error("Enter a hostname or *.domain, without a URL.");
  if (domain.includes(":") && !/^\[[^\]]+\]$/.test(domain)) throw new Error("Domain rules cannot include a port.");
  let url;
  try {
    url = new URL("http://" + domain + "/");
  } catch (error) {
    throw new Error("Enter a valid hostname or IP address.");
  }
  if (url.port || url.username || url.password) throw new Error("Domain rules cannot include a port.");
  domain = url.hostname.replace(/\.$/, "");
  if (!domain.startsWith("[") && !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(domain)) {
    throw new Error("Enter a valid hostname or IP address.");
  }
  if (wildcard && (domain.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(domain))) {
    throw new Error("Wildcards require a domain name.");
  }
  return (wildcard ? "*." : "") + domain;
}

function migrateSettings(storage) {
  if (storage[SETTINGS_KEY]) {
    const saved = storage[SETTINGS_KEY];
    // Development builds allowed rules for ordinary tabs. Only real
    // container assignments are persistent in the release.
    return {
      ...saved,
      domains: saved.domains.filter(rule => !isDefaultStore(rule.storeId))
    };
  }
  const next = emptySettings();
  next.reload = Boolean(storage.reload);
  for (const [index, key] of ["proxy1", "proxy2"].entries()) {
    const old = storage[key];
    if (!old || typeof old !== "object" || !old.host) continue;
    try {
      next.profiles.push(normalizeProfile({
        ...old, id: key, name: "Proxy " + (index + 1), passthrough: storage.passthrough || ""
      }));
    } catch (error) {
      // Preserve a previously edited, incomplete slot so it can be repaired.
      next.profiles.push({
        ...old, id: key, name: "Proxy " + (index + 1),
        passthrough: storage.passthrough || "", timezone: old.timezone || ""
      });
    }
  }
  if (next.profiles.some(profile => profile.id === storage.currentState)) {
    next.defaultProfileId = storage.currentState;
  }
  return next;
}

function isDefaultStore(storeId) {
  return !storeId || storeId === DEFAULT_STORE || storeId === PRIVATE_STORE;
}

function profileForStore(settings, storeId) {
  const profileId = isDefaultStore(storeId) ? settings.defaultProfileId
    : settings.bindings.find(binding => binding.storeId === storeId)?.profileId;
  return settings.profiles.find(profile => profile.id === profileId) || null;
}

function assignProfile(settings, storeId, profileId) {
  if (profileId && !settings.profiles.some(profile => profile.id === profileId)) {
    throw new Error("The proxy profile no longer exists.");
  }
  if (isDefaultStore(storeId)) {
    settings.defaultProfileId = profileId || null;
  } else {
    settings.bindings = settings.bindings.filter(binding => binding.storeId !== storeId);
    if (profileId) settings.bindings.push({ storeId, profileId });
  }
}

function deleteProfile(settings, id) {
  settings.profiles = settings.profiles.filter(profile => profile.id !== id);
  if (settings.defaultProfileId === id) settings.defaultProfileId = null;
  settings.bindings = settings.bindings.filter(binding => binding.profileId !== id);
}

function normalizeDomainList(input) {
  const values = String(input || "").split(",").map(value => value.trim());
  if (values.some(value => !value)) {
    throw new ValidationError("domain", "Enter one or more domains separated by commas, without empty entries.");
  }
  const normalized = values.map(value => {
    try {
      return normalizeDomain(value);
    } catch (error) {
      throw new ValidationError("domain", 'Invalid domain "' + value + '": ' + error.message);
    }
  });
  return [...new Set(normalized)];
}

function bindDomains(settings, storeId, input, previous) {
  if (isDefaultStore(storeId)) throw new ValidationError("domain", "Choose a Firefox container.");
  // Validate the entire list before altering any rule, including the edited one.
  const domains = normalizeDomainList(input);
  const unique = new Set(domains);
  // The previous value is an exact stored key, even if an old build accepted
  // an invalid hostname. It must remain possible to repair such a rule.
  settings.domains = settings.domains.filter(rule =>
    !unique.has(rule.domain) && !(rule.storeId === storeId && rule.domain === previous));
  settings.domains.push(...domains.map(domain => ({ domain, storeId })));
  return domains;
}

function bindDomain(settings, storeId, input, previous) {
  return bindDomains(settings, storeId, normalizeDomain(input), previous)[0];
}

function unbindDomain(settings, input) {
  const domain = normalizeDomain(input);
  // Do not remove a wildcard for all its other matching hosts merely to
  // release one hostname. Removing an exact rule would also be ineffective
  // when a wildcard still routes the hostname to a container.
  const wildcard = settings.domains
    .filter(rule => rule.domain.startsWith("*.") && domain.endsWith(rule.domain.slice(1)))
    .sort((a, b) => b.domain.length - a.domain.length)[0];
  if (wildcard) {
    throw new Error("This hostname matches " + wildcard.domain +
      ". Edit or remove that wildcard in Settings before moving it to No container.");
  }
  const remaining = settings.domains.filter(rule => rule.domain !== domain);
  if (remaining.length === settings.domains.length) return false;
  settings.domains = remaining;
  return true;
}

function targetStoreForUrl(settings, url) {
  let host;
  try {
    const address = new URL(url);
    if (!["http:", "https:"].includes(address.protocol)) return null;
    host = address.hostname.toLowerCase().replace(/\.$/, "");
  } catch (error) {
    return null;
  }
  const exact = settings.domains.find(rule => rule.domain === host);
  if (exact) return exact.storeId;

  let match = null;
  for (const rule of settings.domains) {
    if (rule.domain.startsWith("*.") && host.endsWith(rule.domain.slice(1)) &&
        (!match || rule.domain.length > match.domain.length)) {
      match = rule;
    }
  }
  return match?.storeId || null;
}

function profilePolicy(profile) {
  return {
    timezone: profile?.timezone || "",
    passthrough: profile?.passthrough || "",
    proxyType: profile?.type || ""
  };
}

function proxyForUrl(settings, storeId, url) {
  const profile = profileForStore(settings, storeId);
  if (!profile || profile.type === "direct") return null;
  const policy = profilePolicy(profile);
  if (resolveDocumentTimezone(policy, 0, false, url).bypass) return null;
  const type = profile.type === "socks5" ? "socks"
    : profile.type === "socks4" ? "socks4" : "http";
  const proxy = { type, host: profile.host.replace(/^\[|\]$/g, ""), port: Number(profile.port) };
  if (type === "socks" || type === "socks4") proxy.proxyDNS = profile.proxyDNS !== false;
  return proxy;
}
