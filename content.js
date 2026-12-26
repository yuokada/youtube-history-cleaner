(() => {
  'use strict';

  const REMOVE_LABELS = ['再生履歴から削除', 'Remove from watch history'];
  const MENU_BUTTON_SELECTOR = [
    'button:not([data-ythc-btn])[aria-label="その他の操作"]',
    'button:not([data-ythc-btn])[aria-label="Action menu"]',
    'ytd-menu-renderer button:not([data-ythc-btn])'
  ].join(', ');

  const SHORTS_CARD_SELECTOR = [
    'ytm-shorts-lockup-view-model-v2',
    'ytm-shorts-lockup-view-model',
    'ytd-reel-item-renderer'
  ].join(', ');

  const ROW_ITEM_SELECTOR = [
    'yt-lockup-view-model',
    'ytd-video-renderer'
  ].join(', ');

  const JP_WEEKDAYS = {
    '日曜日': 0,
    '月曜日': 1,
    '火曜日': 2,
    '水曜日': 3,
    '木曜日': 4,
    '金曜日': 5,
    '土曜日': 6
  };

  const EN_WEEKDAYS = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6
  };

  const EN_MONTHS = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
  };

  let deleteQueue = Promise.resolve();
  let activeQueueCount = 0;
  let bulkRunning = false;
  let bulkStopRequested = false;
  let currentPreset = 'week'; // 'today' | 'week' | 'month' | 'days30' | 'custom'
  let enhanceScheduled = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function isHistoryPage() {
    return location.pathname.startsWith('/feed/history');
  }

  function getHistoryRoot() {
    if (!isHistoryPage()) return null;
    return document.querySelector('ytd-browse[page-subtype="history"]');
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  function addDays(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  }

  function formatDateYMD(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDateJP(date) {
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  }

  function toHalfWidthDigits(str) {
    return str.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  }

  /**
   * Parses YouTube watch history date headings (Japanese & English) into a local start-of-day Date.
   */
  function parseHistoryDateHeading(rawText, now = new Date()) {
    if (!rawText) return null;
    const text = toHalfWidthDigits(rawText).trim();
    if (!text) return null;

    const today = startOfDay(now);

    if (text === '今日' || /^today$/i.test(text)) {
      return today;
    }
    if (text === '昨日' || /^yesterday$/i.test(text)) {
      return addDays(today, -1);
    }

    if (Object.prototype.hasOwnProperty.call(JP_WEEKDAYS, text)) {
      const targetDow = JP_WEEKDAYS[text];
      let diff = (today.getDay() - targetDow + 7) % 7;
      if (diff === 0) diff = 7;
      return addDays(today, -diff);
    }

    const lower = text.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(EN_WEEKDAYS, lower)) {
      const targetDow = EN_WEEKDAYS[lower];
      let diff = (today.getDay() - targetDow + 7) % 7;
      if (diff === 0) diff = 7;
      return addDays(today, -diff);
    }

    // YYYY年M月D日 or YYYY/M/D (with optional weekday suffix like "(日)")
    let m = text.match(
      /^(\d{4})\s*[年/-]\s*(\d{1,2})\s*[月/-]?\s*(\d{1,2})\s*日?(?:\s*[（(][^）)]*[)）])?$/
    );
    if (m) {
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }

    // M月D日 (no year, with optional weekday suffix)
    m = text.match(/^(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*[（(][^）)]*[)）])?$/);
    if (m) {
      const month = Number(m[1]);
      const day = Number(m[2]);
      let candidate = new Date(today.getFullYear(), month - 1, day);
      if (candidate.getTime() > today.getTime() + 86400000) {
        candidate = new Date(today.getFullYear() - 1, month - 1, day);
      }
      return candidate;
    }

    // English "Dec 19" or "Dec 19, 2025"
    m = text.match(/^([A-Za-z]{3,9})\s+(\d{1,2})(?:,\s*(\d{4}))?$/);
    if (m) {
      const monKey = m[1].slice(0, 3).toLowerCase();
      if (EN_MONTHS[monKey]) {
        const month = EN_MONTHS[monKey];
        const day = Number(m[2]);
        if (m[3]) {
          return new Date(Number(m[3]), month - 1, day);
        }
        let candidate = new Date(today.getFullYear(), month - 1, day);
        if (candidate.getTime() > today.getTime() + 86400000) {
          candidate = new Date(today.getFullYear() - 1, month - 1, day);
        }
        return candidate;
      }
    }

    return null;
  }

  /**
   * Extracts the date heading text of a ytd-item-section-renderer (ignoring shelf headings like "ショート"
   * and video/short titles). Note: do NOT use el.closest('#contents') because ytd-section-list-renderer
   * wraps all ytd-item-section-renderer elements inside an outer #contents container.
   */
  function getSectionDateHeadingText(sectionEl) {
    const candidates = sectionEl.querySelectorAll(
      'ytd-item-section-header-renderer #title, #header #title, #header h2, #title, h2, [role="heading"]'
    );
    for (const el of candidates) {
      if (el.closest('ytd-reel-shelf-renderer')) continue;
      if (el.closest(ROW_ITEM_SELECTOR) || el.closest(SHORTS_CARD_SELECTOR)) continue;
      const raw = (el.innerText || el.textContent || '').trim();
      if (!raw) continue;
      const lines = raw
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const line of lines) {
        if (parseHistoryDateHeading(line)) {
          return line;
        }
      }
    }
    return '';
  }

  function getMenuButton(itemEl) {
    return itemEl.querySelector(MENU_BUTTON_SELECTOR);
  }

  function isLiveShortCard(cardEl) {
    if (!cardEl || !cardEl.isConnected) return false;
    if (cardEl.dataset.ythcDeleted === '1') return false;
    if (!getMenuButton(cardEl)) return false;
    const hasLink = Boolean(cardEl.querySelector('a[href*="/shorts/"]'));
    const text = (cardEl.innerText || '').trim();
    return hasLink || text.length > 0;
  }

  function isStandaloneShortRow(rowEl) {
    if (!rowEl || rowEl.closest('ytd-reel-shelf-renderer')) return false;
    const hasShortLink = Boolean(rowEl.querySelector('a[href*="/shorts/"]'));
    const hasWatchLink = Boolean(rowEl.querySelector('a[href*="/watch?"]'));
    return hasShortLink && !hasWatchLink;
  }

  function getOutermostShortCards(root) {
    const raw = Array.from(root.querySelectorAll(SHORTS_CARD_SELECTOR));
    return raw.filter((el) => !el.parentElement?.closest(SHORTS_CARD_SELECTOR));
  }

  function getOutermostRowItems(root) {
    const raw = Array.from(root.querySelectorAll(ROW_ITEM_SELECTOR));
    return raw.filter((el) => {
      if (el.closest('ytd-reel-shelf-renderer')) return false;
      if (el.closest(SHORTS_CARD_SELECTOR)) return false;
      if (el.parentElement?.closest(ROW_ITEM_SELECTOR)) return false;
      const hasMediaLink = Boolean(el.querySelector('a[href*="/watch?"], a[href*="/shorts/"]'));
      return hasMediaLink && Boolean(getMenuButton(el));
    });
  }

  function getVisibleOpenDropdown() {
    const dropdowns = document.querySelectorAll('ytd-popup-container tp-yt-iron-dropdown');
    for (const dd of dropdowns) {
      if (dd.getAttribute('aria-hidden') === 'true') continue;
      const style = window.getComputedStyle(dd);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      return dd;
    }
    return null;
  }

  async function closeAnyOpenDropdown() {
    const dd = getVisibleOpenDropdown();
    if (!dd) return;
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })
    );
    document.body.click();
    const start = Date.now();
    while (Date.now() - start < 500) {
      if (!getVisibleOpenDropdown()) break;
      await sleep(25);
    }
  }

  function findRemoveMenuItem(dropdownEl) {
    const items = dropdownEl.querySelectorAll(
      'yt-list-item-view-model, ytd-menu-service-item-renderer, tp-yt-paper-item, [role="menuitem"]'
    );
    for (const item of items) {
      const txt = (item.textContent || '').trim();
      if (REMOVE_LABELS.some((label) => txt === label || txt.includes(label))) {
        return item.querySelector('button, tp-yt-paper-item, a') || item;
      }
    }
    return null;
  }

  /**
   * Core single-item deletion via YouTube's action menu ("再生履歴から削除").
   */
  async function performSingleDelete(itemEl) {
    if (!itemEl || !itemEl.isConnected || itemEl.dataset.ythcDeleted === '1') {
      return false;
    }
    const menuBtn = getMenuButton(itemEl);
    if (!menuBtn) return false;

    itemEl.classList.add('ythc-item-deleting');
    document.documentElement.classList.add('ythc-silent-menu');

    try {
      await closeAnyOpenDropdown();

      // Ensure horizontal shelf cards or off-edge items are scrolled cleanly into view first
      itemEl.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'center' });
      await sleep(65);

      menuBtn.click();

      let dropdown = null;
      let removeTarget = null;
      const waitStart = Date.now();
      while (Date.now() - waitStart < 2400) {
        dropdown = getVisibleOpenDropdown();
        if (dropdown) {
          removeTarget = findRemoveMenuItem(dropdown);
          if (removeTarget) break;
        }
        await sleep(25);
      }

      if (!removeTarget) {
        await closeAnyOpenDropdown();
        itemEl.classList.remove('ythc-item-deleting');
        return false;
      }

      removeTarget.click();

      const closeStart = Date.now();
      while (Date.now() - closeStart < 1200) {
        if (!getVisibleOpenDropdown()) break;
        await sleep(25);
      }
      await sleep(65);

      itemEl.dataset.ythcDeleted = '1';
      itemEl.classList.remove('ythc-item-deleting');
      itemEl.classList.add('ythc-item-deleted');
      const ownBtn = itemEl.querySelector('.ythc-oneclick-btn');
      if (ownBtn) {
        ownBtn.textContent = '✓';
        ownBtn.disabled = true;
      }
      return true;
    } catch (err) {
      console.warn('[YTHC] Failed to delete item:', err);
      itemEl.classList.remove('ythc-item-deleting');
      await closeAnyOpenDropdown();
      return false;
    }
  }

  /**
   * Enqueues an individual 1-click deletion so rapid clicks never collide on YouTube's shared popup menu.
   */
  function enqueueOneClickDelete(itemEl, btnEl) {
    if (itemEl.dataset.ythcDeleted === '1' || itemEl.dataset.ythcQueued === '1') return;
    itemEl.dataset.ythcQueued = '1';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = '…';
    }
    itemEl.classList.add('ythc-item-deleting');

    activeQueueCount++;
    deleteQueue = deleteQueue
      .then(async () => {
        const ok = await performSingleDelete(itemEl);
        if (!ok && btnEl && itemEl.dataset.ythcDeleted !== '1') {
          delete itemEl.dataset.ythcQueued;
          btnEl.disabled = false;
          btnEl.textContent = '✕';
        }
      })
      .finally(() => {
        activeQueueCount--;
        if (activeQueueCount === 0 && !bulkRunning) {
          document.documentElement.classList.remove('ythc-silent-menu');
        }
      });
  }

  /**
   * Deletes all Shorts inside a single ytd-reel-shelf-renderer, automatically clicking "次へ" to load hidden cards.
   */
  async function deleteAllShortsInShelf(shelfEl, onItemDeleted) {
    let deletedInShelf = 0;
    let safetyRounds = 0;

    while (safetyRounds < 30 && !bulkStopRequested) {
      safetyRounds++;
      const cards = getOutermostShortCards(shelfEl).filter(isLiveShortCard);

      if (cards.length > 0) {
        let deletedThisPass = 0;
        for (const card of cards) {
          if (bulkStopRequested) break;
          const ok = await performSingleDelete(card);
          if (ok) {
            deletedInShelf++;
            deletedThisPass++;
            if (onItemDeleted) onItemDeleted(deletedInShelf);
          }
        }
        if (deletedThisPass > 0) {
          continue;
        }
      }

      // Check if carousel has a "次へ" / "Next" pagination button that loads more Shorts
      const nextBtn = shelfEl.querySelector(
        'button[aria-label="次へ"], button[aria-label="Next"], #right-arrow button'
      );
      const nextVisible =
        nextBtn &&
        nextBtn.offsetParent !== null &&
        !nextBtn.disabled &&
        nextBtn.getAttribute('aria-disabled') !== 'true';

      if (!nextVisible) break;

      const beforeTotal = getOutermostShortCards(shelfEl).length;
      nextBtn.click();
      await sleep(450);
      const afterCards = getOutermostShortCards(shelfEl);
      const remainingLive = afterCards.filter(isLiveShortCard);
      if (afterCards.length <= beforeTotal && remainingLive.length === 0) {
        break;
      }
    }

    if (!bulkStopRequested && getOutermostShortCards(shelfEl).filter(isLiveShortCard).length === 0) {
      shelfEl.dataset.ythcShelfCleared = '1';
      shelfEl.style.display = 'none';
    }

    return deletedInShelf;
  }

  function findStandaloneShortRowsInSection(sectionEl) {
    const links = sectionEl.querySelectorAll('a[href*="/shorts/"]');
    const rows = new Set();
    for (const link of links) {
      if (link.closest('ytd-reel-shelf-renderer')) continue;
      if (link.closest(SHORTS_CARD_SELECTOR)) continue;

      let row = link.closest(ROW_ITEM_SELECTOR);
      if (!row) {
        // Fallback: climb to direct child of section's #contents that has an action menu button
        let cur = link.parentElement;
        while (cur && cur !== sectionEl) {
          if (cur.parentElement?.id === 'contents' && sectionEl.contains(cur.parentElement)) {
            row = cur;
            break;
          }
          cur = cur.parentElement;
        }
      }

      if (
        row &&
        row.dataset.ythcDeleted !== '1' &&
        !row.querySelector('a[href*="/watch?"]') &&
        Boolean(getMenuButton(row))
      ) {
        rows.add(row);
      }
    }
    return Array.from(rows);
  }

  function getFeedProgressSnapshot(root) {
    const sections = root.querySelectorAll('ytd-item-section-renderer').length;
    const items = root.querySelectorAll(
      'yt-lockup-view-model, ytd-video-renderer, ytm-shorts-lockup-view-model-v2, ytm-shorts-lockup-view-model, ytd-reel-shelf-renderer'
    ).length;
    const ytApp = document.querySelector('ytd-app');
    const height = Math.max(
      document.scrollingElement?.scrollHeight || 0,
      document.documentElement?.scrollHeight || 0,
      document.body?.scrollHeight || 0,
      ytApp?.scrollHeight || 0,
      root.scrollHeight || 0
    );
    return { sections, items, height };
  }

  function scrollFeedToBottom(root) {
    const conts = root.querySelectorAll('ytd-continuation-item-renderer');
    const lastCont = conts[conts.length - 1];
    const sections = root.querySelectorAll('ytd-item-section-renderer');
    const lastSec = sections[sections.length - 1];

    if (lastCont) {
      lastCont.scrollIntoView({ behavior: 'instant', block: 'center' });
    } else if (lastSec) {
      lastSec.scrollIntoView({ behavior: 'instant', block: 'end' });
    }

    const scroller = document.scrollingElement || document.documentElement;
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    window.scrollTo({
      top: Math.max(
        document.scrollingElement?.scrollHeight || 0,
        document.documentElement?.scrollHeight || 0,
        document.body?.scrollHeight || 0
      ),
      behavior: 'instant'
    });
    window.dispatchEvent(new Event('scroll', { bubbles: true }));
  }

  async function triggerAndWaitForMoreHistory(root, prevSnap) {
    scrollFeedToBottom(root);
    let nudged = false;
    const waitStart = Date.now();

    while (Date.now() - waitStart < 5500) {
      if (bulkStopRequested) return false;
      await sleep(150);

      const cur = getFeedProgressSnapshot(root);
      if (
        cur.sections > prevSnap.sections ||
        cur.items > prevSnap.items ||
        cur.height > prevSnap.height + 40
      ) {
        return true;
      }

      // Nudge scroll up & back down once if IntersectionObserver did not re-fire
      if (!nudged && Date.now() - waitStart > 1400) {
        nudged = true;
        window.scrollBy(0, -180);
        const scroller = document.scrollingElement || document.documentElement;
        if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 180);
        window.dispatchEvent(new Event('scroll', { bubbles: true }));
        await sleep(70);
        scrollFeedToBottom(root);
      }
    }

    return false;
  }

  /**
   * Computes [startDate, endDate] (both local start-of-day Dates) for the currently selected preset.
   */
  function getSelectedDateRange() {
    const today = startOfDay(new Date());
    if (currentPreset === 'today') {
      return { startDate: today, endDate: today, label: `今日（${formatDateJP(today)}）` };
    }
    if (currentPreset === 'week') {
      const start = addDays(today, -7);
      return {
        startDate: start,
        endDate: today,
        label: `過去1週間（${formatDateJP(start)} 〜 ${formatDateJP(today)}）`
      };
    }
    if (currentPreset === 'month') {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      return {
        startDate: start,
        endDate: today,
        label: `今月（${formatDateJP(start)} 〜 ${formatDateJP(today)}）`
      };
    }
    if (currentPreset === 'days30') {
      const start = addDays(today, -30);
      return {
        startDate: start,
        endDate: today,
        label: `過去30日間（${formatDateJP(start)} 〜 ${formatDateJP(today)}）`
      };
    }

    // Custom date range
    const startInput = document.getElementById('ythc-start-date');
    const endInput = document.getElementById('ythc-end-date');
    const parseInput = (val, fallback) => {
      if (!val) return fallback;
      const parts = val.split('-').map(Number);
      if (parts.length !== 3 || parts.some(Number.isNaN)) return fallback;
      return new Date(parts[0], parts[1] - 1, parts[2]);
    };

    let start = parseInput(startInput?.value, new Date(today.getFullYear(), today.getMonth(), 1));
    let end = parseInput(endInput?.value, today);
    if (start.getTime() > end.getTime()) {
      const tmp = start;
      start = end;
      end = tmp;
    }
    return {
      startDate: start,
      endDate: end,
      label: `${formatDateJP(start)} 〜 ${formatDateJP(end)}`
    };
  }

  function updatePanelStatus(message, type = '') {
    const statusEl = document.getElementById('ythc-status');
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.className = 'ythc-status' + (type ? ` ${type}` : '');
  }

  function setBulkControlsRunning(running) {
    const runBtn = document.getElementById('ythc-run-btn');
    const stopBtn = document.getElementById('ythc-stop-btn');
    if (runBtn) {
      runBtn.disabled = running;
      runBtn.textContent = running ? 'ショート履歴を削除中…' : 'ショート履歴を一括削除';
    }
    if (stopBtn) {
      stopBtn.classList.toggle('visible', running);
    }
  }

  /**
   * Bulk deletes ONLY Shorts whose section date falls within [startDate, endDate].
   * Regular videos (/watch?v=), podcasts, and music are never touched.
   */
  async function runBulkShortsDelete(overridePreset = null) {
    if (bulkRunning) return;
    const root = getHistoryRoot();
    if (!root) return;

    if (overridePreset) {
      selectPreset(overridePreset);
    }

    const { startDate, endDate, label } = getSelectedDateRange();
    bulkRunning = true;
    bulkStopRequested = false;
    setBulkControlsRunning(true);
    document.documentElement.classList.add('ythc-silent-menu');

    let totalDeleted = 0;
    let emptyBottomRetries = 0;
    let reachedOlderDate = false;
    let oldestSeenHeading = '';
    const savedScrollY = window.scrollY;

    try {
      updatePanelStatus(`スキャン開始: ${label} のショートを探しています…`);
      await sleep(100);

      while (!bulkStopRequested && !reachedOlderDate) {
        const sections = Array.from(root.querySelectorAll('ytd-item-section-renderer'));
        let inheritedDate = null;
        let inheritedHeading = '';
        let actionTakenInPass = false;

        for (const sec of sections) {
          if (bulkStopRequested) break;

          const headingText = getSectionDateHeadingText(sec);
          const parsed = headingText ? parseHistoryDateHeading(headingText) : null;
          if (parsed) {
            inheritedDate = parsed;
            inheritedHeading = headingText;
            oldestSeenHeading = headingText;
          }

          if (!inheritedDate) continue;

          // Newer than endDate -> skip section and continue downward
          if (inheritedDate.getTime() > endDate.getTime()) {
            continue;
          }

          // Older than startDate -> we have passed the target date window!
          if (inheritedDate.getTime() < startDate.getTime()) {
            reachedOlderDate = true;
            break;
          }

          // Within [startDate, endDate]: delete all Shorts shelves & standalone Short rows
          const shelves = Array.from(sec.querySelectorAll('ytd-reel-shelf-renderer')).filter(
            (sh) =>
              sh.dataset.ythcShelfCleared !== '1' &&
              sh.style.display !== 'none' &&
              getOutermostShortCards(sh).some((c) => c.dataset.ythcDeleted !== '1')
          );

          for (const shelf of shelves) {
            if (bulkStopRequested) break;
            shelf.scrollIntoView({ behavior: 'instant', block: 'center' });
            await sleep(120);

            if (!getOutermostShortCards(shelf).some(isLiveShortCard)) {
              shelf.dataset.ythcShelfCleared = '1';
              continue;
            }

            updatePanelStatus(
              `削除中（${inheritedHeading}）: 現在 ${totalDeleted} 件のショートを削除…`
            );
            const baseDeleted = totalDeleted;
            const count = await deleteAllShortsInShelf(shelf, (inShelfCount) => {
              updatePanelStatus(
                `削除中（${inheritedHeading}）: 現在 ${baseDeleted + inShelfCount} 件のショートを削除…`
              );
            });
            if (count > 0) {
              totalDeleted += count;
              actionTakenInPass = true;
              updatePanelStatus(
                `削除中（${inheritedHeading}）: 現在 ${totalDeleted} 件のショートを削除済み`
              );
            }
          }

          const standaloneShorts = findStandaloneShortRowsInSection(sec);
          for (const shortRow of standaloneShorts) {
            if (bulkStopRequested) break;
            updatePanelStatus(
              `削除中（${inheritedHeading}）: 現在 ${totalDeleted} 件のショートを削除…`
            );
            const ok = await performSingleDelete(shortRow);
            if (ok) {
              totalDeleted++;
              actionTakenInPass = true;
              updatePanelStatus(
                `削除中（${inheritedHeading}）: 現在 ${totalDeleted} 件のショートを削除済み`
              );
            }
          }
        }

        if (bulkStopRequested || reachedOlderDate) break;
        if (actionTakenInPass) {
          emptyBottomRetries = 0;
          continue;
        }

        // Scroll down to trigger YouTube infinite scroll for older days within range
        const prevSnap = getFeedProgressSnapshot(root);
        updatePanelStatus(
          `過去の履歴を読み込み中…（現在 ${oldestSeenHeading || '先頭'} まで確認 ／ ${totalDeleted} 件削除済み）`
        );

        const loadedMore = await triggerAndWaitForMoreHistory(root, prevSnap);
        if (loadedMore) {
          emptyBottomRetries = 0;
          await sleep(180);
        } else {
          const hasContinuation = Boolean(
            root.querySelector('ytd-continuation-item-renderer, tp-yt-paper-spinner-lite[active]')
          );
          emptyBottomRetries++;
          if (!hasContinuation && emptyBottomRetries >= 2) {
            break;
          }
          if (emptyBottomRetries >= 5) {
            break;
          }
        }
      }

      window.scrollTo({ top: savedScrollY, behavior: 'instant' });

      if (bulkStopRequested) {
        updatePanelStatus(`停止しました（${totalDeleted} 件のショート履歴を削除）。`);
      } else if (totalDeleted === 0) {
        updatePanelStatus(`${label} に該当するショート履歴は見つかりませんでした。`, 'success');
      } else {
        updatePanelStatus(
          `完了: ${label} のショート履歴を ${totalDeleted} 件削除しました！`,
          'success'
        );
      }
    } catch (err) {
      console.error('[YTHC] Bulk delete error:', err);
      updatePanelStatus(`エラーが発生しました: ${err.message || err}`, 'error');
    } finally {
      bulkRunning = false;
      bulkStopRequested = false;
      setBulkControlsRunning(false);
      if (activeQueueCount === 0) {
        document.documentElement.classList.remove('ythc-silent-menu');
      }
      scheduleEnhance();
    }
  }

  function updateRangePreview() {
    const previewEl = document.getElementById('ythc-range-preview');
    if (!previewEl) return;
    const { label } = getSelectedDateRange();
    previewEl.textContent = `対象: ${label} のショート動画のみ（通常動画は削除しません）`;
  }

  function selectPreset(preset) {
    currentPreset = preset;
    const panel = document.getElementById('ythc-panel');
    if (!panel) return;
    panel.querySelectorAll('.ythc-preset-chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.preset === preset);
    });
    const customBox = document.getElementById('ythc-custom-dates');
    if (customBox) {
      customBox.classList.toggle('visible', preset === 'custom');
    }
    updateRangePreview();
  }

  function ensurePanel(root) {
    const existing = document.getElementById('ythc-panel');
    const secondary = root.querySelector('#secondary #secondary-inner, #secondary');
    const primary = root.querySelector('#primary');

    const secondaryVisible =
      secondary && window.getComputedStyle(secondary).display !== 'none' && secondary.offsetWidth > 0;
    const targetHost = secondaryVisible ? secondary : primary;
    if (!targetHost) return;

    if (existing) {
      if (!targetHost.contains(existing)) {
        targetHost.prepend(existing);
      }
      existing.classList.toggle('ythc-panel-inline', !secondaryVisible);
      return;
    }

    const today = startOfDay(new Date());
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

    const panel = document.createElement('div');
    panel.id = 'ythc-panel';
    panel.classList.toggle('ythc-panel-inline', !secondaryVisible);
    panel.innerHTML = `
      <div class="ythc-panel-header">
        <div class="ythc-panel-title">⚡ ショート履歴の一括削除</div>
        <span class="ythc-panel-badge">通常動画は保護</span>
      </div>
      <div class="ythc-presets">
        <button type="button" class="ythc-preset-chip" data-preset="today" data-ythc-btn="1">今日</button>
        <button type="button" class="ythc-preset-chip active" data-preset="week" data-ythc-btn="1">過去1週間</button>
        <button type="button" class="ythc-preset-chip" data-preset="month" data-ythc-btn="1">今月（1日〜）</button>
        <button type="button" class="ythc-preset-chip" data-preset="days30" data-ythc-btn="1">過去30日</button>
        <button type="button" class="ythc-preset-chip" data-preset="custom" data-ythc-btn="1">期間指定</button>
      </div>
      <div class="ythc-custom-dates" id="ythc-custom-dates">
        <input type="date" id="ythc-start-date" class="ythc-date-input" value="${formatDateYMD(firstOfMonth)}" max="${formatDateYMD(today)}">
        <span>〜</span>
        <input type="date" id="ythc-end-date" class="ythc-date-input" value="${formatDateYMD(today)}" max="${formatDateYMD(today)}">
      </div>
      <div class="ythc-range-preview" id="ythc-range-preview"></div>
      <div class="ythc-actions">
        <button type="button" id="ythc-run-btn" class="ythc-run-btn" data-ythc-btn="1">ショート履歴を一括削除</button>
        <button type="button" id="ythc-stop-btn" class="ythc-stop-btn" data-ythc-btn="1">停止</button>
      </div>
      <div class="ythc-status" id="ythc-status">各動画の「✕」ボタンで1件ずつのワンクリック削除もできます。</div>
    `;

    targetHost.prepend(panel);

    panel.querySelectorAll('.ythc-preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => selectPreset(chip.dataset.preset));
    });

    panel.querySelector('#ythc-start-date')?.addEventListener('change', updateRangePreview);
    panel.querySelector('#ythc-end-date')?.addEventListener('change', updateRangePreview);

    panel.querySelector('#ythc-run-btn')?.addEventListener('click', () => {
      runBulkShortsDelete();
    });

    panel.querySelector('#ythc-stop-btn')?.addEventListener('click', () => {
      if (bulkRunning) {
        bulkStopRequested = true;
        updatePanelStatus('停止リクエストを受け付けました…');
      }
    });

    selectPreset(currentPreset);
  }

  function enhanceShortCards(root) {
    const unenhancedSelector = [
      'ytm-shorts-lockup-view-model-v2:not([data-ythc-enhanced])',
      'ytm-shorts-lockup-view-model:not([data-ythc-enhanced])',
      'ytd-reel-item-renderer:not([data-ythc-enhanced])'
    ].join(', ');
    const raw = Array.from(root.querySelectorAll(unenhancedSelector));
    const cards = raw.filter((el) => !el.parentElement?.closest(SHORTS_CARD_SELECTOR));

    for (const card of cards) {
      if (!getMenuButton(card)) continue;

      card.dataset.ythcEnhanced = '1';
      card.classList.add('ythc-card-host');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ythc-oneclick-btn ythc-oneclick-card';
      btn.dataset.ythcBtn = '1';
      btn.title = '再生履歴からワンクリック削除';
      btn.setAttribute('aria-label', '再生履歴からワンクリック削除');
      btn.textContent = '✕';

      btn.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          enqueueOneClickDelete(card, btn);
        },
        true
      );

      card.appendChild(btn);
    }
  }

  function enhanceRowItems(root) {
    const unenhancedSelector = [
      'yt-lockup-view-model:not([data-ythc-enhanced])',
      'ytd-video-renderer:not([data-ythc-enhanced])'
    ].join(', ');
    const raw = Array.from(root.querySelectorAll(unenhancedSelector));
    const rows = raw.filter((el) => {
      if (el.closest('ytd-reel-shelf-renderer')) return false;
      if (el.closest(SHORTS_CARD_SELECTOR)) return false;
      if (el.parentElement?.closest(ROW_ITEM_SELECTOR)) return false;
      return Boolean(el.querySelector('a[href*="/watch?"], a[href*="/shorts/"]'));
    });

    for (const row of rows) {
      const menuBtn = getMenuButton(row);
      if (!menuBtn) continue;

      const menuWrapper =
        menuBtn.closest('.yt-lockup-metadata-view-model__menu-button, ytd-menu-renderer, #menu') ||
        menuBtn.parentElement;
      if (!menuWrapper) continue;

      row.dataset.ythcEnhanced = '1';
      menuWrapper.classList.add('ythc-menu-flex');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ythc-oneclick-btn';
      btn.dataset.ythcBtn = '1';
      btn.title = '再生履歴からワンクリック削除';
      btn.setAttribute('aria-label', '再生履歴からワンクリック削除');
      btn.textContent = '✕';

      btn.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          enqueueOneClickDelete(row, btn);
        },
        true
      );

      menuWrapper.appendChild(btn);
    }
  }

  function enhanceShortsShelves(root) {
    const shelves = root.querySelectorAll('ytd-reel-shelf-renderer:not([data-ythc-shelf-enhanced])');
    for (const shelf of shelves) {
      const titleContainer =
        shelf.querySelector('#title-container, h2, #header') || shelf.firstElementChild;
      if (!titleContainer) continue;

      shelf.dataset.ythcShelfEnhanced = '1';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ythc-shelf-clear-btn';
      btn.dataset.ythcBtn = '1';
      btn.textContent = '🗑 この日のショートを全削除';

      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (bulkRunning) return;

        btn.disabled = true;
        btn.textContent = '削除中…';
        document.documentElement.classList.add('ythc-silent-menu');

        try {
          const deleted = await deleteAllShortsInShelf(shelf, (n) => {
            btn.textContent = `削除中 (${n}件)…`;
          });
          btn.textContent = `完了 (${deleted}件削除)`;
          updatePanelStatus(`ショート棚から ${deleted} 件削除しました。`, 'success');
        } finally {
          if (activeQueueCount === 0 && !bulkRunning) {
            document.documentElement.classList.remove('ythc-silent-menu');
          }
        }
      });

      titleContainer.appendChild(btn);
    }
  }

  function enhanceHistoryPage() {
    enhanceScheduled = false;
    const root = getHistoryRoot();
    if (!root) return;

    ensurePanel(root);
    if (bulkRunning) return;
    enhanceShortCards(root);
    enhanceRowItems(root);
    enhanceShortsShelves(root);
  }

  function scheduleEnhance() {
    if (enhanceScheduled || !isHistoryPage()) return;
    enhanceScheduled = true;
    requestAnimationFrame(enhanceHistoryPage);
  }

  // Listen for quick commands from the toolbar popup
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'YTHC_PING') {
        sendResponse({ onHistoryPage: isHistoryPage(), bulkRunning });
        return true;
      }
      if (msg?.type === 'YTHC_RUN_PRESET' && isHistoryPage()) {
        runBulkShortsDelete(msg.preset || 'week');
        sendResponse({ started: true });
        return true;
      }
      return false;
    });
  }

  // YouTube SPA navigation & DOM mutation hooks
  window.addEventListener('yt-navigate-finish', () => {
    setTimeout(scheduleEnhance, 150);
  });
  window.addEventListener('yt-page-data-updated', () => {
    setTimeout(scheduleEnhance, 150);
  });
  window.addEventListener('resize', scheduleEnhance);

  const observer = new MutationObserver(() => {
    if (isHistoryPage()) {
      scheduleEnhance();
    }
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
    scheduleEnhance();
  } else {
    window.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true });
      scheduleEnhance();
    });
  }
})();
