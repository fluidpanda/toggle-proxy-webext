"use strict";

const byId = id => document.getElementById(id);

function element(tag, attributes = {}, text = "") {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === "className") node.className = value;
    else if (key === "type") node.type = value;
    else node.setAttribute(key, value);
  }
  if (text) node.textContent = text;
  return node;
}

async function request(action, data = {}) {
  const result = await browser.runtime.sendMessage({ action, ...data });
  if (!result?.ok) {
    const error = new Error(result?.error || "The background script did not respond.");
    error.field = result?.field || null;
    throw error;
  }
  return result;
}

function timezoneLabel(profile) {
  return profile.timezone || "System default";
}

function profileSummary(profile) {
  const connection = profile.type === "direct"
    ? "Direct connection"
    : profile.type.toUpperCase() + " · " + profile.host + ":" + profile.port;
  return connection + " · " + timezoneLabel(profile);
}

function profileSelect(profiles, selected) {
  const select = element("select");
  select.add(new Option("Direct connection", ""));
  for (const profile of profiles) select.add(new Option(profile.name, profile.id));
  select.value = selected || "";
  return select;
}

function containerLabel(container, fallback = "No container") {
  const label = element("span", { className: "container-label" });
  if (container) {
    const icon = element("span", { className: "container-icon", "aria-hidden": "true" });
    if (/^#[0-9a-f]{6}$/i.test(container.colorCode || "")) {
      icon.style.backgroundColor = container.colorCode;
    }
    if (/^resource:\/\/usercontext-content\/[a-z0-9_-]+\.svg$/i.test(container.iconUrl || "")) {
      icon.style.maskImage = 'url("' + container.iconUrl + '")';
    }
    label.append(icon, document.createTextNode(container.name));
  } else {
    label.append(element("span", { className: "default-icon", "aria-hidden": "true" }, "◉"),
      document.createTextNode(fallback));
  }
  return label;
}
