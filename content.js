// =============================================================================
// StateSpeed WhatsApp Web Automator — Content Script
// Injected into web.whatsapp.com
// =============================================================================

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. CENTRALIZED SELECTORS (patch here when WhatsApp updates DOM)
  // ---------------------------------------------------------------------------
  const SELECTORS = {
    // Chat list (left pane)
    chatList: '#pane-side',
    chatRow: 'div[role="row"]',
    unreadBadge: '#pane-side span[aria-label*="unread message"]',
    chatTitle: 'span[dir="auto"][title]',

    // Active chat (right pane)
    chatPanel: '#main',
    messageContainer: 'div[data-testid="conversation-panel-messages"], #main [role="application"]',
    messageIn: 'div.message-in',
    messageOut: 'div.message-out',
    messageText: 'span.selectable-text, span.copyable-text',
    messageTimestamp: 'div[data-testid="msg-meta"] span, div.copyable-text[data-pre-plain-text]',

    // Compose box
    composeBox: 'div[data-testid="conversation-compose-box-input"], #main div[contenteditable="true"]',

    // Logout / landing page detection
    landingPage: 'div[data-testid="intro-md-beta-text"]',
    qrCanvas: 'canvas[aria-label="Scan this QR code to link a device!"]',
    landingTitle: 'div[data-testid="landing-title"]',

    // System messages to ignore when counting
    systemMessage: 'div[data-testid="msg-system"]',
  };

  // ---------------------------------------------------------------------------
  // 2. REGEX PATTERNS
  // ---------------------------------------------------------------------------
  const PATTERNS = {
    closure: /\b(thanks|thank you|alright|working|got it|perfect)\b/i,
    urgency: /\b(urgent|down|broken|bug|error)\b/i,
    questionMark: /\?\s*$/,
  };

  // ---------------------------------------------------------------------------
  // 3. STATE
  // ---------------------------------------------------------------------------
  let isEnabled = false;
  let previousLoginState = 'unknown'; // 'logged_in' | 'logged_out' | 'unknown'
  let lastProcessedMessageId = null;
  let chatObserver = null;
  let panelObserver = null;

  // ---------------------------------------------------------------------------
  // 4. INITIALIZATION
  // ---------------------------------------------------------------------------
  async function init() {
    console.log('[StateSpeed] Content script initializing...');

    // Load enabled state
    const data = await chrome.storage.local.get(['enabled']);
    isEnabled = data.enabled !== false; // default ON

    // Listen for toggle changes
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.enabled) {
        isEnabled = changes.enabled.newValue;
        console.log(`[StateSpeed] Bot ${isEnabled ? 'ENABLED' : 'DISABLED'}`);
      }
    });

    // Listen for keep-alive pings from background
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === 'KEEP_ALIVE_PING') {
        return true; // acknowledge
      }
    });

    // Wait for WhatsApp Web to fully load (no max attempts, wait until they scan QR)
    waitForElement(SELECTORS.chatList, () => {
      console.log('[StateSpeed] WhatsApp Web loaded. Attaching observers.');
      previousLoginState = 'logged_in';
      notifyBackground({ type: 'LOGIN_STATE', state: 'logged_in' });
      attachChatListObserver();
      attachPanelObserver();
    }, 1500, Infinity);

    // Also monitor for logout
    startLogoutDetection();
  }

  // ---------------------------------------------------------------------------
  // 5. DOM UTILITY HELPERS
  // ---------------------------------------------------------------------------
  function waitForElement(selector, callback, interval = 1000, maxAttempts = Infinity) {
    let attempts = 0;
    const check = setInterval(() => {
      attempts++;
      const el = document.querySelector(selector);
      if (el) {
        clearInterval(check);
        callback(el);
      } else if (attempts >= maxAttempts) {
        clearInterval(check);
        console.warn(`[StateSpeed] Element not found after ${maxAttempts} attempts: ${selector}`);
      }
    }, interval);
  }

  function getTextContent(el) {
    if (!el) return '';
    const span = el.querySelector(SELECTORS.messageText);
    return span ? span.textContent.trim() : '';
  }

  function generateMessageId(msgEl) {
    const text = getTextContent(msgEl);
    const time = msgEl.querySelector(SELECTORS.messageTimestamp)?.textContent || '';
    return `${text.substring(0, 30)}_${time}`;
  }

  // ---------------------------------------------------------------------------
  // 6. LOGOUT DETECTION
  // ---------------------------------------------------------------------------
  function startLogoutDetection() {
    setInterval(() => {
      const landingPage =
        document.querySelector(SELECTORS.landingPage) ||
        document.querySelector(SELECTORS.qrCanvas) ||
        document.querySelector(SELECTORS.landingTitle);

      if (landingPage && previousLoginState === 'logged_in') {
        previousLoginState = 'logged_out';
        console.warn('[StateSpeed] WhatsApp Web has disconnected!');
        notifyBackground({ type: 'LOGIN_STATE', state: 'logged_out' });
        logActivity('⚠️ WhatsApp Web disconnected — session lost');
      } else if (!landingPage && previousLoginState === 'logged_out') {
        previousLoginState = 'logged_in';
        console.log('[StateSpeed] WhatsApp Web reconnected.');
        notifyBackground({ type: 'LOGIN_STATE', state: 'logged_in' });
        logActivity('✅ WhatsApp Web reconnected');
        // Re-attach observers
        attachChatListObserver();
        attachPanelObserver();
      }
    }, 5000);
  }

  // ---------------------------------------------------------------------------
  // 6b. NATIVE CLICK SENDER
  // ---------------------------------------------------------------------------
  function sendNativeClick(element) {
    if (!element) return;
    const rect = element.getBoundingClientRect();
    // Pick a slightly randomized coordinate inside the row 
    const x = rect.left + (rect.width * 0.3) + (Math.random() * (rect.width * 0.4));
    const y = rect.top + (rect.height * 0.3) + (Math.random() * (rect.height * 0.4));

    chrome.runtime.sendMessage({
      type: 'FORCE_NATIVE_CLICK',
      x: Math.round(x),
      y: Math.round(y)
    });
  }

  // ---------------------------------------------------------------------------
  // 7. CHAT LIST OBSERVER (left pane — detects new unread messages)
  // ---------------------------------------------------------------------------
  function attachChatListObserver() {
    if (chatObserver) chatObserver.disconnect();

    chatObserver = new MutationObserver(debounce(() => {
      if (!isEnabled) return;
      // Ensure #pane-side ACTUALLY exists before trying to scan it
      if (document.querySelector(SELECTORS.chatList)) {
        scanForUnreadChats();
      }
    }, 800)); // Increased debounce because body is noisy

    // Watch the entire body so WhatsApp's React router can't destroy our observer
    chatObserver.observe(document.body, { childList: true, subtree: true });
    console.log('[StateSpeed] Global body observer attached (watching for chats)');
  }

  function scanForUnreadChats() {
    // 1. Build a live dashboard snapshot of the top 10 visible chats
    const chatRows = Array.from(document.querySelectorAll(`${SELECTORS.chatList} div[role="row"]`)).slice(0, 10);

    try {
      chrome.storage.local.get(['chats'], (result) => {
        const db = result.chats || {};
        const currentQueue = [];

        for (const row of chatRows) {
          const rowTextArr = row.innerText.split('\n');
          const name = rowTextArr[0] || 'Unknown';
          const time = rowTextArr[1] || '';
          let statusBadge = '🗣️ Ongoing (No action)';

          if (row.querySelector('span[aria-label*="unread message"]')) {
            statusBadge = '🟢 Unread (Processing...)';
          } else if (db[name]) {
            const c = db[name];
            if (c.botPaused && (Date.now() - c.botPausedAt) < 2 * 60 * 60 * 1000) {
              statusBadge = `⏸️ Bot Paused (Skipping)`;
            } else if (c.lastAutoReply && (Date.now() - c.lastAutoReply) < 5 * 60 * 1000) {
              statusBadge = `🚫 Spam Cooldown (Skipping)`;
            }
          }
          currentQueue.push({ name, state: statusBadge });
        }

        chrome.storage.local.set({ liveQueue: currentQueue }, () => {
          if (typeof updateFloatingDashboardUI === 'function') updateFloatingDashboardUI();
        });
      });
    } catch (error) {
      if (error.message && error.message.includes('Extension context invalidated')) {
        console.error('[StateSpeed] Extension was reloaded in the background. You MUST Hard Refresh (Ctrl+R) this WhatsApp tab to reconnect the bot!');
        if (chatObserver) chatObserver.disconnect();
      }
    }

    // 2. Click the unread chats as usual
    const unreadBadges = document.querySelectorAll(SELECTORS.unreadBadge);

    if (unreadBadges.length === 0) return;

    console.log(`[StateSpeed] scanForUnreadChats: Found ${unreadBadges.length} unread badge(s) in the chat list.`);

    // Click the first unread chat to open it
    for (let i = 0; i < unreadBadges.length; i++) {
      const badge = unreadBadges[i];
      const chatRow = badge.closest(SELECTORS.chatRow) || badge.closest('div[role="row"]');

      if (chatRow) {
        const rowText = chatRow.innerText.replace(/\n/g, ' ').substring(0, 50);
        console.log(`[StateSpeed] -> Unread Chat #${i + 1}: "${rowText}..."`);

        // We only click the first one we find so we process sequentially
        if (i === 0) {
          console.log('[StateSpeed] Clicking this chat to open it...');
          // Aggressively trigger native CDP hardware click on the row AND its inner div
          // React often binds the listener to the first wrapper inner node!
          const innerTarget = chatRow.querySelector('div') || chatRow;
          sendNativeClick(innerTarget);

          // After clicking, the panel observer will handle the rest
          setTimeout(() => processActiveChat(), 1500);
        }
      } else {
        console.warn(`[StateSpeed] -> Unread badge #${i + 1} found, but could not find parent chatRow!`);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 8. PANEL OBSERVER (right pane — detects new messages in active chat)
  // ---------------------------------------------------------------------------
  function attachPanelObserver() {
    // We observe the #main container and re-attach when the conversation changes
    const observe = () => {
      const panel = document.querySelector(SELECTORS.chatPanel);
      if (!panel) return;

      if (panelObserver) panelObserver.disconnect();

      panelObserver = new MutationObserver(debounce(() => {
        if (!isEnabled) return;
        processActiveChat();
      }, 800));

      panelObserver.observe(panel, { childList: true, subtree: true });
      console.log('[StateSpeed] Panel observer attached.');
    };

    // Observe body for #main appearing/changing
    const bodyObserver = new MutationObserver(debounce(() => {
      if (document.querySelector(SELECTORS.chatPanel)) {
        observe();
      }
    }, 300));

    bodyObserver.observe(document.body, { childList: true, subtree: true });
    observe();
  }

  // ---------------------------------------------------------------------------
  // 8b. BUSINESS HOURS EVALUATION
  // ---------------------------------------------------------------------------
  async function isAfterHours() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['businessHours'], (result) => {
        const hours = result.businessHours || { start: 9, end: 17 };
        const currentHour = new Date().getHours();

        // Example: start=9, end=17 -> 9am to 5pm
        // After hours is anything before 9, or anything 17 and later.
        if (hours.start <= hours.end) {
          resolve(currentHour < hours.start || currentHour >= hours.end);
        } else {
          // Wrap-around case (e.g., night shift: 22 to 6)
          // After hours is between 6am and 10pm
          resolve(currentHour >= hours.end && currentHour < hours.start);
        }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 9. CORE ENGINE — Process Active Chat
  // ---------------------------------------------------------------------------
  async function processActiveChat() {
    if (!isEnabled) return;

    console.log('[StateSpeed] processActiveChat triggered...');

    // Bypass container check entirely to avoid structurally fragile DOM checks
    // Gather all message nodes inside #main (excluding system messages)
    const allMessages = Array.from(document.querySelectorAll(
      `#main ${SELECTORS.messageIn}, #main ${SELECTORS.messageOut}`
    )).filter(msg => !msg.querySelector(SELECTORS.systemMessage));

    if (allMessages.length === 0) {
      console.log('[StateSpeed] processActiveChat: 0 messages found in #main.');
      return;
    }

    const lastMessage = allMessages[allMessages.length - 1];

    // Only process incoming messages
    if (!lastMessage.matches(SELECTORS.messageIn)) {
      console.log('[StateSpeed] processActiveChat: Last message is outgoing. Ignoring.');
      return;
    }

    // Dedup: don't process the same message twice
    const msgId = generateMessageId(lastMessage);
    if (msgId === lastProcessedMessageId) {
      console.log('[StateSpeed] processActiveChat: Already processed this message id:', msgId);
      return;
    }

    const incomingText = getTextContent(lastMessage);
    if (!incomingText) return;

    // Identify the current chat name for logging/tracking
    const chatHeader = document.querySelector('#main header span[title]');
    const chatName = chatHeader ? chatHeader.getAttribute('title') : 'Unknown';

    console.log(`[StateSpeed] Processing message in chat: ${chatName}`);

    // ------ EDGE CASE A: GROUP CHAT IGNORE ------
    const headerText = document.querySelector('#main header')?.innerText || '';
    if (headerText.includes(' participant') || headerText.includes(', ')) {
      console.log(`[StateSpeed] Group chat detected ("${chatName}"). Ignoring.`);
      lastProcessedMessageId = msgId;
      return;
    }

    // ------ EDGE CASE B: HUMAN DRAFT PROTECTION ------
    const composeBox = document.querySelector(SELECTORS.composeBox);
    if (composeBox && composeBox.innerText.trim().length > 0) {
      console.log(`[StateSpeed] Human is typing a draft in "${chatName}". Halting auto-reply.`);
      lastProcessedMessageId = msgId;
      logActivity(`✋ Auto-reply aborted in ${chatName}: Human is currently typing a draft.`);
      return;
    }

    // ------ STEP 1: Bidirectional Context & Keyword Parsing ------
    const last3 = allMessages.slice(-3);

    // Context A: Closure
    if (PATTERNS.closure.test(incomingText)) {
      console.log(`[StateSpeed] Closure detected in "${chatName}". Halting.`);
      lastProcessedMessageId = msgId;
      logActivity(`🛑 Closure detected in ${chatName} — no reply sent`);
      await updateInteractionTime(chatName);
      return;
    }

    // Context B: Waiting on Us (our last message ended with ?)
    const lastOutgoing = findLastOutgoing(last3);
    if (lastOutgoing && PATTERNS.questionMark.test(getTextContent(lastOutgoing))) {
      console.log(`[StateSpeed] We asked a question in "${chatName}". Halting for human.`);
      lastProcessedMessageId = msgId;
      logActivity(`🔔 ${chatName} replied to our question — needs human attention`);
      notifyBackground({ type: 'NEEDS_ATTENTION', chatName });
      await updateInteractionTime(chatName);
      return;
    }

    // Context C: Urgency/Errors
    if (PATTERNS.urgency.test(incomingText)) {
      console.log(`[StateSpeed] Urgency detected in "${chatName}".`);
      lastProcessedMessageId = msgId;
      logActivity(`🚨 Urgent keyword detected in ${chatName} => sending urgency reply`);
      await dispatchReply(chatName, 'urgency');
      notifyBackground({ type: 'URGENCY_ALERT', chatName, text: incomingText });
      return;
    }

    // ------ STEP 2: After-Hours Check ------
    const afterHours = await isAfterHours();
    if (afterHours) {
      console.log(`[StateSpeed] After-hours detected for "${chatName}".`);
      lastProcessedMessageId = msgId;
      logActivity(`🌙 ${chatName} messaged outside business hours => sending After-Hours reply`);
      await dispatchReply(chatName, 'afterHours');
      return;
    }

    // ------ STEP 3: Message Count & Customer Status ------
    const totalMessages = allMessages.length;

    if (totalMessages <= 1) {
      // New customer — first-time message
      lastProcessedMessageId = msgId;
      logActivity(`👋 First-time message from ${chatName} => sending Welcome reply`);
      await dispatchReply(chatName, 'firstTime');
      return;
    }

    // ------ STEP 4: Time-Gap Calculation ------
    const lastInteractionTime = await getLastInteractionTime(chatName);
    const now = Date.now();
    const hoursSinceLast = lastInteractionTime
      ? (now - lastInteractionTime) / (1000 * 60 * 60)
      : Infinity;

    if (hoursSinceLast > 24) {
      // Returning customer — new session
      lastProcessedMessageId = msgId;
      logActivity(`🤝 Returning session (>24h) from ${chatName} => sending Returning reply`);
      await dispatchReply(chatName, 'returning');
      return;
    }

    // If none of the above contexts match and within business hours in an
    // ongoing conversation, do nothing — let human handle it.
    lastProcessedMessageId = msgId;
    logActivity(`💬 New message in ${chatName} — ongoing convo, no auto-reply`);
    await updateInteractionTime(chatName);
  }

  // ---------------------------------------------------------------------------
  // 10. REPLY DISPATCH (with rate limit + hand-off checks + throttle)
  // ---------------------------------------------------------------------------
  async function dispatchReply(chatName, templateKey) {
    // STEP 4a: Bot Paused Flag
    const chatData = await getChatData(chatName);
    if (chatData.botPaused && (Date.now() - chatData.botPausedAt) < 2 * 60 * 60 * 1000) {
      const hoursLeft = (2 - (Date.now() - chatData.botPausedAt) / (1000 * 60 * 60)).toFixed(1);
      console.log(`[StateSpeed] Bot paused for "${chatName}" (manual message detected). Skipping.`);
      logActivity(`⏸️ Bot paused for ${chatName} (${hoursLeft}h left) — human is talking`);
      return;
    }

    // STEP 4b: Spam Filter (5-min cooldown)
    if (chatData.lastAutoReply && (Date.now() - chatData.lastAutoReply) < 5 * 60 * 1000) {
      const minsLeft = (5 - (Date.now() - chatData.lastAutoReply) / (1000 * 60)).toFixed(1);
      console.log(`[StateSpeed] Spam filter: already replied to "${chatName}" within 5 min.`);
      logActivity(`🚫 Spam filter: ${chatName} on cooldown (${minsLeft}m left)`);
      return;
    }

    // Get the template text
    const templates = await getTemplates();
    let replyText = '';

    switch (templateKey) {
      case 'firstTime':
        replyText = templates.firstTime;
        break;
      case 'returning':
        replyText = templates.returning;
        break;
      case 'afterHours':
        replyText = templates.afterHours;
        break;
      case 'urgency':
        replyText = templates.urgency ||
          'We have received your message and our team is currently looking into this. A developer will follow up with you shortly.';
        break;
      default:
        return;
    }

    if (!replyText) return;

    // Throttle: random delay 1500–3000ms
    const delay = 1500 + Math.random() * 1500;
    console.log(`[StateSpeed] Sending reply in ${Math.round(delay)}ms...`);

    setTimeout(async () => {
      const sent = await simulateSendMessage(replyText);
      if (sent) {
        await updateChatData(chatName, { lastAutoReply: Date.now() });
        await updateInteractionTime(chatName);
        const label = {
          firstTime: 'First-Time',
          returning: 'Returning Contact',
          afterHours: 'After-Hours',
          urgency: 'High Volume/Queue',
        }[templateKey] || templateKey;
        logActivity(`📤 Auto-replied to ${chatName} (${label})`);
      }
    }, delay);
  }

  // ---------------------------------------------------------------------------
  // 11. INPUT SIMULATION — Realistic message sending
  // ---------------------------------------------------------------------------
  async function simulateSendMessage(text) {
    const composeBox = document.querySelector(SELECTORS.composeBox);
    if (!composeBox) {
      console.error('[StateSpeed] Compose box not found.');
      return false;
    }

    // Flag so the manual-message detector ignores this outgoing message
    window._stateSpeedSending = true;

    // Focus the compose box
    composeBox.focus();

    // Clear any existing text
    composeBox.textContent = '';

    // Use execCommand to insert text (triggers React state updates)
    document.execCommand('insertText', false, text);

    // Dispatch an input event to ensure React picks it up
    composeBox.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: text,
    }));

    // Small pause to let React process
    await sleep(300);

    // Press Enter to send
    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    });
    composeBox.dispatchEvent(enterEvent);

    console.log(`[StateSpeed] Message sent: "${text.substring(0, 50)}..."`);

    // Delay clearing the flag so the MutationObserver fires while it's still set
    setTimeout(() => { window._stateSpeedSending = false; }, 1000);

    return true;
  }

  // ---------------------------------------------------------------------------
  // 12. MANUAL MESSAGE DETECTION (bot-pause flag)
  // ---------------------------------------------------------------------------
  function detectManualMessages() {
    // We watch for outgoing messages that weren't sent by us
    const container = document.querySelector('#main');
    if (!container) return;

    const outObserver = new MutationObserver(debounce(async () => {
      // If we detect outgoing messages and we didn't initiate them,
      // set the bot-paused flag. We use a flag `_stateSpeedSending` to
      // differentiate between our messages and manual ones.
      if (window._stateSpeedSending) return;

      const outMsgs = container.querySelectorAll(SELECTORS.messageOut);
      if (outMsgs.length > 0) {
        const chatHeader = document.querySelector('#main header span[title]');
        const chatName = chatHeader ? chatHeader.getAttribute('title') : 'Unknown';

        const chatData = await getChatData(chatName);
        const lastOut = outMsgs[outMsgs.length - 1];
        const outId = generateMessageId(lastOut);

        if (outId !== chatData.lastKnownOutId) {
          // This is a new outgoing message we didn't send
          await updateChatData(chatName, {
            botPaused: true,
            botPausedAt: Date.now(),
            lastKnownOutId: outId,
          });
          console.log(`[StateSpeed] Manual message detected in "${chatName}". Bot paused for 2h.`);
          logActivity(`✋ Manual reply detected in ${chatName} — bot paused 2h`);
        }
      }
    }, 500));

    outObserver.observe(container, { childList: true, subtree: true });
  }

  // Note: _stateSpeedSending flag is managed inside simulateSendMessage directly

  // ---------------------------------------------------------------------------
  // 13. STORAGE HELPERS
  // ---------------------------------------------------------------------------
  async function getTemplates() {
    const data = await chrome.storage.local.get(['templates']);
    return data.templates || {
      firstTime: 'Welcome to StateSpeed Solutions. We specialize in building robust software, web applications, and intelligent systems. Please reply with a brief description of your project.',
      returning: 'Welcome back to StateSpeed Solutions. How can our development team assist you today?',
      afterHours: 'You have reached StateSpeed Solutions outside our operating hours (09:00 - 17:00 WAT). Please leave your project details and we will reply promptly on the next business day.',
      urgency: 'We have received your message and our team is currently looking into this. A developer will follow up with you shortly.',
    };
  }

  async function getChatData(chatName) {
    const key = `chat_${chatName.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const data = await chrome.storage.local.get([key]);
    return data[key] || {};
  }

  async function updateChatData(chatName, updates) {
    const key = `chat_${chatName.replace(/[^a-zA-Z0-9]/g, '_')}`;
    const existing = await getChatData(chatName);
    await chrome.storage.local.set({ [key]: { ...existing, ...updates } });
  }

  async function getLastInteractionTime(chatName) {
    const chatData = await getChatData(chatName);
    return chatData.lastInteraction || null;
  }

  async function updateInteractionTime(chatName) {
    await updateChatData(chatName, { lastInteraction: Date.now() });
  }

  // ---------------------------------------------------------------------------
  // 14. BACKGROUND COMMUNICATION
  // ---------------------------------------------------------------------------
  function notifyBackground(message) {
    try {
      chrome.runtime.sendMessage(message);
    } catch (e) {
      console.warn('[StateSpeed] Failed to send message to background:', e);
    }
  }

  function logActivity(text) {
    const timestamp = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    notifyBackground({
      type: 'LOG_ACTIVITY',
      entry: `[${timestamp}] ${text}`,
    });
    // Trigger local floating UI update if it exists
    if (typeof updateFloatingDashboardUI === 'function') {
      setTimeout(updateFloatingDashboardUI, 500);
    }
  }

  // ---------------------------------------------------------------------------
  // 15. UTILITY FUNCTIONS
  // ---------------------------------------------------------------------------
  function debounce(fn, ms) {
    let timer;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function findLastOutgoing(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].matches(SELECTORS.messageOut)) {
        return messages[i];
      }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 16. IN-PAGE FLOATING DASHBOARD (Shadow DOM)
  // ---------------------------------------------------------------------------
  let dashboardShadowRoot = null;

  function injectFloatingDashboard() {
    if (document.getElementById('statespeed-dashboard-host')) return;

    const host = document.createElement('div');
    host.id = 'statespeed-dashboard-host';
    host.style.position = 'fixed';
    host.style.bottom = '20px';
    host.style.right = '20px';
    host.style.zIndex = '999999';
    host.style.fontFamily = 'system-ui, -apple-system, sans-serif';

    document.body.appendChild(host);
    dashboardShadowRoot = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        --bg: #1a1a2e;
        --surface: #16213e;
        --border: #30363d;
        --text: #e6edf3;
        --muted: #8b949e;
        --accent: #238636;
        --danger: #da3633;
      }
      .container {
        width: 320px;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 12px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.5);
        color: var(--text);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        transition: height 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        height: 60vh;
        max-height: 480px;
      }
      .container.minimized {
        height: 48px !important;
      }
      .header {
        height: 48px;
        min-height: 48px;
        padding: 0 16px;
        background: var(--surface);
        display: flex;
        align-items: center;
        justify-content: space-between;
        cursor: pointer;
        border-bottom: 1px solid var(--border);
        user-select: none;
      }
      .header-title {
        font-weight: 600;
        font-size: 14px;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .status-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--muted);
      }
      .status-dot.active { background: var(--accent); }
      .status-dot.paused { background: var(--danger); }
      
      .toggle-btn {
        background: none;
        border: none;
        color: var(--text);
        cursor: pointer;
        font-size: 18px;
        padding: 4px;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .toggle-btn:hover { color: var(--accent); }
      
      .content {
        padding: 12px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 12px;
        flex: 1;
      }
      .content::-webkit-scrollbar { width: 6px; }
      .content::-webkit-scrollbar-thumb { background: var(--border); border-radius: 3px; }
      
      .section {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 10px;
      }
      .section-title {
        font-size: 11px;
        text-transform: uppercase;
        color: var(--muted);
        margin: 0 0 8px 0;
        font-weight: 600;
        letter-spacing: 0.5px;
      }
      
      .queue-list, .log-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .queue-item {
        font-size: 12px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 6px;
        background: rgba(255,255,255,0.03);
        border-radius: 4px;
      }
      .queue-name { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px; }
      .queue-state { font-size: 11px; color: var(--muted); white-space: nowrap; }
      
      .log-item {
        font-size: 11px;
        font-family: monospace;
        color: var(--muted);
        line-height: 1.4;
        padding-bottom: 4px;
        border-bottom: 1px dashed var(--border);
      }
      .log-item:last-child { border-bottom: none; }
    `;

    const container = document.createElement('div');
    container.className = 'container minimized';

    container.innerHTML = `
      <div class="header" id="drag-header">
        <div class="header-title">
          <div class="status-dot active" id="bot-status-dot"></div>
          StateSpeed Live
        </div>
        <button class="toggle-btn" id="min-btn">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"></polyline></svg>
        </button>
      </div>
      <div class="content" id="dashboard-content">
        <div class="section">
          <h4 class="section-title">Live Chat States</h4>
          <ul class="queue-list" id="ui-queue-list">
            <li class="queue-item" style="justify-content:center; color: var(--muted);">Scanning chats...</li>
          </ul>
        </div>
        <div class="section">
          <h4 class="section-title">Recent Activity</h4>
          <div class="log-list" id="ui-activity-log">
            <div class="log-item">Awaiting activity...</div>
          </div>
        </div>
      </div>
    `;

    dashboardShadowRoot.appendChild(style);
    dashboardShadowRoot.appendChild(container);

    const header = dashboardShadowRoot.getElementById('drag-header');
    header.addEventListener('click', () => {
      const isMin = container.classList.toggle('minimized');
      dashboardShadowRoot.getElementById('min-btn').innerHTML = isMin
        ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>'
        : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"></polyline></svg>';
    });

    let isDragging = false;
    let currentX;
    let currentY;
    let initialX;
    let initialY;
    let xOffset = 0;
    let yOffset = 0;

    header.addEventListener("mousedown", (e) => {
      if (e.target.closest('#min-btn')) return;
      initialX = e.clientX - xOffset;
      initialY = e.clientY - yOffset;
      isDragging = true;
    });
    document.addEventListener("mouseup", () => {
      initialX = currentX;
      initialY = currentY;
      isDragging = false;
    });
    document.addEventListener("mousemove", (e) => {
      if (isDragging) {
        e.preventDefault();
        currentX = e.clientX - initialX;
        currentY = e.clientY - initialY;
        xOffset = currentX;
        yOffset = currentY;
        host.style.transform = `translate3d(${currentX}px, ${currentY}px, 0)`;
      }
    });

    // Listen to storage changes actively for immediate UI sync
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.liveQueue || changes.activityLog || changes.enabled)) {
        updateFloatingDashboardUI();
      }
    });

    // Initial paint
    updateFloatingDashboardUI();
  }

  function updateFloatingDashboardUI() {
    if (!dashboardShadowRoot) return;

    chrome.storage.local.get(['liveQueue', 'activityLog', 'enabled'], (data) => {
      const dot = dashboardShadowRoot.getElementById('bot-status-dot');
      if (dot) dot.className = `status-dot ${data.enabled ? 'active' : 'paused'}`;

      const queueList = dashboardShadowRoot.getElementById('ui-queue-list');
      if (queueList && data.liveQueue) {
        if (data.liveQueue.length === 0) {
          queueList.innerHTML = '<li class="queue-item" style="justify-content:center; color: var(--muted);">No active Tasks</li>';
        } else {
          queueList.innerHTML = data.liveQueue.map(item => `
            <li class="queue-item">
              <span class="queue-name">${item.name}</span>
              <span class="queue-state">${item.state}</span>
            </li>
          `).join('');
        }
      }

      const logList = dashboardShadowRoot.getElementById('ui-activity-log');
      if (logList && data.activityLog) {
        if (data.activityLog.length === 0) {
          logList.innerHTML = '<div class="log-item">Awaiting activity...</div>';
        } else {
          logList.innerHTML = data.activityLog.map(log => `
            <div class="log-item">${log}</div>
          `).join('');
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 17. BOOT
  // ---------------------------------------------------------------------------
  window._stateSpeedSending = false;

  // Start everything
  init().then(() => {
    // Inject the isolated floating dashboard
    setTimeout(injectFloatingDashboard, 1500);

    // Attach manual message detector after a delay to let the DOM settle
    setTimeout(() => {
      const container = document.querySelector('#main');
      if (container) detectManualMessages();
    }, 3000);
  });

})();
