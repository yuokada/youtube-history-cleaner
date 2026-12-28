import { defineConfig } from "wxt";

export default defineConfig({
  zip: {
    name: "history-cleaner-for-youtube"
  },
  manifest: {
    name: "History One-Click & Shorts Cleaner for YouTube",
    permissions: ["activeTab"],
    icons: {
      16: "icons/icon16.png",
      48: "icons/icon48.png",
      128: "icons/icon128.png"
    },
    action: {
      default_title: "History Cleaner for YouTube",
      default_icon: {
        16: "icons/icon16.png",
        48: "icons/icon48.png"
      }
    }
  }
});
