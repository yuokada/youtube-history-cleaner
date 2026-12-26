import { defineConfig } from "wxt";

export default defineConfig({
  manifest: {
    name: "YouTube History One-Click & Shorts Cleaner",
    permissions: ["activeTab"],
    icons: {
      16: "icons/icon16.png",
      48: "icons/icon48.png",
      128: "icons/icon128.png"
    },
    action: {
      default_title: "YouTube History Cleaner",
      default_icon: {
        16: "icons/icon16.png",
        48: "icons/icon48.png"
      }
    }
  }
});
