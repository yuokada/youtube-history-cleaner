import { defineContentScript } from "wxt/utils/define-content-script";
import { startHistoryCleaner } from "./history-cleaner.js";
import "./style.css";

export default defineContentScript({
  matches: ["https://www.youtube.com/*"],
  runAt: "document_idle",
  main() {
    startHistoryCleaner();
  }
});
