import { browser } from "wxt/browser";

const historyUrl = "https://www.youtube.com/feed/history";

async function initializePopup() {
  const openButton = document.querySelector<HTMLButtonElement>("#open-history-btn");
  const quickActions = document.querySelector<HTMLElement>("#quick-actions");
  const description = document.querySelector<HTMLElement>("#desc");
  if (!openButton || !quickActions || !description) return;

  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;

  if (tabId !== undefined && tab?.url?.startsWith(historyUrl)) {
    openButton.style.display = "none";
    quickActions.style.display = "block";
    description.textContent = "再生履歴ページを開いています。以下からショート一括削除をすぐ実行できます：";

    for (const button of quickActions.querySelectorAll<HTMLButtonElement>("button[data-preset]")) {
      button.addEventListener("click", async () => {
        try {
          await browser.tabs.sendMessage(tabId, {
            type: "YTHC_RUN_PRESET",
            preset: button.dataset.preset
          });
        } catch {
          void browser.tabs.reload(tabId);
        } finally {
          window.close();
        }
      });
    }
    return;
  }

  openButton.addEventListener("click", () => {
    void browser.tabs.create({ url: historyUrl });
    window.close();
  });
}

void initializePopup();
