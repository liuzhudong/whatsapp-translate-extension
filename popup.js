// WhatsApp 翻译器 - 弹出窗口脚本

document.addEventListener('DOMContentLoaded', async () => {
  const targetLangSelect = document.getElementById('targetLang');
  const displayModeSelect = document.getElementById('displayMode');
  const toggleBtn = document.getElementById('toggleBtn');
  const translatedCountEl = document.getElementById('translatedCount');
  const languageCountEl = document.getElementById('languageCount');

  // 加载保存的设置
  const settings = await chrome.storage.local.get(['targetLang', 'enabled', 'stats', 'displayMode']);

  if (settings.targetLang) {
    targetLangSelect.value = settings.targetLang;
  }

  if (settings.displayMode) {
    displayModeSelect.value = settings.displayMode;
  }

  let enabled = settings.enabled !== false;
  updateToggleButton();

  // 更新统计
  if (settings.stats) {
    translatedCountEl.textContent = settings.stats.translated || 0;
    languageCountEl.textContent = settings.stats.languages || 0;
  }

  // 语言切换
  targetLangSelect.addEventListener('change', async () => {
    await chrome.storage.local.set({ targetLang: targetLangSelect.value });
    // 通知内容脚本更新
    const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, {
        action: 'updateSettings',
        targetLang: targetLangSelect.value,
        displayMode: displayModeSelect.value
      }).catch(() => {});
    }
  });

  // 显示模式切换
  displayModeSelect.addEventListener('change', async () => {
    await chrome.storage.local.set({ displayMode: displayModeSelect.value });
    // 通知内容脚本更新
    const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, {
        action: 'updateSettings',
        targetLang: targetLangSelect.value,
        displayMode: displayModeSelect.value
      }).catch(() => {});
    }
  });

  // 开关切换
  toggleBtn.addEventListener('click', async () => {
    enabled = !enabled;
    await chrome.storage.local.set({ enabled });
    updateToggleButton();

    // 通知内容脚本
    const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, {
        action: 'toggle',
        enabled,
        displayMode: displayModeSelect.value
      }).catch(() => {});
    }
  });

  function updateToggleButton() {
    if (enabled) {
      toggleBtn.textContent = '🟢 翻译已开启';
      toggleBtn.classList.remove('off');
    } else {
      toggleBtn.textContent = '🔴 翻译已关闭';
      toggleBtn.classList.add('off');
    }
  }

  // 监听统计更新
  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === 'updateStats') {
      translatedCountEl.textContent = message.stats.translated || 0;
      languageCountEl.textContent = message.stats.languages || 0;
    }
  });
});
