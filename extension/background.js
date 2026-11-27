importScripts('settings.js');

const SERVER = 'http://127.0.0.1:5000';
const POLL_MS = 1000;
const CLICK_GRAB_WINDOW_MS = 10000; // how long a "click, then grab" survives a page load

// "Not set" counts as enabled everywhere.
const isOn = (data) => data.enabled !== false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Only write defaults on a fresh install; updates/reloads keep the user's choices.
chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === 'install') chrome.storage.local.set({ ...GRABBER_DEFAULTS });
    refreshBadge();
});
chrome.runtime.onStartup.addListener(refreshBadge);
refreshBadge();

function refreshBadge() {
    chrome.storage.local.get('enabled', (data) => updateBadge(isOn(data)));
}

function updateBadge(enabled) {
    const prefix = enabled ? 'on' : 'off';
    chrome.action.setIcon({
        path: {
            16: `/icons/${prefix}_16.png`,
            32: `/icons/${prefix}_32.png`,
            48: `/icons/${prefix}_48.png`,
            128: `/icons/${prefix}_128.png`
        }
    }, () => {
        if (chrome.runtime.lastError) console.error('Icon change failed:', chrome.runtime.lastError);
    });
    chrome.action.setTitle({ title: `Doxy's Media Grabber (${enabled ? 'Enabled' : 'Disabled'})` });
    chrome.action.setBadgeText({ text: '' });
}

// The popup writes settings; keep the icon in sync with the on/off switch.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'enabled' in changes) updateBadge(changes.enabled.newValue !== false);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return false;
    const key = `clickGrab_${tabId}`;

    switch (message.action) {
        case 'downloadMedia':
            if (message.url) handleDownload(message, sender);
            return false;

        // "Click, then grab": the click may load a whole new page, which kills the
        // content script. Remember it per tab so the new page can finish the grab.
        case 'armClickGrab':
            chrome.storage.session.set({ [key]: Date.now() });
            return false;
        case 'disarmClickGrab':
            chrome.storage.session.remove(key);
            return false;
        case 'consumeClickGrab':
            chrome.storage.session.get(key, (data) => {
                chrome.storage.session.remove(key);
                const armedAt = data[key];
                sendResponse({ armed: !!armedAt && Date.now() - armedAt < CLICK_GRAB_WINDOW_MS });
            });
            return true; // async sendResponse
    }
    return false;
});

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(`clickGrab_${tabId}`));

async function readJson(res) {
    try { return await res.json(); } catch { return {}; }
}

async function handleDownload(msg, sender) {
    const reply = (ok, detail) => chrome.tabs.sendMessage(
        sender.tab.id,
        { action: 'downloadResult', id: msg.id, ok, detail },
        { frameId: sender.frameId }
    ).catch(() => {});

    const { enabled } = await chrome.storage.local.get('enabled');
    if (enabled === false) return;

    let job;
    try {
        const res = await fetch(`${SERVER}/download`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                url: msg.url,
                kind: msg.kind,
                referer: msg.pageUrl,
                userAgent: navigator.userAgent
            })
        });
        job = await readJson(res);
        if (!res.ok) return reply(false, job.message || `Server error ${res.status}`);
        if (!job.id) return reply(false, 'Server is an old version, restart the new server.py');
    } catch {
        return browserFallback(msg, reply); // server not running
    }

    // Poll until the job finishes. Each fetch also keeps the service worker alive.
    for (;;) {
        await sleep(POLL_MS);
        try {
            const res = await fetch(`${SERVER}/status/${job.id}`);
            const status = await readJson(res);
            if (status.status === 'success') return reply(true, status.file);
            if (!res.ok || status.status === 'error') return reply(false, status.message || 'Download failed');
        } catch {
            return reply(false, 'Lost connection to the server');
        }
    }
}

// Without the server we can still save direct media files, but not page URLs
// (that would just save the HTML page).
function browserFallback(msg, reply) {
    const direct = msg.kind !== 'page' && /^(https?|data):/i.test(msg.url);
    if (!direct) {
        console.warn('Server offline and media is not a direct file; nothing saved.');
        return reply(false, 'Server offline, run Install.bat');
    }
    console.warn('Server offline, falling back to a browser download.');
    chrome.downloads.download({ url: msg.url, saveAs: false }, () => {
        if (chrome.runtime.lastError) reply(false, chrome.runtime.lastError.message);
        else reply(true, 'browser download');
    });
}
