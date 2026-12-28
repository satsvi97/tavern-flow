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
const EXT_VERSION = '0.1.0';
const EXT_BUILD = 2;

const defaultSettings = Object.freeze({
    enabled: true,
    contentVisibility: true,
    pauseOffscreen: true,
});

const BODY_ON = 'tavern-flow-on';
const BODY_CV = 'tavern-flow-cv';
const BODY_PAUSE = 'tavern-flow-pause';
const OFFSCREEN_CLASS = 'tavern-flow-offscreen';
// Запас за пределами вьюпорта: сообщение «оживает» до того, как попадёт в кадр,
// поэтому пользователь не видит задержки.
const ROOT_MARGIN = '600px 0px 600px 0px';

const state = {
    observer: null,
    mutationObserver: null,
    mutationObserverObservedChat: null,
    observed: new WeakSet(),
    pausedMedia: new WeakMap(),
    rafId: 0,
    statsTimer: 0,
    ready: false,
};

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
        } else {
            mes.classList.add(OFFSCREEN_CLASS);
            pauseMessageMedia(mes);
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
            rootMargin: ROOT_MARGIN,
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

function clearOffscreenState() {
    for (const mes of getMessageEls()) {
        mes.classList.remove(OFFSCREEN_CLASS);
        resumeMessageMedia(mes);
    }
    state.pausedMedia = new WeakMap();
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

async function runBenchmarkFromUi() {
    const btn = document.getElementById('tp_bench');
    if (btn) {
        btn.disabled = true;
        btn.dataset.originalText = btn.textContent;
        btn.textContent = 'Считаю…';
    }
    try {
        const result = await benchmark();
        renderBenchmark(result);
        renderStats();
        return result;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = btn.dataset.originalText || 'Замерить';
        }
    }
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

const SETTINGS_HTML = `
<div class="tavern-flow-settings">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>✦ TAVERN FLOW ✦</b>
            <span class="opacity50p" style="font-size:0.8em">v${EXT_VERSION} · build ${EXT_BUILD}</span>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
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
                <button type="button" id="tp_bench" class="menu_button">Замерить</button>
            </div>
            <div id="tp_stats"></div>
            <div id="tp_bench_result"></div>
        </div>
    </div>
</div>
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

    // При открытии панели — обновить статистику, которая не считалась, пока она была скрыта.
    document.querySelector('.tavern-flow-settings .inline-drawer-header')?.addEventListener('click', () => {
        cancelPendingStats();
        setTimeout(updateStats, 80);
    });
}

function mountSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container) {
        console.warn('Tavern Flow: контейнер настроек расширений не найден');
        return false;
    }
    if (document.getElementById('tp_enabled')) return true;
    const wrap = document.createElement('div');
    wrap.innerHTML = SETTINGS_HTML;
    container.append(wrap.firstElementChild);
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
        console.info(`Tavern Flow v${EXT_VERSION} build ${EXT_BUILD} loaded`);
    } catch (err) {
        console.error('Tavern Flow: ошибка запуска', err);
    }
});
