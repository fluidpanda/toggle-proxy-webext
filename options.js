"use strict";

let data;
let editingId = null;
let dirty = false;
let rendering = false;
let domainErrorId = 0;
const profileFields = ["name", "type", "host", "port", "timezone"];

function setFieldError(input, output, message = "") {
  output.textContent = message;
  output.hidden = !message;
  input.setAttribute("aria-invalid", String(Boolean(message)));
}

function clearProfileError(field) {
  setFieldError(byId("profile-" + field), byId("profile-" + field + "-error"));
}

function clearProfileErrors() {
  profileFields.forEach(clearProfileError);
  byId("profile-error").hidden = true;
  byId("profile-error").textContent = "";
}

function showProfileError(error) {
  if (profileFields.includes(error.field)) {
    setFieldError(byId("profile-" + error.field), byId("profile-" + error.field + "-error"), error.message);
  } else {
    byId("profile-error").textContent = error.message;
    byId("profile-error").hidden = false;
  }
}

function showStatus(message = "") {
  byId("status").hidden = !message;
  byId("status").textContent = message;
}

function timezoneOptions(saved = "") {
  const select = byId("profile-timezone");
  select.replaceChildren(new Option("System default", ""));
  const zones = [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone"), ...(saved ? [saved] : [])])].sort();
  for (const zone of zones) select.add(new Option(zone, zone));
  select.value = saved;
}

function updateConnectionFields() {
  const type = byId("profile-type").value;
  const direct = type === "direct";
  for (const field of ["host", "port"]) {
    byId(field + "-row").hidden = direct;
    byId("profile-" + field).disabled = direct;
  }
  const proxyDNS = ["socks4", "socks5"].includes(type);
  byId("dns-row").hidden = !proxyDNS;
  byId("profile-dns").disabled = !proxyDNS;
  byId("passthrough-label").textContent = direct ? "No timezone override for" : "No proxy for";
}

function canDiscard() {
  return !dirty || window.confirm("Discard unsaved profile changes?");
}

function openEditor(profile = null) {
  if (!canDiscard()) return;
  clearProfileErrors();
  editingId = profile?.id || null;
  byId("profile-form").hidden = false;
  byId("editor-title").textContent = profile ? "Edit profile" : "New profile";
  byId("profile-name").value = profile?.name || "";
  byId("profile-type").value = profile?.type || "socks5";
  byId("profile-host").value = profile?.host || "";
  byId("profile-port").value = profile?.port || 1080;
  byId("profile-dns").checked = profile?.proxyDNS !== false;
  byId("profile-passthrough").value = profile?.passthrough || "";
  timezoneOptions(profile?.timezone || "");
  updateConnectionFields();
  dirty = false;
  renderProfiles();
  byId("profile-name").focus();
}

function closeEditor() {
  if (!canDiscard()) return;
  clearProfileErrors();
  editingId = null;
  dirty = false;
  byId("profile-form").hidden = true;
  renderProfiles();
}

async function perform(action, payload, onError = error => showStatus(error.message)) {
  try {
    const result = await request(action, payload);
    data = result;
    showStatus(result.warning || "");
    render();
    return result;
  } catch (error) {
    onError(error);
    return null;
  }
}

function smallButton(label, title, action) {
  const button = element("button", { type: "button", className: "icon-button", title, "aria-label": title }, label);
  button.addEventListener("click", action);
  return button;
}

function renderProfiles() {
  const list = byId("profile-list");
  list.replaceChildren();
  const profiles = data.settings.profiles;
  if (!profiles.length) {
    list.append(element("p", { className: "empty" }, "No proxy profiles. Add a profile to get started."));
  }
  profiles.forEach((profile, index) => {
    const row = element("div", { className: "profile-row" + (editingId === profile.id ? " selected" : "") });
    const description = element("button", { type: "button", className: "profile-description" });
    description.append(element("strong", {}, profile.name),
      element("small", {}, profileSummary(profile)));
    description.addEventListener("click", () => openEditor(profile));
    const up = smallButton("↑", "Move up", () => perform("move-profile", { id: profile.id, direction: -1 }));
    const down = smallButton("↓", "Move down", () => perform("move-profile", { id: profile.id, direction: 1 }));
    up.disabled = index === 0;
    down.disabled = index === profiles.length - 1;
    const remove = smallButton("Delete", "Delete " + profile.name, async () => {
      if (!window.confirm("Delete profile " + profile.name + "? Its assignments will use Direct connection.")) return;
      if (editingId === profile.id) {
        editingId = null; dirty = false; byId("profile-form").hidden = true;
      }
      await perform("delete-profile", { id: profile.id });
    });
    row.append(description, up, down, remove);
    list.append(row);
  });
}

function domainRow(storeId, domain = "") {
  const row = element("form", { className: "domain-row", novalidate: "" });
  const errorId = "domain-error-" + (++domainErrorId);
  const input = element("input", { type: "text", spellcheck: "false",
    placeholder: "example.com, *.example.net", "aria-label": "Domains",
    "aria-describedby": errorId, required: "" });
  input.value = domain;
  const save = element("button", { type: "submit", className: "icon-button" }, domain ? "Save" : "Add");
  const errorMessage = element("p", { id: errorId, className: "field-error", role: "alert" });
  errorMessage.hidden = true;
  input.addEventListener("input", () => setFieldError(input, errorMessage));
  row.addEventListener("submit", async event => {
    event.preventDefault();
    if (save.disabled) return;
    const submitted = input.value;
    setFieldError(input, errorMessage);
    save.disabled = true;
    try {
      await perform("bind-domain", { storeId, domain: submitted, previous: domain || null }, error => {
        if (input.value === submitted) setFieldError(input, errorMessage, error.message);
      });
    } finally {
      save.disabled = false;
    }
  });
  row.append(input, save);
  if (domain) {
    row.append(smallButton("Remove", "Remove " + domain, () => perform("remove-domain", { storeId, domain })));
  }
  row.append(errorMessage);
  return row;
}

function renderContainers() {
  const list = byId("container-list");
  list.replaceChildren();
  const contexts = [null, ...data.containers];
  for (const container of contexts) {
    const storeId = container?.cookieStoreId || "firefox-default";
    const selected = container
      ? data.settings.bindings.find(binding => binding.storeId === storeId)?.profileId
      : data.settings.defaultProfileId;
    const panel = element("div", { className: "panel" });
    const heading = element("div", { className: "container-heading" });
    const select = profileSelect(data.settings.profiles, selected);
    select.setAttribute("aria-label", (container?.name || "No container") + " proxy profile");
    select.addEventListener("change", async () => {
      select.disabled = true;
      if (!await perform("select-profile", { storeId, profileId: select.value || null })) {
        select.value = selected || "";
        select.disabled = false;
      }
    });
    heading.append(containerLabel(container), select);
    panel.append(heading);
    if (container) {
      panel.append(element("div", { className: "domain-heading" }, "Assigned domains"));
      const domains = data.settings.domains.filter(rule => rule.storeId === storeId)
        .map(rule => rule.domain).sort();
      domains.forEach(domain => panel.append(domainRow(storeId, domain)));
      panel.append(domainRow(storeId));
    }
    list.append(panel);
  }
  if (!data.containers.length) {
    list.append(element("p", { className: "muted" }, "Create containers in Firefox to assign profiles and domains."));
  }
}

function render() {
  rendering = true;
  byId("reload").checked = data.settings.reload;
  renderProfiles();
  renderContainers();
  rendering = false;
}

async function refresh() {
  try {
    data = await request("get-settings");
    render();
    showStatus(data.warning || "");
  } catch (error) {
    showStatus(error.message);
  }
}

byId("add-profile").addEventListener("click", () => openEditor());
byId("cancel-edit").addEventListener("click", closeEditor);
byId("profile-type").addEventListener("change", () => {
  updateConnectionFields();
  clearProfileError("type");
  clearProfileError("host");
  clearProfileError("port");
});
for (const field of profileFields) {
  byId("profile-" + field).addEventListener("input", () => clearProfileError(field));
}
byId("profile-form").addEventListener("input", () => {
  if (!rendering) dirty = true;
  byId("profile-error").hidden = true;
  byId("profile-error").textContent = "";
});
byId("profile-form").addEventListener("submit", async event => {
  event.preventDefault();
  clearProfileErrors();
  const result = await perform("save-profile", {
    profile: {
      id: editingId, name: byId("profile-name").value, type: byId("profile-type").value,
      host: byId("profile-host").value, port: Number(byId("profile-port").value),
      proxyDNS: byId("profile-dns").checked, timezone: byId("profile-timezone").value,
      passthrough: byId("profile-passthrough").value
    }
  }, showProfileError);
  if (result) {
    editingId = null; dirty = false;
    byId("profile-form").hidden = true;
    renderProfiles();
  }
});
byId("reload").addEventListener("change", () => perform("set-reload", { value: byId("reload").checked }));
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settingsV1) void refresh();
});
for (const name of ["onCreated", "onUpdated", "onRemoved"]) {
  browser.contextualIdentities[name].addListener(() => setTimeout(refresh, 150));
}
refresh();
