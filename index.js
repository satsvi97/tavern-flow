/**
 * ✦ TAVERN FLOW ✦ — оптимизация SillyTavern без видимых изменений интерфейса.
 *
 * Что делает:
 *  1) content-visibility: auto на сообщениях (.mes) — браузер не раскладывает
 *     и не рисует сообщения за пределами экрана.
 *  2) IntersectionObserver: вне экрана ставит на паузу CSS-анимации и
 *     видео/аудио внутри сообщений, возвращает всё обратно при прокрутке.
 *  3) Небольшая диагностика: статистика и замер (прокрутка + стоимость
 *     пересчёта layout), чтобы видеть эффект до/после.
 *
 * Публичное API для тестов и консоли: window.TavernFlow
 */

import { extension_settings, getContext } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';

const MODULE_NAME = 'tavern-flow';
const EXT_VERSION = '0.2.0';
const EXT_BUILD = 6;

const defaultSettings = Object.freeze({
    enabled: true,
    contentVisibility: true,
    pauseOffscreen: true,
});

const BODY_ON = 'tavern-flow-on';
const BODY_CV = 'tavern-flow-cv';
const BODY_PAUSE = 'tavern-flow-pause';
const OFFSCREEN_CLASS = 'tavern-flow-offscreen';
// Зона паузы: сообщение оживает чуть заранее, но анимации за 150px от экрана
// уже не крутятся. content-visibility работает независимо от JS.
const PAUSE_MARGIN = '180px 0px 180px 0px';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const state = {
    observer: null,
    mutationObserver: null,
    mutationObserverObservedChat: null,
    observed: new WeakSet(),
    pausedMedia: new WeakMap(),
    pausedAnimations: new WeakMap(),
    trackedAnimations: new WeakMap(),
    visibilitySubs: new Set(),
    reducedMotion: null,
    rafId: 0,
    statsTimer: 0,
    ready: false,
};

function prefersReducedMotion() {
    if (!state.reducedMotion) {
        try { state.reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY); } catch { /* ignore */ }
    }
    return !!state.reducedMotion?.matches;
}

function getMesFor(el) {
    if (!el) return null;
    if (el.classList?.contains('mes')) return el;
    return el.closest ? el.closest('.mes') : null;
}

function emitVisibility(mes, visible) {
    const detail = { mes, visible };
    try {
        document.dispatchEvent(new CustomEvent('tavern-flow:visibility', { detail }));
    } catch { /* ignore */ }
    for (const cb of state.visibilitySubs) {
        try { cb(detail); } catch (err) { console.warn('Tavern Flow: visibility callback failed', err); }
    }
}

function getSettings() {
    if (!extension_settings[MODULE_NAME] || typeof extension_settings[MODULE_NAME] !== 'object') {
        extension_settings[MODULE_NAME] = structuredClone(defaultSettings);
    }
    const s = extension_settings[MODULE_NAME];
    for (const key of Object.keys(defaultSettings)) {
        if (typeof s[key] !== 'boolean') {
            s[key] = defaultSettings[key];
        }
    }
    return s;
}

function getChatEl() {
    return document.getElementById('chat');
}

function getMessageEls() {
    const chat = getChatEl();
    if (!chat) return [];
    return Array.from(chat.children).filter(el => el.classList?.contains('mes'));
}

// ---------------------------------------------------------------------------
// Наблюдатели
// ---------------------------------------------------------------------------

function onIntersect(entries) {
    for (const entry of entries) {
        const mes = entry.target;
        if (!mes.isConnected) continue;
        if (entry.isIntersecting) {
            mes.classList.remove(OFFSCREEN_CLASS);
            resumeMessageMedia(mes);
            resumeMessageAnimations(mes);
            emitVisibility(mes, true);
        } else {
            mes.classList.add(OFFSCREEN_CLASS);
            pauseMessageMedia(mes);
            pauseMessageAnimations(mes);
            emitVisibility(mes, false);
        }
    }
}

