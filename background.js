// =============================================================================
// StateSpeed WhatsApp Web Automator — Background Service Worker
// =============================================================================

'use strict';

// ---------------------------------------------------------------------------
// 1. KEEP-ALIVE: Prevent Chrome from killing the WhatsApp Web tab
// ---------------------------------------------------------------------------
chrome.alarms.create('keepAlive', { periodInMinutes: 1 });

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'keepAlive') {
        // Ping all tabs running WhatsApp Web
        chrome.tabs.query({ url: 'https://web.whatsapp.com/*' }, (tabs) => {
            for (const tab of tabs) {
                chrome.tabs.sendMessage(tab.id, { type: 'KEEP_ALIVE_PING' }).catch(() => {
                    // Tab may not have content script ready yet — ignore
                });
            }
        });
    }
});

// ---------------------------------------------------------------------------
// 2. MESSAGE LISTENER (dispatches all incoming messages from content script)
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.type) {

        case 'LOGIN_STATE':
            handleLoginStateChange(message.state);
            break;

        case 'LOG_ACTIVITY':
            addActivityLogEntry(message.entry);
            break;

        case 'NEEDS_ATTENTION':
            addActivityLogEntry(`🔔 ${message.chatName} needs human attention`);
            break;

        case 'URGENCY_ALERT':
            handleUrgencyAlert(message.chatName, message.text);
            break;

        case 'FORCE_NATIVE_CLICK':
            triggerNativeClick(sender.tab.id, message.x, message.y);
            break;

        default:
            break;
    }

    sendResponse({ ok: true });
    return true; // Keep the message channel open for async responses
});

// ---------------------------------------------------------------------------
// 3. LOGIN STATE HANDLER
// ---------------------------------------------------------------------------
async function handleLoginStateChange(state) {
    await chrome.storage.local.set({ connectionState: state });

    if (state === 'logged_in') {
        console.log('[StateSpeed] Active session detected.');
        console.log('[StateSpeed BG] WhatsApp reconnected.');
    } else {
        console.log('[StateSpeed] Session disconnected. Waiting for QR scan...');
        console.log('[StateSpeed BG] WhatsApp disconnected. Dispatching alerts...');
        const alertMessage = '🚨 StateSpeed Alert: WhatsApp Web has disconnected. Please scan the QR code to resume bot operations.';
        await sendTelegramNotification(alertMessage);
        await sendEmailWebhook({
            subject: 'StateSpeed Alert: WhatsApp Disconnected',
            body: alertMessage,
        });
    }
}

// ---------------------------------------------------------------------------
// 3b. NATIVE HARDWARE CLICK SPOOFER (CDP)
// ---------------------------------------------------------------------------
async function triggerNativeClick(tabId, x, y) {
    const target = { tabId: tabId };
    try {
        await chrome.debugger.attach(target, "1.3");

        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: x,
            y: y
        });

        // Small delay to simulate human movement
        await new Promise(r => setTimeout(r, 50));

        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: x,
            y: y,
            button: "left",
            clickCount: 1
        });

        await new Promise(r => setTimeout(r, 50 + Math.random() * 50));

        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: x,
            y: y,
            button: "left",
            clickCount: 1
        });

        await chrome.debugger.detach(target);
        console.log(`[StateSpeed] Native CDP click fired at ${x},${y}`);
    } catch (e) {
        console.error("[StateSpeed] Native click spoofer failed:", e);
        // If debugger was attached but crashed, ensure detachment
        chrome.debugger.detach(target).catch(() => { });
    }
}

// ---------------------------------------------------------------------------
// 4. URGENCY ALERT HANDLER
// ---------------------------------------------------------------------------
async function handleUrgencyAlert(chatName, text) {
    const alertMessage = `🚨 URGENT from ${chatName}: "${text.substring(0, 200)}"`;
    await sendTelegramNotification(alertMessage);
    addActivityLogEntry(`🚨 Urgency alert sent for ${chatName}`);
}

