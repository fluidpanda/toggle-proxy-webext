"use strict";

let settings = emptySettings();
let containers = [];
let privateAccess = false;
let warning = "";
let startupError = "";
let revision = Date.now();
let timezoneScripts = [];
let timezoneSignature = "";
let mutationQueue = Promise.resolve();
const committedUrls = new Map();
const tabStores = new Map();
const pendingMoves = new Set();
const notices = new Map();
const requestRoutes = new Map();
const MENU_ROOT = "always-container";
const NETWORK = { urls: ["<all_urls>"] };
const WEB_NAVIGATION = { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] };

function logError(error, operation, message = error?.message || String(error)) {
  const errorStack = error?.stack || "(not supplied)";
  const reportingStack = new Error().stack || "(not available)";
  console.warn(
    `[Toggle Proxy] ${operation}: ${message}\nOriginal stack:\n${errorStack}\nReporting stack:\n${reportingStack}`,
    error
  );
}

function tellError(error, operation, message = error?.message || String(error)) {
  warning = message;
  logError(error, operation, message);
}

function storeForTab(tab) {
  return tab.cookieStoreId || (tab.incognito ? PRIVATE_STORE : DEFAULT_STORE);
}

async function storeForRequest(details) {
  if (details.cookieStoreId) return details.cookieStoreId;
  if (details.incognito) return PRIVATE_STORE;
  if (details.tabId >= 0) {
    if (tabStores.has(details.tabId)) return tabStores.get(details.tabId);
    try {
      const tab = await browser.tabs.get(details.tabId);
      const store = storeForTab(tab);
      tabStores.set(tab.id, store);
      return store;
    } catch (error) {
      // A closed tab may have an outstanding request.
    }
  }
  return DEFAULT_STORE;
}

function knownTargetStore(id) {
  return id === DEFAULT_STORE || containers.some(container => container.cookieStoreId === id);
}

function enqueue(task) {
  const operation = mutationQueue.then(task);
  // A rejected caller operation must not poison the queue or set a
  // global warning. Each caller handles its own errors.
  mutationQueue = operation.catch(() => {});
  return operation;
}

async function scanContainers() {
  try {
    containers = await browser.contextualIdentities.query({});
  } catch (error) {
    // Firefox permits users to disable containers in about:config.
    containers = [];
  }
}

async function updateIcon(tab) {
  if (tab.id === undefined) return;
  const storeId = storeForTab(tab);
  tabStores.set(tab.id, storeId);
  const profile = profileForStore(settings, storeId);
  const context = containers.find(container => container.cookieStoreId === storeId);
  let title = profile ? "Profile: " + profile.name : "Proxy: Direct connection";
  if (context) title = context.name + " - " + title;
  if (notices.has(tab.id)) title += "\n" + notices.get(tab.id);
  if (warning || startupError) title += "\n" + (startupError || warning);
  await Promise.allSettled([
    setIcon(tab.id, profile ? "manual" : "none"),
    browser.browserAction.setTitle({ tabId: tab.id, title })
  ]);
}

async function refreshIcons() {
  const tabs = await browser.tabs.query({});
  await Promise.allSettled(tabs.map(updateIcon));
}

function rememberTab(tab) {
  tabStores.set(tab.id, storeForTab(tab));
  if (tab.url && !committedUrls.has(tab.id)) committedUrls.set(tab.id, tab.url);
}

// -- Timezone registrations, scoped to the same cookie stores as proxy routing. --

function timezoneGroups(next) {
  const stores = [DEFAULT_STORE, ...containers.map(container => container.cookieStoreId)];
  if (privateAccess) stores.push(PRIVATE_STORE);
  const groups = new Map();
  for (const storeId of stores) {
    const policy = profilePolicy(profileForStore(next, storeId));
    if (!policy.timezone) continue;
    const key = JSON.stringify(policy);
    if (!groups.has(key)) groups.set(key, { policy, stores: [] });
    groups.get(key).stores.push(storeId);
  }
  return [...groups.values()];
}

async function registerTimezonePair(policy, stores, newRevision, handles) {
  const common = {
    matches: ["*://*/*"],
    cookieStoreId: stores,
    allFrames: true,
    matchOriginAsFallback: true,
    runAt: "document_start"
  };
  handles.push(await browser.contentScripts.register({
    ...common, world: "MAIN",
    js: [{ code: `(${installTimezone.toString()})(null, ${newRevision}, ${JSON.stringify(policy.timezone)});` }]
  }));
  handles.push(await browser.contentScripts.register({
    ...common, world: "ISOLATED",
    js: [{ code: `(${resolveDocumentTimezone.toString()})(${JSON.stringify(policy)}, ${newRevision}, true);` }]
  }));
}