function onChatMutations(records) {
    for (const record of records) {
        for (const node of record.addedNodes) {
            if (node.nodeType === 1 && node.classList?.contains('mes')) {
                observeMessage(node);
            }
        }
        for (const node of record.removedNodes) {
            if (node.nodeType === 1 && node.classList?.contains('mes')) {
                unobserveMessage(node);
            }
        }
    }
}

function ensureObservers() {
    if (!state.observer) {
        state.observer = new IntersectionObserver(onIntersect, {
            root: null,
            rootMargin: PAUSE_MARGIN,
            threshold: 0,
        });
    }
    const chat = getChatEl();
    if (!chat) return;
    if (!state.mutationObserver) {
        state.mutationObserver = new MutationObserver(onChatMutations);
        state.mutationObserverObservedChat = chat;
        state.mutationObserver.observe(chat, { childList: true });
    } else if (state.mutationObserverObservedChat !== chat) {
        // Если #chat пересоздали (например, после смены темы), переподключаемся.
        state.mutationObserver.disconnect();
        state.mutationObserverObservedChat = chat;
        state.mutationObserver.observe(chat, { childList: true });
    }
}

function observeMessage(mes) {
    if (!state.observer || state.observed.has(mes)) return;
    state.observed.add(mes);
    state.observer.observe(mes);
}

function unobserveMessage(mes) {
    if (state.observer) state.observer.unobserve(mes);
    state.observed.delete(mes);
    state.pausedMedia.delete(mes);
    state.pausedAnimations.delete(mes);
    state.trackedAnimations.delete(mes);
    mes.classList.remove(OFFSCREEN_CLASS);
}

function scanMessages() {
    if (!state.observer) return;
    for (const mes of getMessageEls()) {
        observeMessage(mes);
    }
}

function pauseMessageMedia(mes) {
    const media = mes.querySelectorAll('video, audio');
    if (!media.length) return;
    const playing = [];
    for (const el of media) {
        if (!el.paused && !el.ended) {
            playing.push(el);
            try { el.pause(); } catch { /* ignore */ }
        }
    }
    if (playing.length) state.pausedMedia.set(mes, playing);
}

function resumeMessageMedia(mes) {
    const playing = state.pausedMedia.get(mes);
    if (!playing) return;
    state.pausedMedia.delete(mes);
    for (const el of playing) {
        if (el.isConnected && el.paused) {
            try { el.play().catch(() => { /* autoplay policy */ }); } catch { /* ignore */ }
        }
    }
}

// ---------------------------------------------------------------------------
// Пауза WAAPI-анимаций и transitions (getAnimations)
// ---------------------------------------------------------------------------

function collectMessageAnimations(mes) {
    const list = [];
    try {
        // subtree:true — анимации на потомках и их псевдоэлементах;
        // сам .mes тоже входит в выборку.
        if (typeof mes.getAnimations === 'function') {
            for (const anim of mes.getAnimations({ subtree: true })) list.push(anim);
        }
    } catch { /* getAnimations недоступен — работаем только с CSS-паузой */ }
    return list;
}

function pauseMessageAnimations(mes) {
    if (prefersReducedMotion()) return;
    const owned = state.trackedAnimations.get(mes);
    const animations = collectMessageAnimations(mes);
    if (owned) for (const anim of owned) animations.push(anim);
    const paused = state.pausedAnimations.get(mes) || new Set();
    for (const anim of animations) {
        if (!anim || paused.has(anim)) continue;
        try {
            if (anim.playState === 'running') {
                anim.pause();
                paused.add(anim);
            }
        } catch { /* ignore */ }
    }
    if (paused.size) state.pausedAnimations.set(mes, paused);
}

function resumeMessageAnimations(mes) {
    const paused = state.pausedAnimations.get(mes);
    if (!paused) return;
    state.pausedAnimations.delete(mes);
    for (const anim of paused) {
        try {
            if (anim.playState === 'paused') anim.play().catch(() => { /* ignore */ });
        } catch { /* ignore */ }
    }
}

