(() => {
    const CLICK_WAIT_MS = 8000;   // how long to wait for something to open after clicking
    const POLL_MS = 150;
    const MIN_SIDE = 80;          // ignore icons/avatars when looking for what opened

    let settings = { ...GRABBER_DEFAULTS };
    let hovered = null;          // { el, url, kind } for the media under the cursor
    let nextId = 1;
    let clickGrabBusy = false;
    const pending = new Map();   // request id -> element

    // ------------------------------------------------------------ settings

    chrome.storage.local.get(GRABBER_DEFAULTS, (s) => {
        settings = s;
        if (!s.enabled) setEnabled(false);
        else if (window === window.top) resumeClickGrabAfterNavigation();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        for (const [k, { newValue }] of Object.entries(changes)) {
            if (k in GRABBER_DEFAULTS) settings[k] = newValue ?? GRABBER_DEFAULTS[k];
        }
        if ('enabled' in changes) setEnabled(settings.enabled !== false);
        if ('hoverGlow' in changes) hovered?.el.classList.toggle('ext-hover', !!settings.hoverGlow);
    });

    function setEnabled(on) {
        settings.enabled = on;
        if (!on) {
            clearHover();
            for (const el of pending.values()) el.classList.remove('ext-loading', 'ext-success', 'ext-error');
            pending.clear();
        }
    }

    // ------------------------------------------------------------ styles

    const style = document.createElement('style');
    style.textContent = `
        .ext-hover   { outline: 1px solid #00ff00 !important; box-shadow: 0 0 4px #00ff00 !important; transition: outline 0.1s !important; }
        .ext-loading { outline: 1px solid yellow !important; box-shadow: 0 0 4px yellow !important; opacity: 0.8 !important; }
        .ext-success { outline: 1px solid cyan !important; box-shadow: 0 0 6px cyan !important; transition: all 0.2s !important; }
        .ext-error   { outline: 1px solid red !important; box-shadow: 0 0 6px red !important; transition: all 0.2s !important; }
    `;
    (document.head || document.documentElement).appendChild(style);

    // ------------------------------------------------------------ sound

    let audioCtx = null; // one shared context; browsers cap how many can exist
    function beep(from, to) {
        try {
            audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            const t = audioCtx.currentTime;
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(from, t);
            osc.frequency.exponentialRampToValueAtTime(to, t + 0.1);
            gain.gain.setValueAtTime(0.1, t);
            gain.gain.exponentialRampToValueAtTime(0.01, t + 0.3);
            osc.connect(gain).connect(audioCtx.destination);
            osc.start(t);
            osc.stop(t + 0.3);
        } catch { /* audio unavailable, ignore */ }
    }
    const playDing = () => beep(880, 440);
    const playError = () => beep(220, 150);

    // ------------------------------------------------------------ finding media

    const abs = (u) => { try { return new URL(u, document.baseURI).href; } catch { return null; } };

    // Highest-resolution candidate from srcset, falling back to what is displayed.
    function bestImageUrl(img) {
        let best = null, bestScore = 0;
        for (const part of (img.srcset || '').split(/,\s+/)) {
            const [u, desc = '1x'] = part.trim().split(/\s+/);
            if (!u) continue;
            const score = parseFloat(desc) * (desc.endsWith('w') ? 1 : 1000);
            if (score > bestScore) { bestScore = score; best = u; }
        }
        return (best && abs(best)) || img.currentSrc || img.src || null;
    }

    function videoUrl(video) {
        return video.currentSrc || video.src || video.querySelector('source[src]')?.src || '';
    }

    // For blob/MSE videos, find the post's own link so yt-dlp gets the right video
    // (the page URL is often a feed/timeline).
    function findPermalink(el) {
        const post = el.closest('shreddit-post');
        if (post?.getAttribute('permalink')) return abs(post.getAttribute('permalink'));

        const container = el.closest('article, [data-testid="tweet"], ytd-rich-item-renderer, ytd-video-renderer, ytd-reel-item-renderer');
        if (container) {
            const link = container.querySelector(
                'a[href*="/status/"]:has(time), a[href*="/status/"], a[href*="/p/"], a[href*="/reel/"], ' +
                'a[href*="/video/"], a[href*="/watch"], a[href*="/shorts/"]'
            );
            if (link) return link.href;
        }
        const anchor = el.closest('a[href]');
        if (anchor && /^https?:/.test(anchor.href)) return anchor.href;
        return location.href;
    }

    function mediaFromElement(el) {
        if (el instanceof HTMLImageElement) {
            const url = bestImageUrl(el);
            return url ? { el, url, kind: 'image' } : null;
        }
        if (el instanceof HTMLVideoElement) {
            const src = videoUrl(el);
            if (src && /^https?:/i.test(src)) return { el, url: src, kind: 'video' };
            return { el, url: findPermalink(el), kind: 'page' }; // blob:, MSE or not loaded yet
        }
        if (el === document.body || el === document.documentElement) return null;
        const bg = getComputedStyle(el).backgroundImage;
        const m = bg && bg !== 'none' && bg.match(/url\(["']?(.*?)["']?\)/);
        if (m) {
            const url = abs(m[1]);
            if (url && /^(https?|data):/i.test(url)) return { el, url, kind: 'image' };
        }
        return null;
    }

    // elementsFromPoint sees through transparent overlays (Instagram, X, ...) and we
    // descend into open shadow roots.
    function mediaAtPoint(x, y, root = document, depth = 0) {
        const stack = root.elementsFromPoint(x, y);
        for (const el of stack.slice(0, 15)) {
            if (el.shadowRoot && depth < 3 && el.shadowRoot !== root) {
                const inner = mediaAtPoint(x, y, el.shadowRoot, depth + 1);
                if (inner) return inner;
            }
            const media = mediaFromElement(el);
            if (media) return media;
        }
        return null;
    }

    function clearHover() {
        hovered?.el.classList.remove('ext-hover');
        hovered = null;
    }

    let rafPending = false, lastX = 0, lastY = 0;
    document.addEventListener('mousemove', (e) => {
        if (!settings.enabled || !e.isTrusted) return; // ignore events faked by the page
        lastX = e.clientX; lastY = e.clientY;
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => {
            rafPending = false;
            const media = mediaAtPoint(lastX, lastY);
            if (media?.el !== hovered?.el) clearHover();
            hovered = media; // also refreshes url if the src changed
            if (settings.hoverGlow) media?.el.classList.add('ext-hover');
        });
    }, { passive: true });

    document.documentElement.addEventListener('mouseleave', clearHover);

    // ------------------------------------------------------------ hotkey

    function isEditable(el) {
        if (!el || !(el instanceof Element)) return false;
        return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable;
    }

    window.addEventListener('keydown', (e) => {
        if (!e.isTrusted) return; // pages can't fake the shortcut to trigger downloads
        if (!settings.enabled || e.repeat || !grabberMatchesHotkey(e, settings.hotkey)) return;
        if (isEditable(e.composedPath()[0]) || isEditable(document.activeElement)) return;
        if (!hovered) return;

        // The shortcut is ours: keep the page from also acting on it.
        e.preventDefault();
        e.stopPropagation();

        const useClick = settings.mode === 'click' &&
            (!settings.clickImagesOnly || hovered.kind === 'image');
        if (useClick) clickThenGrab(hovered);
        else startDownload(hovered);
    }, true);

    // ------------------------------------------------------------ downloading

    function startDownload({ el, url, kind }) {
        const id = nextId++;
        el.classList.remove('ext-success', 'ext-error');
        el.classList.add('ext-loading');
        pending.set(id, el);
        try {
            chrome.runtime.sendMessage({ action: 'downloadMedia', id, url, kind, pageUrl: location.href });
        } catch {
            // Extension was reloaded; this old content script can no longer talk to it.
            finish(id, false, 'Extension reloaded, refresh the page');
        }
    }

    function flash(el, ok) {
        const cls = ok ? 'ext-success' : 'ext-error';
        el.classList.add(cls);
        setTimeout(() => el.classList.remove(cls), ok ? 500 : 1200);
    }

    // Small on-page message so failures say why.
    function showToast(text) {
        console.warn('[Media Grabber] Failed:', text);
        const toast = document.createElement('div');
        toast.textContent = `Media Grabber: ${text || 'Download failed'}`;
        toast.style.cssText = `
            position: fixed !important; top: 16px !important; right: 16px !important; z-index: 2147483647 !important;
            max-width: min(420px, 90vw) !important; padding: 10px 14px !important; border-radius: 6px !important;
            background: #2b0d0d !important; color: #ffd6d6 !important; border: 1px solid #ff4d4d !important;
            font: 13px/1.4 system-ui, sans-serif !important; box-shadow: 0 4px 12px rgba(0,0,0,.4) !important;
            word-break: break-word !important; pointer-events: none !important;`;
        document.documentElement.appendChild(toast);
        setTimeout(() => toast.remove(), 5000);
    }

    function fail(el, message) {
        playError();
        if (el) flash(el, false);
        showToast(message);
    }

    function finish(id, ok, detail) {
        const el = pending.get(id);
        if (!el) return;
        pending.delete(id);
        if (!settings.enabled) return;

        if (ok) playDing(); else { playError(); showToast(detail); }
        // Keep the yellow outline if another request for the same element is still running.
        if (![...pending.values()].includes(el)) el.classList.remove('ext-loading');
        flash(el, ok);
    }

    chrome.runtime.onMessage.addListener((msg) => {
        if (msg.action === 'downloadResult') finish(msg.id, msg.ok, msg.detail);
    });

    // ------------------------------------------------------------ click, then grab

    const mediaKey = (el) => el.currentSrc || el.src || '';

    function snapshotMedia() {
        const seen = new Map();
        for (const el of document.querySelectorAll('img, video')) seen.set(el, mediaKey(el));
        return seen;
    }

    // Visible area of an element inside the viewport.
    function visibleArea(el) {
        const r = el.getBoundingClientRect();
        if (r.width < MIN_SIDE || r.height < MIN_SIDE) return 0;
        if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return 0;
        const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
        const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
        return w > 0 && h > 0 ? w * h : 0;
    }

    function isLoaded(el) {
        if (el instanceof HTMLImageElement) return el.complete && el.naturalWidth > 0;
        return el.readyState >= 1 || !!mediaKey(el);
    }

    // Largest visible image/video that wasn't there (or had a different source) before.
    function biggestNewMedia(before) {
        let best = null, bestArea = 0;
        for (const el of document.querySelectorAll('img, video')) {
            if (before.has(el) && before.get(el) === mediaKey(el)) continue;
            const area = visibleArea(el);
            if (area > bestArea) { bestArea = area; best = el; }
        }
        return best;
    }

    // Wait until the opened media has appeared, loaded and stopped changing.
    async function waitForNewMedia(before) {
        const deadline = Date.now() + CLICK_WAIT_MS;
        let last = null, lastKey = '', stableFor = 0;
        while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, POLL_MS));
            const el = biggestNewMedia(before);
            if (el && el === last && mediaKey(el) === lastKey && isLoaded(el)) {
                if (++stableFor >= 2) return el;
            } else {
                stableFor = 0;
            }
            last = el;
            lastKey = el ? mediaKey(el) : '';
        }
        return last; // best effort: whatever showed up, even if still loading
    }

    function deepElementAt(x, y) {
        let el = document.elementFromPoint(x, y);
        while (el?.shadowRoot) {
            const inner = el.shadowRoot.elementFromPoint(x, y);
            if (!inner || inner === el) break;
            el = inner;
        }
        return el;
    }

    // A full pointer/mouse sequence, so sites that listen for pointerdown etc. react too.
    function simulateClick(el, x, y) {
        const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0 };
        const pointer = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
        el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
        el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
        el.dispatchEvent(new PointerEvent('pointerup', { ...pointer, buttons: 0 }));
        el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
        el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0, detail: 1 }));
    }

    const message = (action) => { try { chrome.runtime.sendMessage({ action }); } catch { /* reloaded */ } };

    async function clickThenGrab(media) {
        if (clickGrabBusy) return;
        clickGrabBusy = true;
        const source = media.el;
        source.classList.add('ext-loading');

        const before = snapshotMedia();
        // In case the click loads a new page, let that page finish the job.
        if (window === window.top) message('armClickGrab');

        // Click what the user would actually click: the topmost element under the cursor.
        const r = source.getBoundingClientRect();
        const inside = lastX >= r.left && lastX <= r.right && lastY >= r.top && lastY <= r.bottom;
        const x = inside ? lastX : r.left + r.width / 2;
        const y = inside ? lastY : r.top + r.height / 2;
        simulateClick(deepElementAt(x, y) || source, x, y);

        const opened = await waitForNewMedia(before);
        message('disarmClickGrab');
        clickGrabBusy = false;
        source.classList.remove('ext-loading');

        const found = opened && mediaFromElement(opened);
        if (!found) return fail(source, 'Nothing opened after clicking (try "Download what\'s hovered" mode)');
        startDownload(found);
    }

    // The click above navigated to a new page: grab the main media there.
    function resumeClickGrabAfterNavigation() {
        try {
            chrome.runtime.sendMessage({ action: 'consumeClickGrab' }, async (res) => {
                if (chrome.runtime.lastError || !res?.armed) return;
                const opened = await waitForNewMedia(new Map());
                const found = opened && mediaFromElement(opened);
                if (!found) return fail(null, 'Nothing to download found on the opened page');
                startDownload(found);
            });
        } catch { /* extension reloaded */ }
    }
})();
