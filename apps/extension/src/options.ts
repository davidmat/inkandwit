/**
 * The options page: one switch that asks Chrome for every site, so the content script can show
 * highlights on saved pages without a click (decision 505). The background registers or removes
 * the content script when the permission changes.
 */
const EVERY_SITE = { origins: ["http://*/*", "https://*/*"] };

const box = document.getElementById("every-site") as HTMLInputElement;
const message = document.getElementById("status") as HTMLElement;

async function show(): Promise<void> {
  box.checked = await chrome.permissions.contains(EVERY_SITE);
}

box.addEventListener("change", async () => {
  message.textContent = "";
  try {
    const done = box.checked
      ? await chrome.permissions.request(EVERY_SITE)
      : await chrome.permissions.remove(EVERY_SITE);
    if (!done) message.textContent = "Chrome did not change the setting.";
  } catch (error) {
    message.textContent = (error as Error).message;
  }
  await show();
});

void show();

export {};