async function executeTimezone(tabId, timezone, newRevision, frameId, origin) {
  return browser.scripting.executeScript({
    target: frameId === undefined ? { tabId, allFrames: true } : { tabId, frameIds: [frameId] },
    world: "MAIN",
    injectImmediately: true,
    func: installTimezone,
    args: origin === undefined ? [timezone, newRevision] : [timezone, newRevision, null, origin]
  });
}

async function refreshTabTimezone(tab, newRevision = revision) {
  if (newRevision !== revision || tab.id === undefined) return;
  // Extension documents do not need a timezone override. Firefox blocks injection there.
  if (tab.url?.startsWith("moz-extension:")) return;
  const policy = profilePolicy(profileForStore(settings, storeForTab(tab)));
  try {
    if (!policy.timezone) {
      await executeTimezone(tab.id, "", newRevision);
      return;
    }
    const frames = await browser.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      world: "ISOLATED", injectImmediately: true,
      func: resolveDocumentTimezone, args: [policy, newRevision]
    });
    if (revision !== newRevision) return;
    await Promise.allSettled(frames
      .filter(frame => typeof frame.result?.timezone === "string")
      .map(frame => executeTimezone(tab.id, frame.result.timezone, newRevision, frame.frameId, frame.result.origin)));
  } catch (error) {
    // Firefox does not allow content scripts on privileged or restricted pages.
  }
}

async function refreshTimezones(newRevision = revision) {
  const tabs = await browser.tabs.query({});
  await Promise.allSettled(tabs.map(tab => refreshTabTimezone(tab, newRevision)));
}

async function prepareTimezone(next) {
  const groups = timezoneGroups(next);
  const signature = JSON.stringify(groups);
  if (signature === timezoneSignature) return null;
  const handles = [];
  const newRevision = Math.max(Date.now(), revision + 1);
  try {
    for (const group of groups) {
      await registerTimezonePair(group.policy, group.stores, newRevision, handles);
    }
    return { handles, signature, newRevision };
  } catch (error) {
    await Promise.allSettled(handles.map(handle => handle.unregister()));
    throw error;
  }
}

async function finalizeTimezone(prepared) {
  if (!prepared) return;
  if (warning.startsWith("Timezone setup failed:")) warning = "";
  const previous = timezoneScripts;
  timezoneScripts = prepared.handles;
  timezoneSignature = prepared.signature;
  revision = prepared.newRevision;
  const results = await Promise.allSettled(previous.map(handle => handle.unregister()));
  if (results.some(result => result.status === "rejected")) {
    tellError(new Error("A previous timezone registration could not be removed. Reload affected tabs or restart Firefox."), "finalizeTimezone");
    // Retain failed handles so the next reconciliation can retry them.
    results.forEach((result, index) => {
      if (result.status === "rejected") timezoneScripts.push(previous[index]);
    });
  }
  void refreshTimezones().catch(error => tellError(error, "refreshTimezones"));
}

async function commit(next) {
  const prepared = await prepareTimezone(next);
  try {
    await browser.storage.local.set({ [SETTINGS_KEY]: next });
  } catch (error) {
    if (prepared) await Promise.allSettled(prepared.handles.map(handle => handle.unregister()));
    throw error;
  }
  settings = next;
  await finalizeTimezone(prepared);
  void refreshIcons().catch(error => tellError(error, "commit: refreshIcons"));
}

// -- Network routing. Explicitly exclude browser-defined fallback proxies. --

async function handleProxyRequest(details) {
  try {
    await ready;
    const storeId = await storeForRequest(details);
    // A cross-container navigation will be cancelled below. Resolve it
    // using the intended target profile even during the proxy lookup.
    const target = details.type === "main_frame" && !details.incognito &&
      storeId !== PRIVATE_STORE ? targetStoreForUrl(settings, details.url) : null;
    const routeStore = target && knownTargetStore(target) ? target : storeId;
    const proxy = proxyForUrl(settings, routeStore, details.url);
    if (details.requestId !== undefined) {
      if (requestRoutes.size >= 10000) requestRoutes.delete(requestRoutes.keys().next().value);
      requestRoutes.set(details.requestId, proxy);
    }
    return proxy ? [proxy, null] : null;
  } catch (error) {
    tellError(error, "handleProxyRequest");
    // The blocking webRequest handler below denies requests if startup fails.
    return null;
  }
}

