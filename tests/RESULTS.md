# ✦ TAVERN FLOW ✦ — результаты тестирования

Дата: 2026-12-28
Окружение: локальная SillyTavern 1.12.14 (`E:\SillyTavern`), Chromium через Playwright MCP (headless), расширение `tavern-flow` 0.1.0.
Синтетический чат: `PerfBench 800` — 800 сообщений (чередуются user/character, markdown-заголовки, списки, цитаты, таблицы, блоки кода, 80 CSS-анимаций `@keyframes tp-pulse`).
После загрузки всех сообщений: 800 `.mes`, 61 041 узел DOM внутри `#chat`.

## Замер (enabled = contentVisibility + pauseOffscreen)

Порядок: прогрев, затем чередование A (вкл) / B (выкл) по 3 раза.
`steps: 50` — прокрутка от верха до низа чата через `requestAnimationFrame`.
`layoutIterations: 15` — принудительный пересчёт layout чата (смена `padding-bottom` 0↔1px + `offsetHeight`).

| Прогон | Прокрутка avg, мс | p95, мс | max, мс | Провалы >25мс | Layout avg, мс | Layout p95, мс |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A1 (вкл) | 37.27 | 62.0 | 65.2 | 43/50 | 4.26 | 4.7 |
| A2 (вкл) | 31.02 | 50.5 | 57.7 | 36/50 | 3.48 | 4.8 |
| A3 (вкл) | 30.04 | 47.0 | 55.3 | 33/50 | 4.64 | 6.7 |
| B1 (выкл) | 58.19 | 69.1 | 71.7 | 50/50 | 17.17 | 20.3 |
| B2 (выкл) | 44.72 | 49.9 | 53.4 | 50/50 | 17.09 | 20.8 |
| B3 (выкл) | 51.47 | 60.3 | 61.6 | 50/50 | 11.21 | 14.0 |

Медианы (без прогрева):

| Метрика | Вкл | Выкл | Эффект |
| --- | ---: | ---: | --- |
| Прокрутка, avg | 31.02 мс | 51.47 мс | ~1.66× быстрее |
| Прокрутка, p95 | 50.5 мс | 60.3 мс | −16% |
| Провалы кадров | 36/50 | 50/50 | −28% провалов |
| Пересчёт layout, avg | 4.26 мс | 17.09 мс | ~4× быстрее |
| Пересчёт layout, p95 | 4.8 мс | 20.8 мс | ~4.3× быстрее |

Примечание: headless Chromium в этом окружении медленный, важны относительные значения в одинаковых условиях.

## Проверенные сценарии

- Загрузка чата: 100 сообщений → 7 кликов «Show more messages» → 800 сообщений; `MutationObserver` подхватывает новые `.mes`, счётчик «вне экрана» 795–796.
- Переключение чатов (`openCharacterChat`): старые классы/наблюдатели чистятся; на чате из 1 сообщения `staleClasses = 0`; при возврате к `PerfBench 800` снова 100 сообщений и 96 вне экрана.
- Анимации: в видимом сообщении (mesid 791) `animation-play-state: running`; после ухода за экран — `paused`; после возврата — снова `running`. Всего 80 анимаций, у всех внеэкранных `paused`.
- Настройки UI: чекбоксы `#tp_enabled` / `#tp_pause` / `#tp_cv` работают; выключение снимает классы `tavern-flow-*` и `tavern-flow-offscreen`, `content-visibility` на `.mes` становится `visible`; включение возвращает.
- Сохранение настроек: `extensionSettings['tavern-flow'] = { enabled: true, contentVisibility: true, pauseOffscreen: true }`.
- Геометрия видимых сообщений при вкл/выкл: высоты и позиции совпадают до пикселя (mesid 796–799: heights 250/255/250/291, deltas 0).
- Консоль: ошибок от `tavern-flow` нет (единственная ошибка в консоли — сторонний отсутствующий `Memoir/manifest.json`, к расширению не относится).

## Найденный и исправленный баг

Первая версия CSS без `flex-shrink: 0` на `.mes` давала просадку: `#chat` — flex-колонка, `.mes` по умолчанию `flex-shrink: 1`, и сообщения, выпавшие из рендера через `content-visibility: auto`, сжимались до ~22px (вместо ~342px слота). Итог: `scrollHeight` 52k вместо ~205k, прокрутка рывками, плюс 58 мс/шаг вместо ~47 мс.
После добавления `flex-shrink: 0` слот сохраняет intrinsic/запомненный размер (~342px до первого показа, 255–291px после), прокрутка стала быстрее и layout в ~4 раза дешевле.

## Как воспроизвести

1. Сгенерировать чат: `node tests/make-test-chat.mjs "<ST>/data/default-user/chats/<Персонаж>/PerfBench 800.jsonl" 800`.
2. Открыть чат в ST, при необходимости нажать «Show more messages» до 800 сообщений.
3. В консоли браузера:

```js
const run = async (enabled) => {
  TavernFlow.setEnabled(enabled);
  await new Promise(r => setTimeout(r, 400));
  const b = await TavernFlow.benchmark({ steps: 50, layoutIterations: 15 });
  return { enabled, scroll: b.scroll, layout: b.layout };
};
console.table([await run(true), await run(false)]);
```
