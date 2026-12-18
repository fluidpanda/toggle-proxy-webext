"use strict";

let tabId;
async function initializePopup() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  const data = await request("get-settings", { tabId });
  const container = data.containers.find(item => item.cookieStoreId === data.storeId);
  byId("context").replaceChildren(containerLabel(container, data.storeId === "firefox-private" ? "Private" : "No container"));
  const items = [{ id: null, name: "Direct connection" }, ...data.settings.profiles];
  const list = byId("profiles");
  list.replaceChildren();
  for (const profile of items) {
    const selected = (profile.id || null) === data.profileId;
    const button = element("button", {
      type: "button", className: "profile-item", "aria-pressed": String(selected)
    });
    const description = element("span", { className: "profile-name" }, profile.name);
    description.append(element("small", { className: "profile-timezone" }, timezoneLabel(profile)));
    button.append(description,
      element("span", { className: "check", "aria-hidden": "true" }, selected ? "✓" : ""));
    button.addEventListener("click", async () => {
      if (selected) { window.close(); return; }
      for (const item of list.querySelectorAll("button")) item.disabled = true;
      try {
        await request("select-profile", { storeId: data.storeId, tabId, profileId: profile.id });
        window.close();
      } catch (error) {
        showError(error.message);
        for (const item of list.querySelectorAll("button")) item.disabled = false;
      }
    });
    list.append(button);
  }
  if (data.warning) showError(data.warning);
}

function showError(message) {
  byId("status").textContent = message;
  byId("status").hidden = false;
}
byId("settings").addEventListener("click", async () => {
  await browser.runtime.openOptionsPage();
  window.close();
});
initializePopup().catch(error => showError(error.message));