function sameProxy(actual, expected) {
  if (!actual || actual.type === "direct") return false;
  const host = String(actual.host || "").replace(/^\[|\]$/g, "").toLowerCase();
  return actual.type === expected.type && host === expected.host.toLowerCase() &&
    Number(actual.port) === expected.port;
}

async function validateRequestRoute(details) {
  try {
    await ready;
    const expected = requestRoutes.has(details.requestId)
      ? requestRoutes.get(details.requestId)
      : proxyForUrl(settings, await storeForRequest(details), details.url);
    // Best-effort protection against Firefox's fallback to an unexpected proxy
    // or a direct HTTP connection. This is not a network-level kill switch.
    if (expected && !sameProxy(details.proxyInfo, expected)) {
      if (details.tabId >= 0) notices.set(details.tabId, "A request was blocked because its proxy did not match the profile.");
      return { cancel: true };
    }
    return {};
  } catch (error) {
    tellError(error, "validateRequestRoute");
    return { cancel: true };
  }
}

function forgetRequest(details) {
  requestRoutes.delete(details.requestId);
}

// -- Domain routing. Only GET navigations can safely be reopened. --

function isEmptyTab(url) {
  return !url || ["about:blank", "about:newtab", "about:home"].includes(url);
}

async function openInContainer(tab, url, target, closeSource = false, previousUrl) {
  const key = [tab.id, url, target].join("\n");
  if (pendingMoves.has(key)) return;
  pendingMoves.add(key);
  try {
    if (!knownTargetStore(target) || tab.incognito) throw new Error("The target container is unavailable.");
    await browser.tabs.create({
      url,
      cookieStoreId: target,
      windowId: tab.windowId,
      index: tab.index + 1,
      active: tab.active
    });
    const oldUrl = previousUrl || committedUrls.get(tab.id) || tab.url;
    if (closeSource || isEmptyTab(oldUrl)) {
      await browser.tabs.remove(tab.id).catch(() => {});
    } else {
      // Gecko normally leaves the existing document in place on cancellation.
      // Restore it only if the aborted navigation actually replaced the URL.
      setTimeout(async () => {
        try {
          const source = await browser.tabs.get(tab.id);
          const oldTarget = targetStoreForUrl(settings, oldUrl);
          if ((!oldTarget || oldTarget === storeForTab(source)) &&
              (source.url === url || source.url?.startsWith("about:neterror")) &&
              oldUrl !== url) {
            await browser.tabs.update(tab.id, { url: oldUrl });
          }
        } catch (error) {
          // The source tab may already have been closed.
        }
      }, 200);
    }
  } catch (error) {
    tellError(error, "openInContainer");
    notices.set(tab.id, "Could not open the assigned container.");
    void updateIcon(tab);
  } finally {
    pendingMoves.delete(key);
  }
}

async function interceptNavigation(details) {
  try {
    await ready;
    if (details.tabId < 0 || details.incognito) return {};
    const target = targetStoreForUrl(settings, details.url);
    if (!target || !knownTargetStore(target)) return {};
    const sourceStore = await storeForRequest(details);
    if (sourceStore === target || sourceStore === PRIVATE_STORE) return {};
    const tab = await browser.tabs.get(details.tabId);
    if (tab.incognito) return {};
    if (details.method !== "GET") {
      notices.set(tab.id, "A form submission was blocked because the destination belongs to another container. Open it there first.");
      void updateIcon(tab);
      return { cancel: true };
    }
    const previousUrl = committedUrls.get(tab.id) || tab.url;
    // Do not wait for the replacement navigation inside a blocking listener.
    setTimeout(() => void openInContainer(tab, details.url, target, false, previousUrl), 0);
    return { cancel: true };
  } catch (error) {
    tellError(error, "interceptNavigation");
    return { cancel: true };
  }
}

async function rebuildMenus() {
  await browser.menus.removeAll();
  browser.menus.create({ id: MENU_ROOT, title: "Always open in container", contexts: ["tab"] });
  browser.menus.create({
    id: "container:" + DEFAULT_STORE,
    parentId: MENU_ROOT, title: "No container", contexts: ["tab"]
  });
  if (containers.length) {
    browser.menus.create({ id: "container-separator", parentId: MENU_ROOT, type: "separator", contexts: ["tab"] });
  }
  for (const container of containers) {
    const item = {
      id: "container:" + container.cookieStoreId,
      parentId: MENU_ROOT, title: container.name, contexts: ["tab"]
    };
    browser.menus.create(item);
  }
  await browser.menus.update(MENU_ROOT, { enabled: true });
}