function trackAnimation(el, animation) {
    const mes = getMesFor(el);
    if (!mes || !animation) return animation;
    let set = state.trackedAnimations.get(mes);
    if (!set) {
        set = new Set();
        state.trackedAnimations.set(mes, set);
    }
    set.add(animation);
    if (state.observer && state.observed.has(mes) && mes.classList.contains(OFFSCREEN_CLASS)) {
        try {
            if (animation.playState === 'running') {
                animation.pause();
                const paused = state.pausedAnimations.get(mes) || new Set();
                paused.add(animation);
                state.pausedAnimations.set(mes, paused);
            }
        } catch { /* ignore */ }
    }
    return animation;
}

function isOffscreen(el) {
    const mes = getMesFor(el);
    return !!mes && mes.classList.contains(OFFSCREEN_CLASS);
}

function onVisibility(cb) {
    if (typeof cb === 'function') state.visibilitySubs.add(cb);
    return () => state.visibilitySubs.delete(cb);
}

function offVisibility(cb) {
    state.visibilitySubs.delete(cb);
}

function clearOffscreenState() {
    const hadSubs = state.visibilitySubs;
    for (const mes of getMessageEls()) {
        mes.classList.remove(OFFSCREEN_CLASS);
        resumeMessageMedia(mes);
        resumeMessageAnimations(mes);
    }
    state.pausedMedia = new WeakMap();
    state.pausedAnimations = new WeakMap();
    state.trackedAnimations = new WeakMap();
    state.visibilitySubs = hadSubs;
}

function stopObservers() {
    if (state.observer) {
        state.observer.disconnect();
        state.observer = null;
    }
    if (state.mutationObserver) {
        state.mutationObserver.disconnect();
        state.mutationObserver = null;
        state.mutationObserverObservedChat = null;
    }
    state.observed = new WeakSet();
    clearOffscreenState();
}

// ---------------------------------------------------------------------------
// Применение настроек
// ---------------------------------------------------------------------------

function applySettings() {
    const s = getSettings();
    const pauseActive = s.enabled && s.pauseOffscreen;

    document.body.classList.toggle(BODY_ON, s.enabled);
    document.body.classList.toggle(BODY_CV, s.enabled && s.contentVisibility);
    document.body.classList.toggle(BODY_PAUSE, pauseActive);

    if (pauseActive) {
        ensureObservers();
        scanMessages();
    } else {
        stopObservers();
    }

    updateStats();
    state.ready = true;
}

/**
 * Только подхватить новые сообщения (после смены чата / подгрузки истории).
 * Не читает DOM всего чата, чтобы не тормозить кадр в момент прихода сообщения.
 */
function scheduleRefresh() {
    if (state.rafId) return;
    state.rafId = requestAnimationFrame(() => {
        state.rafId = 0;
        if (!state.ready) return;
        const s = getSettings();
        if (s.enabled && s.pauseOffscreen) {
            ensureObservers();
            scanMessages();
        }
        scheduleStats();
    });
}

/**
 * Статистику в панели обновляем редко и только если панель реально открыта.
 * Иначе обход DOM (querySelectorAll('*')) на каждом событии ST давал бы
 * заметный лаг, особенно когда в этот же момент играют эффекты Magic Aura.
 */
function scheduleStats(delay = 250) {
    if (state.statsTimer) return;
    state.statsTimer = setTimeout(() => {
        state.statsTimer = 0;
        updateStats();
    }, delay);
}

function cancelPendingStats() {
    if (state.statsTimer) {
        clearTimeout(state.statsTimer);
        state.statsTimer = 0;
    }
}

// ---------------------------------------------------------------------------
// Диагностика
// ---------------------------------------------------------------------------

