# ✦ TAVERN FLOW ✦

Расширение для SillyTavern, которое ускоряет работу с длинными чатами, **не меняя внешний вид** интерфейса.

Репозиторий: https://github.com/satsvi97/tavern-flow

## Что делает

1. **`content-visibility: auto` на сообщениях (`.mes`)**
   Браузер не раскладывает и не рисует сообщения, которые находятся далеко за пределами экрана (запас 600px над/под вьюпортом).
   DOM и данные чата не трогаются — видны те же сообщения с тем же оформлением.
   `flex-shrink: 0` обязателен: `#chat` — flex-колонка, и без него пропущенные сообщения сжимаются по высоте (см. `style.css`).

2. **Пауза анимаций и медиа вне экрана**
   `IntersectionObserver` ставит на паузу CSS-анимации (`animation-play-state: paused`) и видео/аудио внутри сообщений, которые не видны.
   При прокрутке обратно — всё возвращается (анимации идут, воспроизведение возобновляется).

3. **Диагностика**
   В настройках расширения — статистика (число сообщений, узлов DOM, JS-heap, сколько сообщений вне экрана) и кнопка «Замерить»:
   прокрутка по всей высоте чата через `requestAnimationFrame` + серия принудительных пересчётов layout.

## Установка

Установить как обычное third-party расширение: скопировать папку `tavern-flow` в `public/scripts/extensions/third-party/tavern-flow` (или сделать junction/symlink / поставить через git URL `https://github.com/satsvi97/tavern-flow`), перезагрузить страницу SillyTavern.
Настройки — в панели Extensions → ✦ TAVERN FLOW ✦.

Локально на этом ПК уже подключено junction'ом:
`E:\SillyTavern\public\scripts\extensions\third-party\tavern-flow` → `H:\AI\Taverna\EXT\tavern-flow`.

## Настройки

- **Включить оптимизацию** — общий переключатель. При выключении все классы снимаются, исходное поведение ST возвращается полностью.
- **Не рендерить сообщения вне экрана** — правило `content-visibility` + `contain-intrinsic-size: auto 320px`.
- **Пауза анимаций и медиа вне экрана** — `IntersectionObserver` + `animation-play-state: paused`.

Настройки хранятся в `extension_settings['tavern-flow']` (сохраняются штатным `saveSettingsDebounced`).

## Версия и номер билда

В `index.js` — две константы: `EXT_VERSION` (семантическая версия, дублируется в `manifest.json`) и `EXT_BUILD` (номер билда).
В заголовке панели настроек показывается `v0.2.0 · build 3`, в консоли — `Tavern Flow v0.2.0 build 3 loaded`, в API — `TavernFlow.version` и `TavernFlow.build`.
При каждом релизе/изменении увеличивать `EXT_BUILD` (и `EXT_VERSION` по необходимости).

## Публичное API (консоль / тесты)

```js
TavernFlow.version                       // '0.2.0'
TavernFlow.build                         // 3
TavernFlow.stats()                       // статистика текущего чата
await TavernFlow.benchmark()             // замер: { scroll: {...}, layout: {...}, messages, domNodes, heapMB }
TavernFlow.setEnabled(false/true)        // вкл/выкл всё
TavernFlow.setFeature('contentVisibility', false)
TavernFlow.setFeature('pauseOffscreen', false)
TavernFlow.refresh()
TavernFlow.isOffscreen(el)                // true, если .mes (или элемент внутри) вне зоны видимости
TavernFlow.onVisibility(({ mes, visible }) => {})  // подписка; возвращает функцию отписки
TavernFlow.offVisibility(cb)
TavernFlow.track(el, animation)           // пауза/возобновление WAAPI-анимации вместе с сообщением
```

## Контракт видимости для расширений и тем (v0.2.0)

Tavern Flow паузит всё, что находится внутри offscreen-сообщения (`.mes.tavern-flow-offscreen`,
зона паузы — 180px за пределами вьюпорта):

- CSS-анимации — `animation-play-state: paused` (включая псевдоэлементы);
- WAAPI-анимации и transitions — через `mes.getAnimations({ subtree: true })`;
- `<video>/<audio>` внутри сообщения;
- анимации, зарегистрированные через `TavernFlow.track(el, animation)`.

Правила для новых анимаций в сообщениях:

- бесконечные анимации в `.mes` — только CSS `animation` или WAAPI, зарегистрированный через
  `TavernFlow.track()`; никаких вечных `setInterval` без подписки на видимость;
- анимации не должны менять геометрию `.mes` (иначе `content-visibility` и `contain-intrinsic-size`
  дают скачки скроллбара); темы могут переопределить `contain-intrinsic-size` под свои карточки;
- при `prefers-reduced-motion: reduce` анимации должны отключаться на стороне расширения/темы,
  Tavern Flow не сканирует WAAPI в этом режиме.

События для внешних подписчиков:

```js
document.addEventListener('tavern-flow:visibility', e => { e.detail.mes; e.detail.visible; });
window.addEventListener('tavern-flow:ready', () => {});
```

События SillyTavern, на которые подписывается расширение: `CHAT_CHANGED`, `MORE_MESSAGES_LOADED`, `MESSAGE_RECEIVED`, `MESSAGE_SENT`, `MESSAGE_EDITED`, `MESSAGE_SWIPED`, `MESSAGE_DELETED`, `MESSAGE_UPDATED`, `CHARACTER_MESSAGE_RENDERED`, `USER_MESSAGE_RENDERED`, `MESSAGE_FILE_EMBEDDED`.
Новые/удалённые `.mes` дополнительно отслеживаются `MutationObserver` на `#chat` (только `childList`).

## Тесты

Генератор тяжёлого чата (800 сообщений с markdown, таблицами, блоками кода и CSS-анимацией):

```bash
node tests/make-test-chat.mjs "E:/SillyTavern/data/default-user/chats/<Персонаж>/PerfBench 800.jsonl" 800
```

Методика и результаты — в [tests/RESULTS.md](tests/RESULTS.md).

## Ограничения

- `content-visibility` поддерживается не всеми браузерами (в Chromium — да; при отсутствии поддержки правило просто игнорируется, статистика показывает `content-visibility: нет`).
- Пока сообщение ни разу не было отрисовано, его высота оценивается как `320px` (`contain-intrinsic-size: auto 320px`); после первого показа запоминается реальная. Из-за этого при первом пролистывании вверх возможны небольшие сдвиги полосы прокрутки (scroll anchoring обычно это сглаживает).
- Пауза касается CSS-анимаций и `<video>/<audio>`; JS-анимации (canvas, таймеры) внутри сообщений не перехватываются.
- Расширение не лечит утечки памяти в ядре ST или других расширениях, только снижает стоимость layout/paint длинного чата.
