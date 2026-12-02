// Shared by the background worker, content script and popup.

const GRABBER_DEFAULTS = Object.freeze({
    enabled: true,
    mode: 'direct',          // 'direct' = download what's hovered, 'click' = click it, then download what opens
    clickImagesOnly: false,  // in click mode, only click images; videos download directly
    hoverGlow: true,         // green outline around the media under the cursor
    hotkey: { code: 'Quote', key: "'", ctrl: false, alt: false, shift: false, meta: false }
});

function grabberHotkeyLabel(h) {
    const parts = [];
    if (h.ctrl) parts.push('Ctrl');
    if (h.alt) parts.push('Alt');
    if (h.shift) parts.push('Shift');
    if (h.meta) parts.push('Win');
    let name;
    if (/^Key[A-Z]$/.test(h.code)) name = h.code.slice(3);
    else if (/^Digit\d$/.test(h.code)) name = h.code.slice(5);
    else if (h.code === 'Space') name = 'Space';
    else if (h.key && h.key.length === 1) name = h.key.toUpperCase();
    else name = h.key || h.code;
    parts.push(name);
    return parts.join(' + ');
}

// Matched on the physical key (code) so Shift/layout changes don't alter which key it is.
function grabberMatchesHotkey(e, h) {
    return e.code === h.code &&
        e.ctrlKey === !!h.ctrl && e.altKey === !!h.alt &&
        e.shiftKey === !!h.shift && e.metaKey === !!h.meta;
}
