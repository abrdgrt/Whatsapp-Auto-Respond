// =============================================================================
// StateSpeed WhatsApp Web Automator — Popup Script
// =============================================================================

(function () {
    'use strict';

    // ---------------------------------------------------------------------------
    // 1. DOM REFS
    // ---------------------------------------------------------------------------
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);

    const masterToggle = $('#masterToggle');
    const toggleDesc = $('#toggleDesc');
    const statusDot = $('#statusDot');
    const statusLabel = $('#statusLabel');
    const activityLog = $('#activityLog');
    const clearLogBtn = $('#clearLogBtn');

    // Template fields
    const tplFirstTime = $('#tplFirstTime');
    const tplReturning = $('#tplReturning');
    const tplAfterHours = $('#tplAfterHours');
    const tplUrgency = $('#tplUrgency');
    const saveTemplatesBtn = $('#saveTemplatesBtn');
    const templatesFeedback = $('#templatesFeedback');

    // Settings fields
    const hoursStart = $('#hoursStart');
    const hoursEnd = $('#hoursEnd');
    const telegramToken = $('#telegramToken');
    const telegramChatId = $('#telegramChatId');
    const emailWebhookUrl = $('#emailWebhookUrl');
    const saveSettingsBtn = $('#saveSettingsBtn');
    const settingsFeedback = $('#settingsFeedback');

    // ---------------------------------------------------------------------------
    // 2. TAB NAVIGATION
    // ---------------------------------------------------------------------------
    $$('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const tabName = btn.dataset.tab;

            // Update active tab button
            $$('.tab-btn').forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');

            // Update active panel
            $$('.tab-panel').forEach((p) => p.classList.remove('active'));
            $(`#panel-${tabName}`).classList.add('active');
        });
    });

    // ---------------------------------------------------------------------------
    // 3. POPULATE HOUR SELECTORS
    // ---------------------------------------------------------------------------
    function populateHourSelectors() {
        for (let h = 0; h < 24; h++) {
            const label = `${String(h).padStart(2, '0')}:00`;
            const optStart = new Option(label, h);
            const optEnd = new Option(label, h);
            hoursStart.appendChild(optStart);
            hoursEnd.appendChild(optEnd);
        }
    }
    populateHourSelectors();

    // ---------------------------------------------------------------------------
    // 4. LOAD SAVED STATE
    // ---------------------------------------------------------------------------
    async function loadState() {
        const data = await chrome.storage.local.get([
            'enabled',
            'connectionState',
            'activityLog',
            'templates',
            'businessHours',
            'telegramBotToken',
            'telegramChatId',
            'emailWebhookUrl',
        ]);

        // Master toggle
        const isEnabled = data.enabled !== false;
        masterToggle.checked = isEnabled;
        updateToggleDesc(isEnabled);

        // Connection status
        updateConnectionStatus(data.connectionState || 'unknown');

        // Activity log
        renderActivityLog(data.activityLog || []);

        // Templates
        const tpl = data.templates || {};
        tplFirstTime.value = tpl.firstTime || '';
        tplReturning.value = tpl.returning || '';
        tplAfterHours.value = tpl.afterHours || '';
        tplUrgency.value = tpl.urgency || '';

        // Business hours
        const hours = data.businessHours || { start: 9, end: 17 };
        hoursStart.value = hours.start;
        hoursEnd.value = hours.end;

        // Notification config
        telegramToken.value = data.telegramBotToken || '';
        telegramChatId.value = data.telegramChatId || '';
        emailWebhookUrl.value = data.emailWebhookUrl || '';
    }

    // ---------------------------------------------------------------------------
    // 5. MASTER TOGGLE
    // ---------------------------------------------------------------------------
    masterToggle.addEventListener('change', async () => {
        const isEnabled = masterToggle.checked;
        await chrome.storage.local.set({ enabled: isEnabled });
        updateToggleDesc(isEnabled);
    });

    function updateToggleDesc(isEnabled) {
        toggleDesc.textContent = isEnabled ? 'Bot is active' : 'Bot is paused';
        toggleDesc.style.color = isEnabled ? '#3fb950' : '#f85149';
    }

    // ---------------------------------------------------------------------------
    // 6. CONNECTION STATUS
    // ---------------------------------------------------------------------------
    function updateConnectionStatus(state) {
        statusDot.className = 'status-dot';

        switch (state) {
            case 'logged_in':
                statusDot.classList.add('connected');
                statusLabel.textContent = 'Connected';
                statusLabel.style.color = '#3fb950';
                break;
            case 'logged_out':
                statusDot.classList.add('disconnected');
                statusLabel.textContent = 'Disconnected';
                statusLabel.style.color = '#f85149';
                break;
            default:
                statusLabel.textContent = 'Checking...';
                statusLabel.style.color = '#8b949e';
                break;
        }
    }

    // ---------------------------------------------------------------------------
    // 7. ACTIVITY LOG
    // ---------------------------------------------------------------------------
    function renderActivityLog(entries) {
        if (entries.length === 0) {
            activityLog.innerHTML = '<div class="log-empty">No activity yet. Waiting for messages...</div>';
            return;
        }

        activityLog.innerHTML = entries
            .slice()
            .reverse() // Most recent first
            .map((entry) => `<div class="log-entry">${escapeHtml(entry)}</div>`)
            .join('');

        // Scroll to top (most recent)
        activityLog.scrollTop = 0;
    }

    clearLogBtn.addEventListener('click', async () => {
        await chrome.storage.local.set({ activityLog: [] });
        renderActivityLog([]);
    });

    // ---------------------------------------------------------------------------
    // 8. SAVE TEMPLATES
    // ---------------------------------------------------------------------------
    saveTemplatesBtn.addEventListener('click', async () => {
        const templates = {
            firstTime: tplFirstTime.value.trim(),
            returning: tplReturning.value.trim(),
            afterHours: tplAfterHours.value.trim(),
            urgency: tplUrgency.value.trim(),
        };

        await chrome.storage.local.set({ templates });
        showFeedback(templatesFeedback, '✓ Templates saved');
    });

    // ---------------------------------------------------------------------------
    // 9. SAVE SETTINGS
    // ---------------------------------------------------------------------------
    saveSettingsBtn.addEventListener('click', async () => {
        const businessHours = {
            start: parseInt(hoursStart.value, 10),
            end: parseInt(hoursEnd.value, 10),
        };

        await chrome.storage.local.set({
            businessHours,
            telegramBotToken: telegramToken.value.trim(),
            telegramChatId: telegramChatId.value.trim(),
            emailWebhookUrl: emailWebhookUrl.value.trim(),
        });

        showFeedback(settingsFeedback, '✓ Settings saved');
    });

    // ---------------------------------------------------------------------------
    // 10. FEEDBACK HELPER
    // ---------------------------------------------------------------------------
    function showFeedback(el, text) {
        el.textContent = text;
        el.style.opacity = '1';
        setTimeout(() => {
            el.style.opacity = '0';
            setTimeout(() => { el.textContent = ''; }, 200);
        }, 2000);
    }

    // ---------------------------------------------------------------------------
    // 11. HTML ESCAPE
    // ---------------------------------------------------------------------------
    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    // ---------------------------------------------------------------------------
    // 12. LIVE REFRESH (poll storage for updates)
    // ---------------------------------------------------------------------------
    let refreshInterval = null;

    function startLiveRefresh() {
        refreshInterval = setInterval(async () => {
            const data = await chrome.storage.local.get(['connectionState', 'activityLog', 'liveQueue']);
            updateConnectionStatus(data.connectionState || 'unknown');
            renderActivityLog(data.activityLog || []);

            // Render Live Queue
            const qDiv = document.getElementById('liveQueueLog');
            if (qDiv) {
                if (!data.liveQueue || data.liveQueue.length === 0) {
                    qDiv.innerHTML = '<div class="log-empty">Scanning chats...</div>';
                } else {
                    qDiv.innerHTML = data.liveQueue.map(t => `<div class="log-entry">${escapeHtml(t)}</div>`).join('');
                }
            }
        }, 1000); // 1 second polling for snappy UI
    }

    // Stop refreshing when popup closes
    window.addEventListener('beforeunload', () => {
        if (refreshInterval) clearInterval(refreshInterval);
    });

    // ---------------------------------------------------------------------------
    // 13. BOOT
    // ---------------------------------------------------------------------------
    loadState().then(() => {
        startLiveRefresh();
        console.log('[StateSpeed Popup] Loaded.');
    });

})();