browser.menus.onShown.addListener(async (info, tab) => {
  if (!info.contexts.includes("tab")) return;
  const webUrl = /^https?:\/\//i.test(tab?.url || "");
  try {
    await browser.menus.update(MENU_ROOT, { enabled: Boolean(webUrl && !tab.incognito) });
    await browser.menus.refresh();
  } catch (error) {}
});

browser.menus.onClicked.addListener((info, tab) => {
  if (typeof info.menuItemId !== "string" || !info.menuItemId.startsWith("container:")) return;
  const target = info.menuItemId.slice("container:".length);
  void enqueue(async () => {
    await ready;
    if (!tab || tab.incognito || !knownTargetStore(target)) return;
    const url = new URL(tab.url);
    if (!["http:", "https:"].includes(url.protocol)) return;
    const next = structuredClone(settings);
    if (target === DEFAULT_STORE) {
      let changed;
      try {
        changed = unbindDomain(next, url.hostname);
      } catch (error) {
        notices.set(tab.id, error.message);
        void updateIcon(tab);
        return;
      }
      if (notices.delete(tab.id)) void updateIcon(tab);
      if (changed) await commit(next);
    } else {
      bindDomain(next, target, url.hostname);
      await commit(next);
    }
    if (storeForTab(tab) !== target) await openInContainer(tab, tab.url, target, true);
  }).catch(error => tellError(error, "menus.onClicked"));
});

// -- Popup and options API. All writes are serialized in the background. --

function snapshot(tab) {
  const storeId = tab ? storeForTab(tab) : DEFAULT_STORE;
  return {
    settings: structuredClone(settings),
    containers: structuredClone(containers),
    storeId,
    profileId: profileForStore(settings, storeId)?.id || null,
    privateAccess,
    warning: startupError || (tab && notices.get(tab.id)) || warning
  };
}

async function mutate(message) {
  const next = structuredClone(settings);
  switch (message.action) {
    case "save-profile": {
      const profile = normalizeProfile(message.profile);
      const index = next.profiles.findIndex(value => value.id === profile.id);
      if (index >= 0) next.profiles[index] = profile;
      else next.profiles.push(profile);
      await commit(next);
      return { id: profile.id };
    }
    case "delete-profile":
      deleteProfile(next, message.id);
      break;
    case "move-profile": {
      const index = next.profiles.findIndex(profile => profile.id === message.id);
      const target = index + (message.direction === -1 ? -1 : 1);
      if (index >= 0 && target >= 0 && target < next.profiles.length) {
        const [profile] = next.profiles.splice(index, 1);
        next.profiles.splice(target, 0, profile);
      }
      break;
    }
    case "select-profile": {
      let store = message.storeId;
      if (message.tabId !== undefined) {
        const tab = await browser.tabs.get(message.tabId);
        store = storeForTab(tab);
      }
      if (!isDefaultStore(store) && !knownTargetStore(store)) throw new Error("The container no longer exists.");
      if (message.profileId) {
        const profile = next.profiles.find(item => item.id === message.profileId);
        if (!profile) throw new Error("The proxy profile no longer exists.");
        normalizeProfile(profile);
      }
      assignProfile(next, store, message.profileId);
      if (message.tabId !== undefined) notices.delete(message.tabId);
      break;
    }
    case "bind-domain":
      if (isDefaultStore(message.storeId)) throw new Error("Choose a Firefox container.");
      if (!knownTargetStore(message.storeId)) throw new Error("The container no longer exists.");
      bindDomains(next, message.storeId, message.domain, message.previous);
      break;
    case "remove-domain":
      next.domains = next.domains.filter(rule => rule.storeId !== message.storeId || rule.domain !== message.domain);
      break;
    case "set-reload":
      next.reload = Boolean(message.value);
      break;
    default:
      throw new Error("Unknown request.");
  }
  await commit(next);
  if (message.action === "select-profile" && next.reload && message.tabId !== undefined) {
    await browser.tabs.reload(message.tabId, { bypassCache: true }).catch(error => tellError(error, "mutate: reload tab"));
  }
  return {};
}

browser.runtime.onMessage.addListener((message, sender) => {
  // Only the extension's own pages may read or change private configuration.
  if (!sender.url?.startsWith(browser.runtime.getURL("")) || !message?.action) return undefined;
  if (message.action === "get-settings") {
    return ready.then(async () => {
      const tab = message.tabId === undefined ? null : await browser.tabs.get(message.tabId);
      return { ok: true, ...snapshot(tab) };
    }).catch(error => ({ ok: false, error: error.message }));
  }
  return enqueue(async () => {
    await ready;
    const result = await mutate(message);
    return { ok: true, ...result, ...snapshot() };
  }).catch(error => ({ ok: false, error: error.message, field: error.field || null }));
});

