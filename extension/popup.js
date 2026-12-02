const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;
let settings = { ...GRABBER_DEFAULTS };
let recording = false;

const sameKey = (a, b) => ['code', 'ctrl', 'alt', 'shift', 'meta'].every((k) => !!a[k] === !!b[k] && (k !== 'code' || a.code === b.code));

function render() {
    $('power').classList.toggle('on', settings.enabled);
    $('power').setAttribute('aria-pressed', settings.enabled);
    $('main').classList.toggle('off', !settings.enabled);

    for (const row of document.querySelectorAll('[data-mode]')) {
        const active = row.dataset.mode === settings.mode;
        row.classList.toggle('active', active);
        row.setAttribute('aria-checked', active);
    }
    $('sub').classList.toggle('open', settings.mode === 'click');
    $('imagesOnlySwitch').classList.toggle('on', settings.clickImagesOnly);
    $('imagesOnly').setAttribute('aria-checked', settings.clickImagesOnly);
    $('glowSwitch').classList.toggle('on', settings.hoverGlow);
    $('glow').setAttribute('aria-checked', settings.hoverGlow);

    $('kbd').textContent = recording ? '…' : grabberHotkeyLabel(settings.hotkey);
    $('kbd').classList.toggle('rec', recording);
    $('reset').classList.toggle('show', !recording && !sameKey(settings.hotkey, GRABBER_DEFAULTS.hotkey));
}

function save(patch) {
    settings = { ...settings, ...patch };
    store.set(patch);
    render();
}

store.get(GRABBER_DEFAULTS, (s) => {
    settings = s;
    render();
    requestAnimationFrame(() => document.body.classList.add('ready')); // animate later changes only
});

$('power').addEventListener('click', () => save({ enabled: !settings.enabled }));
for (const row of document.querySelectorAll('[data-mode]')) {
    row.addEventListener('click', () => save({ mode: row.dataset.mode }));
}
$('imagesOnly').addEventListener('click', () => save({ clickImagesOnly: !settings.clickImagesOnly }));
$('glow').addEventListener('click', () => save({ hoverGlow: !settings.hoverGlow }));

// ---- shortcut recording
$('keyRow').addEventListener('click', () => { recording = !recording; render(); });
$('reset').addEventListener('click', (e) => {
    e.stopPropagation();
    recording = false;
    save({ hotkey: GRABBER_DEFAULTS.hotkey });
});

document.addEventListener('keydown', (e) => {
    if (!recording) {
        if ((e.key === 'Enter' || e.key === ' ') && document.activeElement === $('keyRow')) {
            e.preventDefault();
            recording = true;
            render();
        }
        return;
    }
    e.preventDefault();
    if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return; // wait for the real key
    recording = false;
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return render();
    save({ hotkey: { code: e.code, key: e.key, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey } });
});

// ---- server status (the dot next to the name)
(async () => {
    const set = (cls, tip) => { $('dot').className = 'dot ' + cls; $('dot').title = tip; };
    try {
        const res = await fetch('http://127.0.0.1:5000/health', { cache: 'no-store' });
        const info = res.ok ? await res.json().catch(() => null) : null;
        if (info?.app === 'doxys-media-grabber') set('ok', `Server ${info.version}`);
        else set('warn', 'Old server, reinstall it');
    } catch {
        set('bad', 'Server offline, run Install.bat');
    }
})();