// ---------------------------------------------------------------------------
// 5. TELEGRAM NOTIFICATIONS
// ---------------------------------------------------------------------------
async function sendTelegramNotification(text) {
    try {
        const config = await chrome.storage.local.get(['telegramBotToken', 'telegramChatId']);
        const { telegramBotToken, telegramChatId } = config;

        if (!telegramBotToken || !telegramChatId) {
            console.log('[StateSpeed BG] Telegram not configured. Skipping notification.');
            return;
        }

        const url = `https://api.telegram.org/bot${telegramBotToken}/sendMessage`;
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: telegramChatId,
                text: text,
                parse_mode: 'HTML',
            }),
        });

        if (!response.ok) {
            const errBody = await response.text();
            console.error('[StateSpeed BG] Telegram API error:', errBody);
        } else {
            console.log('[StateSpeed BG] Telegram notification sent.');
        }
    } catch (err) {
        console.error('[StateSpeed BG] Telegram send failed:', err);
    }
}

// ---------------------------------------------------------------------------
// 6. EMAIL WEBHOOK NOTIFICATIONS
// ---------------------------------------------------------------------------
async function sendEmailWebhook(payload) {
    try {
        const config = await chrome.storage.local.get(['emailWebhookUrl']);
        const { emailWebhookUrl } = config;

        if (!emailWebhookUrl) {
            console.log('[StateSpeed BG] Email webhook not configured. Skipping.');
            return;
        }

        const response = await fetch(emailWebhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                subject: payload.subject || 'StateSpeed Notification',
                body: payload.body || '',
                timestamp: new Date().toISOString(),
                source: 'StateSpeed WhatsApp Automator',
            }),
        });

        if (!response.ok) {
            console.error('[StateSpeed BG] Email webhook error:', response.statusText);
        } else {
            console.log('[StateSpeed BG] Email webhook dispatched.');
        }
    } catch (err) {
        console.error('[StateSpeed BG] Email webhook failed:', err);
    }
}

// ---------------------------------------------------------------------------
// 7. ACTIVITY LOG MANAGEMENT
// ---------------------------------------------------------------------------
async function addActivityLogEntry(entry) {
    const data = await chrome.storage.local.get(['activityLog']);
    const log = data.activityLog || [];

    log.push(entry);

    // Keep only the last 10 entries
    while (log.length > 10) {
        log.shift();
    }

    await chrome.storage.local.set({ activityLog: log });
}

// ---------------------------------------------------------------------------
// 8. EXTENSION INSTALL HANDLER — set defaults
// ---------------------------------------------------------------------------
chrome.runtime.onInstalled.addListener(async () => {
    console.log('[StateSpeed BG] Extension installed. Setting defaults...');

    const existing = await chrome.storage.local.get(null);

    const defaults = {
        enabled: true,
        connectionState: 'unknown',
        activityLog: [],
        businessHours: { start: 9, end: 17 },
        templates: {
            firstTime: 'Welcome to StateSpeed Solutions. We specialize in building robust software, web applications, and intelligent systems. Please reply with a brief description of your project.',
            returning: 'Welcome back to StateSpeed Solutions. How can our development team assist you today?',
            afterHours: 'You have reached StateSpeed Solutions outside our operating hours (09:00 - 17:00 WAT). Please leave your project details and we will reply promptly on the next business day.',
            urgency: 'We have received your message and our team is currently looking into this. A developer will follow up with you shortly.',
        },
        telegramBotToken: '',
        telegramChatId: '',
        emailWebhookUrl: '',
    };

    // Only set defaults for keys that don't already exist
    const toSet = {};
    for (const [key, value] of Object.entries(defaults)) {
        if (!(key in existing)) {
            toSet[key] = value;
        }
    }

    if (Object.keys(toSet).length > 0) {
        await chrome.storage.local.set(toSet);
    }

    console.log('[StateSpeed BG] Defaults initialized.');
});
