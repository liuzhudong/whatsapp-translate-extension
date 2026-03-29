// WhatsApp Web 翻译器 - 内容脚本

(function() {
  'use strict';

  // 配置
  const CONFIG = {
    apiUrl: 'https://translate.googleapis.com/translate_a/single',
    debounceDelay: 500,
    maxRetries: 3
  };

  // 状态
  let state = {
    enabled: true,
    targetLang: 'zh-CN',
    displayMode: 'replace', // 'replace', 'both', 'original'
    translatedMessages: new Map(),
    stats: { translated: 0, languages: new Set() },
    observer: null
  };

  // 初始化
  async function init() {
    // 加载设置
    const settings = await chrome.storage.local.get(['targetLang', 'enabled', 'displayMode']);
    if (settings.targetLang) state.targetLang = settings.targetLang;
    if (settings.enabled !== undefined) state.enabled = settings.enabled;
    if (settings.displayMode) state.displayMode = settings.displayMode;

    // 等待 WhatsApp 加载完成
    await waitForWhatsApp();

    // 开始观察消息
    startObserving();

    // 处理现有消息
    processExistingMessages();

    // 添加智能推荐框
    addSmartSuggestionBox();

    console.log('[WhatsApp翻译器] 已初始化，显示模式:', state.displayMode);
  }

  // 等待 WhatsApp 加载
  function waitForWhatsApp() {
    return new Promise((resolve) => {
      const check = () => {
        // 支持多种可能的消息容器选择器
        const container = document.querySelector('#app .two') ||
                         document.querySelector('[data-testid="chat-list"]') ||
                         document.querySelector('.app-wrapper-web') ||
                         document.querySelector('[role="application"]');
        if (container) {
          resolve();
        } else {
          setTimeout(check, 1000);
        }
      };
      check();
    });
  }

  // 防抖函数
  function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
      const later = () => {
        clearTimeout(timeout);
        func(...args);
      };
      clearTimeout(timeout);
      timeout = setTimeout(later, wait);
    };
  }

  // 待处理的消息队列
  let pendingMessages = new Set();

  // 批量处理消息
  const processPendingMessages = debounce(() => {
    if (!state.enabled) {
      pendingMessages.clear();
      return;
    }
    pendingMessages.forEach(msg => processMessage(msg));
    pendingMessages.clear();
  }, CONFIG.debounceDelay);

  // 开始观察 DOM 变化
  function startObserving() {
    const container = document.body;

    state.observer = new MutationObserver((mutations) => {
      if (!state.enabled) return;

      mutations.forEach(mutation => {
        mutation.addedNodes.forEach(node => {
          if (node.nodeType === Node.ELEMENT_NODE) {
            // 检查是否是消息元素 - 支持多种选择器
            const selectors = [
              '[data-testid="msg-container"]',
              '[data-testid="message-container"]',
              '.message-in',
              '.message-out',
              '[role="row"]'
            ];

            let messages = [];
            for (const selector of selectors) {
              if (node.matches?.(selector)) {
                messages = [node];
                break;
              }
              const found = node.querySelectorAll?.(selector);
              if (found && found.length > 0) {
                messages = Array.from(found);
                break;
              }
            }

            messages.forEach(msg => pendingMessages.add(msg));
          }
        });
      });

      if (pendingMessages.size > 0) {
        processPendingMessages();
      }
    });

    state.observer.observe(container, {
      childList: true,
      subtree: true
    });
  }

  // 处理现有消息
  function processExistingMessages() {
    // 支持多种选择器
    const selectors = [
      '[data-testid="msg-container"]',
      '[data-testid="message-container"]',
      '.message-in',
      '.message-out',
      '[role="row"]'
    ];

    let allMessages = [];
    for (const selector of selectors) {
      const messages = document.querySelectorAll(selector);
      if (messages.length > 0) {
        allMessages = allMessages.concat(Array.from(messages));
      }
    }

    // 去重
    const uniqueMessages = [...new Set(allMessages)];
    uniqueMessages.forEach(msg => processMessage(msg));
  }

  // 处理单条消息
  async function processMessage(msgElement) {
    if (!state.enabled) return;

    // 获取消息 ID - 使用多种方式尝试获取唯一标识
    let msgId = msgElement.getAttribute('data-id') ||
                msgElement.getAttribute('id') ||
                msgElement.dataset?.id;

    // 如果没有 data-id，生成一个基于内容和位置的 ID
    if (!msgId) {
      const textContent = msgElement.innerText?.substring(0, 100) || '';
      const timestamp = msgElement.querySelector('[data-testid="msg-meta"]')?.innerText || '';
      msgId = `${textContent}_${timestamp}_${msgElement.parentElement?.children?.length || 0}`;
    }

    if (state.translatedMessages.has(msgId)) return;

    // 获取文本内容 - 支持多种选择器
    const textSelectors = [
      '.selectable-text.copyable-text',
      '[data-testid="msg-text"]',
      '.message-text',
      '[data-testid="message-text"]',
      'span[dir="ltr"]',
      'span[dir="rtl"]'
    ];

    let textElement = null;
    for (const selector of textSelectors) {
      textElement = msgElement.querySelector(selector);
      if (textElement) break;
    }

    if (!textElement) return;

    const originalText = textElement.innerText?.trim() || textElement.textContent?.trim();
    if (!originalText || originalText.length < 2) return;

    // 检查是否已经是目标语言
    if (isProbablyTargetLanguage(originalText)) return;

    // 标记为已处理（避免重复翻译）
    state.translatedMessages.set(msgId, { processing: true });

    // 翻译
    try {
      const translated = await translateText(originalText, state.targetLang);
      if (translated && translated !== originalText) {
        displayTranslation(msgElement, textElement, originalText, translated, msgId);
        state.translatedMessages.set(msgId, { original: originalText, translated });
        updateStats(originalText);
      }
    } catch (err) {
      console.error('[WhatsApp翻译器] 翻译失败:', err);
      // 翻译失败时移除标记，允许重试
      state.translatedMessages.delete(msgId);
    }
  }

  // 使用 Google 翻译 API
  async function translateText(text, targetLang) {
    const url = `${CONFIG.apiUrl}?client=gtx&sl=auto&tl=${targetLang}&dt=t&q=${encodeURIComponent(text)}`;
    
    for (let i = 0; i < CONFIG.maxRetries; i++) {
      try {
        const response = await fetch(url);
        const data = await response.json();
        
        if (data && data[0]) {
          return data[0].map(item => item[0]).join('');
        }
      } catch (err) {
        if (i === CONFIG.maxRetries - 1) throw err;
        await delay(1000 * (i + 1));
      }
    }
    return null;
  }

  // 显示翻译
  function displayTranslation(msgElement, textElement, original, translated, msgId) {
    // 移除已存在的翻译容器
    const existingContainer = msgElement.querySelector('.whatsapp-translator-container');
    if (existingContainer) {
      existingContainer.remove();
    }

    // 创建翻译容器
    const container = document.createElement('div');
    container.className = 'whatsapp-translator-container';
    container.dataset.msgId = msgId;

    // 根据显示模式设置内容
    if (state.displayMode === 'both') {
      // 同时显示原文和翻译
      container.innerHTML = `
        <div class="whatsapp-translator-section">
          <div class="whatsapp-translator-label">📝 原文</div>
          <div class="whatsapp-translator-original-text">${escapeHtml(original)}</div>
        </div>
        <div class="whatsapp-translator-divider"></div>
        <div class="whatsapp-translator-section">
          <div class="whatsapp-translator-label">🌐 翻译</div>
          <div class="whatsapp-translator-text">${escapeHtml(translated)}</div>
        </div>
      `;
    } else if (state.displayMode === 'original') {
      // 仅显示原文，不显示翻译
      container.innerHTML = `
        <div class="whatsapp-translator-section">
          <div class="whatsapp-translator-label">📝 原文</div>
          <div class="whatsapp-translator-original-text">${escapeHtml(original)}</div>
        </div>
      `;
    } else {
      // 默认：仅显示翻译，点击切换
      container.innerHTML = `
        <div class="whatsapp-translator-original" style="display:none">${escapeHtml(original)}</div>
        <div class="whatsapp-translator-text">${escapeHtml(translated)}</div>
        <div class="whatsapp-translator-badge">🌐 已翻译</div>
      `;

      // 点击切换原文/译文
      container.addEventListener('click', (e) => {
        e.stopPropagation();
        const originalEl = container.querySelector('.whatsapp-translator-original');
        const translatedEl = container.querySelector('.whatsapp-translator-text');
        const badgeEl = container.querySelector('.whatsapp-translator-badge');

        if (originalEl.style.display === 'none') {
          originalEl.style.display = 'block';
          translatedEl.style.display = 'none';
          badgeEl.textContent = '📝 原文';
        } else {
          originalEl.style.display = 'none';
          translatedEl.style.display = 'block';
          badgeEl.textContent = '🌐 已翻译';
        }
      });
    }

    // 插入到原文本元素的位置，替换原文本显示
    textElement.parentNode.insertBefore(container, textElement);
    textElement.style.display = 'none';
  }

  // 更新统计
  function updateStats(originalText) {
    state.stats.translated++;
    
    // 检测语言
    const detectedLang = detectLanguage(originalText);
    if (detectedLang) {
      state.stats.languages.add(detectedLang);
    }

    // 保存并发送统计
    chrome.storage.local.set({
      stats: {
        translated: state.stats.translated,
        languages: state.stats.languages.size
      }
    });

    chrome.runtime.sendMessage({
      action: 'updateStats',
      stats: {
        translated: state.stats.translated,
        languages: state.stats.languages.size
      }
    }).catch(() => {});
  }

  // 简单语言检测
  function detectLanguage(text) {
    if (/[\u4e00-\u9fa5]/.test(text)) return 'zh';
    if (/[\u3040-\u309f\u30a0-\u30ff]/.test(text)) return 'ja';
    if (/[\uac00-\ud7af]/.test(text)) return 'ko';
    if (/[\u0600-\u06ff]/.test(text)) return 'ar';
    if (/[\u0400-\u04ff]/.test(text)) return 'ru';
    return 'other';
  }

  // 判断是否可能是目标语言
  function isProbablyTargetLanguage(text) {
    if (state.targetLang.startsWith('zh')) {
      return /[\u4e00-\u9fa5]/.test(text) && text.length > 5;
    }
    return false;
  }

  // 转义 HTML
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // 延迟函数
  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // 智能推荐语料库
  const SMART_SUGGESTIONS = {
    greeting: [
      '你好！很高兴收到你的消息 😊',
      'Hi there! How can I help you today?',
      '你好呀，有什么我可以帮你的吗？',
      'Hello! Nice to hear from you!'
    ],
    response: [
      '明白了，我会尽快处理',
      '好的，收到你的消息了',
      '了解了，谢谢告知',
      'Got it, thanks for letting me know!'
    ],
    followUp: [
      '请问还有其他需要帮忙的吗？',
      '有什么其他问题随时问我',
      'Is there anything else you need?',
      '需要我进一步解释吗？'
    ],
    closing: [
      '期待你的回复！',
      'Have a great day! 🌟',
      '祝一切顺利！',
      'Looking forward to hearing from you!'
    ]
  };

  // 获取随机推荐
  function getRandomSuggestion(category) {
    const suggestions = SMART_SUGGESTIONS[category] || SMART_SUGGESTIONS.greeting;
    return suggestions[Math.floor(Math.random() * suggestions.length)];
  }

  // 添加智能推荐框
  function addSmartSuggestionBox() {
    // 检查是否已存在
    if (document.querySelector('.whatsapp-smart-suggestion-box')) return;

    // 查找输入框容器 - 尝试多种选择器
    const inputContainer = document.querySelector('footer') ||
                          document.querySelector('[data-testid="conversation-compose-box"]') ||
                          document.querySelector('div[role="textbox"]')?.closest('div[class*="_ak1r"]') ||
                          document.querySelector('[data-testid="chat-list"]')?.closest('div').querySelector('footer');

    if (!inputContainer) {
      console.log('[WhatsApp翻译器] 未找到输入框容器，稍后重试');
      setTimeout(addSmartSuggestionBox, 2000);
      return;
    }

    // 创建推荐框
    const suggestionBox = document.createElement('div');
    suggestionBox.className = 'whatsapp-smart-suggestion-box';
    suggestionBox.innerHTML = `
      <div class="smart-suggestion-header">
        <span class="smart-suggestion-icon">💡</span>
        <span class="smart-suggestion-title">智能推荐</span>
        <button class="smart-suggestion-refresh" title="换一句">🔄</button>
        <button class="smart-suggestion-close" title="关闭">✕</button>
      </div>
      <div class="smart-suggestion-content">
        <div class="smart-suggestion-text">${getRandomSuggestion('greeting')}</div>
        <button class="smart-suggestion-use">使用此消息</button>
      </div>
    `;

    // 绑定事件
    const refreshBtn = suggestionBox.querySelector('.smart-suggestion-refresh');
    const closeBtn = suggestionBox.querySelector('.smart-suggestion-close');
    const useBtn = suggestionBox.querySelector('.smart-suggestion-use');
    const textEl = suggestionBox.querySelector('.smart-suggestion-text');

    // 刷新推荐
    refreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const categories = Object.keys(SMART_SUGGESTIONS);
      const randomCategory = categories[Math.floor(Math.random() * categories.length)];
      textEl.textContent = getRandomSuggestion(randomCategory);
    });

    // 关闭推荐框
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      suggestionBox.style.display = 'none';
    });

    // 使用推荐消息
    useBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const text = textEl.textContent;
      // 查找输入框并填充
      const inputEl = document.querySelector('[data-testid="conversation-compose-box-input"]') ||
                     document.querySelector('div[contenteditable="true"]');
      if (inputEl) {
        inputEl.focus();
        // 使用 Clipboard API 或 execCommand 插入文本
        if (document.execCommand) {
          document.execCommand('insertText', false, text);
        } else {
          inputEl.textContent = text;
        }
        // 触发输入事件
        inputEl.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }
    });

    // 插入到输入框容器之前（紧挨着输入框上方）
    inputContainer.insertBefore(suggestionBox, inputContainer.firstChild);
    console.log('[WhatsApp翻译器] 智能推荐框已添加');
  }

  // 监听来自 popup 的消息
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'toggle') {
      state.enabled = message.enabled;
      if (message.displayMode) {
        state.displayMode = message.displayMode;
      }
      if (!state.enabled) {
        // 关闭时恢复所有原文
        document.querySelectorAll('.whatsapp-translator-container').forEach(el => el.remove());
        // 恢复所有文本元素的显示
        const textSelectors = ['.selectable-text.copyable-text', '[data-testid="msg-text"]', '.message-text'];
        textSelectors.forEach(selector => {
          document.querySelectorAll(selector).forEach(el => el.style.display = '');
        });
      } else {
        // 重新启用时清空缓存并重新处理
        state.translatedMessages.clear();
        processExistingMessages();
      }
    } else if (message.action === 'updateSettings') {
      state.targetLang = message.targetLang;
      if (message.displayMode) {
        state.displayMode = message.displayMode;
      }
      // 清空已翻译缓存，重新翻译
      state.translatedMessages.clear();
      document.querySelectorAll('.whatsapp-translator-container').forEach(el => el.remove());
      const textSelectors = ['.selectable-text.copyable-text', '[data-testid="msg-text"]', '.message-text'];
      textSelectors.forEach(selector => {
        document.querySelectorAll(selector).forEach(el => el.style.display = '');
      });
      processExistingMessages();
    }
    sendResponse({ success: true });
    return true;
  });

  // 启动
  init().then(() => {
    console.log('[WhatsApp翻译器] 初始化完成，开始监听消息');
    // 添加调试信息
    setInterval(() => {
      if (state.enabled) {
        const msgCount = document.querySelectorAll('[data-testid="msg-container"]').length;
        console.log(`[WhatsApp翻译器] 当前页面消息数: ${msgCount}, 已翻译: ${state.translatedMessages.size}`);
      }
    }, 10000); // 每10秒输出一次状态
  }).catch(err => {
    console.error('[WhatsApp翻译器] 初始化失败:', err);
  });
})();