// -- Lifecycle --

async function initialize() {
  try {
    const stored = await browser.storage.local.get();
    settings = migrateSettings(stored);
    privateAccess = await browser.extension.isAllowedIncognitoAccess();
    await scanContainers();

    // Remove the previous version's global manual proxy. Per-request rules now
    // replace it, and null means explicitly direct rather than a fallback.
    if (privateAccess) {
      const previous = await browser.proxy.settings.get({});
      if (previous.levelOfControl === "controlled_by_this_extension") {
        await browser.proxy.settings.clear({});
      }
    } else if (stored.currentState && stored.currentState !== "none") {
      warning = "Allow the extension in private windows to clear the previous version's global proxy and manage private connections.";
    }

    const tabs = await browser.tabs.query({});
    tabs.forEach(rememberTab);
    try {
      await commit(settings);
    } catch (error) {
      // Preserve the settings page and proxy routing if script registration fails.
      // The next successful configuration change retries timezone registration.
      await browser.storage.local.set({ [SETTINGS_KEY]: settings });
      tellError(error, "initialize: timezone setup", "Timezone setup failed: " + error.message);
    }
    await rebuildMenus().catch(error => tellError(error, "initialize: rebuildMenus"));
    try {
      const theme = await browser.theme.getCurrent();
      iconColor = theme.colors?.icons || (matchMedia("(prefers-color-scheme: dark)").matches ? "white" : "black");
    } catch (error) {
      tellError(error, "initialize: theme.getCurrent");
    }
    await refreshIcons();
  } catch (error) {
    startupError = error.message || String(error);
    tellError(error, "initialize");
    throw error;
  }
}

const ready = initialize();
ready.catch(() => {});

browser.proxy.onRequest.addListener(handleProxyRequest, NETWORK);
// Firefox may report internal errors without an associated request or tab.
browser.proxy.onError.addListener(error => logError(error, "proxy.onError"));
browser.webRequest.onBeforeRequest.addListener(interceptNavigation, WEB_NAVIGATION, ["blocking"]);
browser.webRequest.onBeforeSendHeaders.addListener(validateRequestRoute, NETWORK, ["blocking"]);
browser.webRequest.onCompleted.addListener(forgetRequest, NETWORK);
browser.webRequest.onErrorOccurred.addListener(forgetRequest, NETWORK);

browser.tabs.onCreated.addListener(tab => {
  if (!committedUrls.has(tab.id)) committedUrls.set(tab.id, "about:blank");
  rememberTab(tab);
  void ready.then(() => updateIcon(tab)).catch(() => {});
});
browser.tabs.onActivated.addListener(({tabId}) => {
  void ready.then(() => browser.tabs.get(tabId)).then(updateIcon).catch(() => {});
});
browser.tabs.onUpdated.addListener((tabId, change, tab) => {
  rememberTab(tab);
  if (change.status === "complete") {
    void ready.then(() => refreshTabTimezone(tab)).catch(() => {});
    void ready.then(() => updateIcon(tab)).catch(() => {});
  }
});
browser.tabs.onRemoved.addListener(tabId => {
  committedUrls.delete(tabId);
  tabStores.delete(tabId);
  notices.delete(tabId);
});
browser.webNavigation.onCommitted.addListener(details => {
  if (details.frameId === 0) {
    committedUrls.set(details.tabId, details.url);
    notices.delete(details.tabId);
  }
});
browser.theme.onUpdated.addListener(({theme}) => {
  iconColor = theme.colors?.icons || (matchMedia("(prefers-color-scheme: dark)").matches ? "white" : "black");
  void refreshIcons().catch(error => tellError(error, "theme.onUpdated"));
});

function onContainerChange(removedId) {
  void enqueue(async () => {
    await ready;
    await scanContainers();
    const next = structuredClone(settings);
    if (removedId) {
      next.bindings = next.bindings.filter(binding => binding.storeId !== removedId);
      next.domains = next.domains.filter(rule => rule.storeId !== removedId);
    }
    await commit(next);
    await rebuildMenus();
  }).catch(error => tellError(error, "onContainerChange"));
}
browser.contextualIdentities.onCreated.addListener(() => onContainerChange());
browser.contextualIdentities.onUpdated.addListener(() => onContainerChange());
browser.contextualIdentities.onRemoved.addListener(({contextualIdentity}) => onContainerChange(contextualIdentity.cookieStoreId));