function collectStats({ light = false } = {}) {
    const chat = getChatEl();
    const messages = getMessageEls();
    const offscreen = messages.filter(m => m.classList.contains(OFFSCREEN_CLASS)).length;
    const domNodes = light ? null : (chat ? chat.querySelectorAll('*').length : 0);
    const memory = performance.memory;
    return {
        enabled: !!getSettings().enabled,
        contentVisibility: !!getSettings().contentVisibility,
        pauseOffscreen: !!getSettings().pauseOffscreen,
        cvSupported: typeof CSS !== 'undefined' && CSS.supports('content-visibility', 'auto'),
        messages: messages.length,
        offscreen,
        domNodes,
        heapMB: memory ? +(memory.usedJSHeapSize / 1048576).toFixed(1) : null,
        scrollTop: chat ? Math.round(chat.scrollTop) : 0,
        scrollHeight: chat ? Math.round(chat.scrollHeight) : 0,
        clientHeight: chat ? Math.round(chat.clientHeight) : 0,
    };
}

function renderStats() {
    const el = document.getElementById('tp_stats');
    if (!el) return;
    // Панель закрыта (inline-drawer) или настройки не открыты — не тратим кадр на обход DOM.
    if (el.offsetParent === null) return;
    const s = collectStats();
    const heap = s.heapMB == null ? 'n/a' : `${s.heapMB} MB`;
    el.textContent =
        `сообщений: ${s.messages} · вне экрана: ${s.offscreen}\n` +
        `узлов DOM в чате: ${s.domNodes} · JS heap: ${heap}\n` +
        `content-visibility: ${s.cvSupported ? 'да' : 'нет'} · пауза вне экрана: ${s.pauseOffscreen ? 'да' : 'нет'}`;
}

function updateStats() {
    renderStats();
}

function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

function summarize(values) {
    if (!values.length) return { avgMs: 0, p95Ms: 0, maxMs: 0 };
    const sorted = [...values].sort((a, b) => a - b);
    const sum = values.reduce((a, b) => a + b, 0);
    return {
        avgMs: +(sum / values.length).toFixed(2),
        p95Ms: +percentile(sorted, 95).toFixed(2),
        maxMs: +sorted[sorted.length - 1].toFixed(2),
    };
}

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

/**
 * Замер производительности текущего чата.
 *  - scroll: проход по всей высоте чата через requestAnimationFrame;
 *    считает интервалы кадров и «проваленные» кадры (> 25 мс).
 *  - layout: серия принудительных пересчётов layout всего чата
 *    (микросекунды на один пересчёт) — показывает, сколько стоит
 *    обновление DOM в длинном чате.
 */
async function benchmark(options = {}) {
    const opts = {
        steps: 60,
        layoutIterations: 20,
        ...options,
    };
    const chat = getChatEl();
    if (!chat) return null;

    const originalTop = chat.scrollTop;

    // --- Прокрутка ---
    chat.scrollTop = 0;
    await nextFrame();
    await nextFrame();
    const maxScroll = Math.max(0, chat.scrollHeight - chat.clientHeight);
    const frameTimes = [];
    let last = performance.now();
    for (let i = 1; i <= opts.steps; i++) {
        chat.scrollTop = (maxScroll * i) / opts.steps;
        await nextFrame();
        const now = performance.now();
        frameTimes.push(now - last);
        last = now;
    }
    const scrollSummary = summarize(frameTimes);
    const dropped = frameTimes.filter(ms => ms > 25).length;

    // --- Пересчёт layout ---
    chat.scrollTop = originalTop;
    await nextFrame();
    const layoutTimes = [];
    const prevPaddingBottom = chat.style.paddingBottom;
    for (let i = 0; i < opts.layoutIterations; i++) {
        const t0 = performance.now();
        // Меняем безобидное свойство, чтобы инвалидировать layout,
        // и тут же заставляем браузер его пересчитать.
        chat.style.paddingBottom = i % 2 === 0 ? '1px' : '0px';
        void chat.offsetHeight;
        layoutTimes.push(performance.now() - t0);
    }
    chat.style.paddingBottom = prevPaddingBottom;
    void chat.offsetHeight;
    const layoutSummary = summarize(layoutTimes);

    chat.scrollTop = originalTop;
    const stats = collectStats();

    const result = {
        timestamp: new Date().toISOString(),
        settings: {
            enabled: stats.enabled,
            contentVisibility: stats.contentVisibility,
            pauseOffscreen: stats.pauseOffscreen,
        },
        messages: stats.messages,
        domNodes: stats.domNodes,
        heapMB: stats.heapMB,
        scroll: {
            steps: opts.steps,
            ...scrollSummary,
            dropped,
        },
        layout: {
            iterations: opts.layoutIterations,
            ...layoutSummary,
        },
    };
    window.__tavernFlowLastBenchmark = result;
    return result;
}

