document.addEventListener('DOMContentLoaded', async () => {
  const openBtn = document.getElementById('open-history-btn');
  const quickBox = document.getElementById('quick-actions');
  const desc = document.getElementById('desc');

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isHistoryTab = Boolean(tab?.url && tab.url.startsWith('https://www.youtube.com/feed/history'));

  if (isHistoryTab && tab.id) {
    openBtn.style.display = 'none';
    quickBox.style.display = 'block';
    desc.textContent = '再生履歴ページを開いています。以下からショート一括削除をすぐ実行できます：';

    quickBox.querySelectorAll('button[data-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'YTHC_RUN_PRESET',
            preset: btn.dataset.preset
          });
          window.close();
        } catch {
          chrome.tabs.reload(tab.id);
          window.close();
        }
      });
    });
  } else {
    openBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: 'https://www.youtube.com/feed/history' });
      window.close();
    });
  }
});