function renderBenchmark(result) {
    const el = document.getElementById('tp_bench_result');
    if (!el) return;
    if (!result) {
        el.textContent = '';
        return;
    }
    el.textContent =
        `Замер (${result.messages} сообщений, ${result.domNodes} узлов):\n` +
        `прокрутка: avg ${result.scroll.avgMs} мс · p95 ${result.scroll.p95Ms} мс · max ${result.scroll.maxMs} мс · провалов ${result.scroll.dropped}/${result.scroll.steps}\n` +
        `пересчёт layout: avg ${result.layout.avgMs} мс · p95 ${result.layout.p95Ms} мс · max ${result.layout.maxMs} мс`;
}

const BENCH_BTN_HTML = `
<span class="tp-btn-ico" aria-hidden="true">
    <svg viewBox="0 0 24 24" focusable="false">
        <circle class="tp-ring" cx="12" cy="12" r="8.5" />
        <path class="tp-check" d="M7.5 12.5l3 3 6-6.5" />
        <path class="tp-x" d="M8.5 8.5l7 7M15.5 8.5l-7 7" />
    </svg>
</span>
<span class="tp-btn-label">Замерить</span>`;

let benchResetTimer = 0;

function setBenchState(stateName, result = null) {
    const btn = document.getElementById('tp_bench');
    if (!btn) return;
    if (!btn.querySelector('.tp-btn-ico')) btn.innerHTML = BENCH_BTN_HTML;
    const label = btn.querySelector('.tp-btn-label');
    if (benchResetTimer) {
        clearTimeout(benchResetTimer);
        benchResetTimer = 0;
    }
    btn.dataset.state = stateName;
    btn.disabled = stateName === 'busy';
    btn.setAttribute('aria-busy', stateName === 'busy' ? 'true' : 'false');
    if (label) {
        label.textContent = stateName === 'busy' ? 'Считаю…' : 'Замерить';
    }
    const resultEl = document.getElementById('tp_bench_result');
    if (resultEl) {
        resultEl.classList.toggle('tp-fresh', stateName === 'done' || stateName === 'error');
    }
    if (stateName === 'done' || stateName === 'error') {
        benchResetTimer = setTimeout(() => {
            benchResetTimer = 0;
            btn.dataset.state = 'idle';
            resultEl?.classList.remove('tp-fresh');
        }, 1100);
    }
}

async function runBenchmarkFromUi() {
    const btn = document.getElementById('tp_bench');
    setBenchState('busy');
    let ok = false;
    try {
        const result = await benchmark();
        ok = true;
        renderBenchmark(result);
        renderStats();
        return result;
    } finally {
        setBenchState(ok ? 'done' : 'error');
    }
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

const SETTINGS_HTML = `
<div class="tp-teaser" id="tp_teaser" data-selena-ext="tavern-flow">
    <div class="tp-teaser-head shub-ext-head">
        <b>✦ TAVERN FLOW ✦</b>
        <span class="tp-version shub-ext-ver">v${EXT_VERSION} · build ${EXT_BUILD}</span>
    </div>
    <button type="button" id="tp_open_settings" class="menu_button shub-ext-btn">⚙ Настройки</button>
    <div id="tp_teaser_state" class="tp-teaser-state shub-ext-state"></div>
</div>
<dialog class="tavern-flow-settings tp-settings-dialog" id="tp_settings_dialog" aria-label="TAVERN FLOW — настройки">
    <div class="tp-dialog-head">
        <b>✦ TAVERN FLOW ✦</b>
        <span class="opacity50p tp-version">v${EXT_VERSION} · build ${EXT_BUILD}</span>
        <button type="button" id="tp_close_settings" class="tp-dialog-close" aria-label="Закрыть" title="Закрыть (Esc)">✕</button>
    </div>
    <div class="tp-dialog-body">
        <div class="tp-row">
            <input type="checkbox" id="tp_enabled" />
            <label for="tp_enabled">Включить оптимизацию</label>
        </div>
        <div class="tp-row">
            <input type="checkbox" id="tp_cv" />
            <label for="tp_cv">Не рендерить сообщения вне экрана</label>
        </div>
        <div class="tp-hint">content-visibility: auto — вид не меняется, старые сообщения просто не пересчитываются, пока не видны.</div>
        <div class="tp-row">
            <input type="checkbox" id="tp_pause" />
            <label for="tp_pause">Пауза анимаций и медиа вне экрана</label>
        </div>
        <div class="tp-row">
            <button type="button" id="tp_bench" class="menu_button" data-state="idle">${BENCH_BTN_HTML}</button>
        </div>
        <div id="tp_stats"></div>
        <div id="tp_bench_result"></div>
        <div class="tp-sign">✦ сделано с любовью Selena ✦</div>
    </div>
</dialog>
`;

function syncUiFromSettings() {
    const s = getSettings();
    const enabled = document.getElementById('tp_enabled');
    const cv = document.getElementById('tp_cv');
    const pause = document.getElementById('tp_pause');
    if (enabled) enabled.checked = s.enabled;
    if (cv) cv.checked = s.contentVisibility;
    if (pause) pause.checked = s.pauseOffscreen;
    if (cv) cv.disabled = !s.enabled;
    if (pause) pause.disabled = !s.enabled;
    const teaser = document.getElementById('tp_teaser_state');
    if (teaser) {
        teaser.textContent = !s.enabled
            ? 'выключено'
            : ['включено', s.contentVisibility ? 'content-visibility' : null, s.pauseOffscreen ? 'пауза вне экрана' : null].filter(Boolean).join(' · ');
    }
}

function bindUi() {
    const save = () => {
        saveSettingsDebounced();
        syncUiFromSettings();
        applySettings();
    };

    const enabled = document.getElementById('tp_enabled');
    const cv = document.getElementById('tp_cv');
    const pause = document.getElementById('tp_pause');
    const bench = document.getElementById('tp_bench');

    enabled?.addEventListener('input', () => {
        getSettings().enabled = !!enabled.checked;
        save();
    });
    cv?.addEventListener('input', () => {
        getSettings().contentVisibility = !!cv.checked;
        save();
    });
    pause?.addEventListener('input', () => {
        getSettings().pauseOffscreen = !!pause.checked;
        save();
    });
    bench?.addEventListener('click', () => {
        runBenchmarkFromUi().catch(err => console.error('Tavern Flow: benchmark failed', err));
    });

    // Окно настроек: <dialog> с кнопкой открытия из компактной карточки.
    const dialog = document.getElementById('tp_settings_dialog');
    const openSettings = () => {
        if (!dialog) return;
        if (!dialog.open) {
            if (typeof dialog.showModal === 'function') dialog.showModal();
            else dialog.setAttribute('open', '');
        }
        cancelPendingStats();
        setTimeout(updateStats, 80);
    };
    document.getElementById('tp_open_settings')?.addEventListener('click', openSettings);
    document.getElementById('tp_close_settings')?.addEventListener('click', () => {
        if (!dialog) return;
        if (typeof dialog.close === 'function' && dialog.open) dialog.close();
        else dialog.removeAttribute('open');
    });
    dialog?.addEventListener('click', (e) => {
        if (e.target === dialog && typeof dialog.close === 'function') dialog.close();
    });
}

function mountSettings() {
    const holder = Array.from(document.querySelectorAll('#top-settings-holder'))
        .find((h) => h.parentElement === document.body);
    const extBtn = holder && Array.from(holder.children).find((c) => c.id === 'extensions-settings-button');
    const container = (extBtn && extBtn.querySelector('#extensions_settings2'))
        || document.getElementById('extensions_settings2')
        || document.getElementById('extensions_settings');
    if (!container) {
        console.warn('Tavern Flow: контейнер настроек расширений не найден');
        return false;
    }
    if (document.getElementById('tp_enabled')) return true;
    const wrap = document.createElement('div');
    wrap.innerHTML = SETTINGS_HTML;
    const teaser = wrap.querySelector('#tp_teaser');
    const dialog = wrap.querySelector('#tp_settings_dialog');
    if (teaser) container.append(teaser);
    if (dialog) document.body.append(dialog);
    return true;
}

// ---------------------------------------------------------------------------
// События SillyTavern
// ---------------------------------------------------------------------------

function wireEvents() {
    try {
        const ctx = getContext();
        const { eventSource, eventTypes } = ctx || {};
        if (!eventSource || !eventTypes) return;
        // Полный перескан нужен только при смене чата/подгрузке истории.
        // Новые/удалённые .mes в текущем чате и так ловит MutationObserver.
        const rescanEvents = ['CHAT_CHANGED', 'MORE_MESSAGES_LOADED'];
        // Остальные события лишь обновляют счётчики (и то только при открытой панели).
        const statsEvents = [
            'MESSAGE_RECEIVED',
            'MESSAGE_SENT',
            'MESSAGE_EDITED',
            'MESSAGE_SWIPED',
            'MESSAGE_DELETED',
            'MESSAGE_UPDATED',
            'CHARACTER_MESSAGE_RENDERED',
            'USER_MESSAGE_RENDERED',
            'MESSAGE_FILE_EMBEDDED',
        ];
        const seen = new Set();
        const on = (name, handler) => {
            const evt = eventTypes[name];
            if (!evt || seen.has(evt)) return;
            seen.add(evt);
            eventSource.on(evt, handler);
        };
        for (const name of rescanEvents) on(name, scheduleRefresh);
        for (const name of statsEvents) on(name, () => scheduleStats());
    } catch (err) {
        console.warn('Tavern Flow: не удалось подписаться на события', err);
    }
}

// ---------------------------------------------------------------------------
// Публичное API и запуск
// ---------------------------------------------------------------------------

window.TavernFlow = {
    version: EXT_VERSION,
    build: EXT_BUILD,
    getSettings: () => ({ ...getSettings() }),
    stats: collectStats,
    benchmark,
    /** Видимо ли сообщение (или элемент внутри сообщения) сейчас. */
    isOffscreen,
    /** Подписка на видимость сообщений: cb({ mes, visible }). Возвращает функцию отписки. */
    onVisibility,
    offVisibility,
    /** Зарегистрировать WAAPI-анимацию внутри .mes, чтобы она паузилась вне экрана. */
    track: trackAnimation,
    refresh: () => {
        applySettings();
        return collectStats();
    },
    setEnabled: (value) => {
        getSettings().enabled = !!value;
        saveSettingsDebounced();
        syncUiFromSettings();
        applySettings();
        return collectStats();
    },
    setFeature: (key, value) => {
        if (!(key in defaultSettings) || key === 'enabled') return collectStats();
        getSettings()[key] = !!value;
        saveSettingsDebounced();
        syncUiFromSettings();
        applySettings();
        return collectStats();
    },
};

jQuery(async () => {
    getSettings();
    try {
        if (!mountSettings()) return;
        bindUi();
        syncUiFromSettings();
        wireEvents();
        applySettings();
        window.dispatchEvent(new CustomEvent('tavern-flow:ready', { detail: { version: EXT_VERSION, build: EXT_BUILD } }));
        console.info(`Tavern Flow v${EXT_VERSION} build ${EXT_BUILD} loaded`);
    } catch (err) {
        console.error('Tavern Flow: ошибка запуска', err);
    }
});
