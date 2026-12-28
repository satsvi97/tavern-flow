/**
 * Генератор тяжёлого тестового чата для SillyTavern.
 *
 * Использование:
 *   node tests/make-test-chat.mjs "E:/SillyTavern/data/default-user/chats/Ризанд/PerfBench 800.jsonl" 800
 */
import fs from 'node:fs';
import path from 'node:path';

const outPath = process.argv[2];
const count = Number(process.argv[3] || 800);
if (!outPath) {
    console.error('Usage: node make-test-chat.mjs <out.jsonl> [count]');
    process.exit(1);
}

let seed = 42;
function rand() {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
}
function pick(arr) {
    return arr[Math.floor(rand() * arr.length)];
}

const subjects = ['луна', 'фонарь', 'таверна', 'песок', 'ветер', 'дверь', 'кубок', 'карта', 'свеча', 'колокол', 'туман', 'берег'];
const verbs = ['дрогнул', 'скрипнул', 'качнулся', 'погас', 'блеснул', 'отозвался', 'замер', 'поплыл', 'раскрылся', 'упал'];
const adjectives = ['старый', 'тёмный', 'холодный', 'медный', 'забытый', 'далёкий', 'тихий', 'пыльный', 'резной', 'ночной'];

function sentence() {
    return `${pick(adjectives)} ${pick(subjects)} ${pick(verbs)}, и ${pick(subjects)} ${pick(verbs)} в ответ.`;
}

function richMessage(i, isUser) {
    const p1 = Array.from({ length: 3 }, sentence).join(' ');
    const p2 = Array.from({ length: 3 }, sentence).join(' ');
    if (isUser) {
        return [
            `**Сообщение #${i}.** ${p1}`,
            '',
            `> ${sentence()}`,
            '',
            `- пункт первый: ${sentence()}`,
            `- пункт второй: ${sentence()}`,
            '',
            `${p2}`,
        ].join('\n');
    }
    const variant = i % 5;
    if (variant === 0) {
        return [
            `### Сцена ${i}`,
            '',
            `${p1} *${sentence()}*`,
            '',
            '```js',
            `const scene = ${i};`,
            `console.log('${pick(subjects)}', scene);`,
            '```',
            '',
            `${p2}`,
        ].join('\n');
    }
    if (variant === 1) {
        return [
            `${p1}`,
            '',
            '| предмет | состояние |',
            '| --- | --- |',
            `| ${pick(subjects)} | ${pick(verbs)} |`,
            `| ${pick(subjects)} | ${pick(verbs)} |`,
            '',
            `${p2}`,
        ].join('\n');
    }
    if (variant === 2) {
        return [
            `${p1} <span class="tp-anim-dot">●</span>`,
            '',
            `1. ${sentence()}`,
            `2. ${sentence()}`,
            `3. ${sentence()}`,
            '',
            `${p2}`,
        ].join('\n');
    }
    if (variant === 3) {
        return [
            `#### ${pick(adjectives)} ${pick(subjects)}`,
            '',
            `${p1}`,
            '',
            `> ${sentence()}`,
            `> ${sentence()}`,
            '',
            `${p2}`,
        ].join('\n');
    }
    return `${p1}\n\n${p2}\n\n— *${sentence()}*`;
}

const lines = [];
lines.push(JSON.stringify({
    user_name: 'Тестер',
    character_name: 'Ризанд',
    create_date: 'December 28, 2026 9:00am',
    chat_metadata: {},
}));

const styleMessage = 1;
for (let i = 0; i < count; i++) {
    const isUser = i % 2 === 0;
    const mes = richMessage(i + 1, isUser);
    const text = i === styleMessage
        ? `<style>.tp-anim-dot{display:inline-block;animation:tp-pulse 2s infinite alternate}@keyframes tp-pulse{from{opacity:1}to{opacity:.4}}</style>\n\n${mes}`
        : mes;
    lines.push(JSON.stringify({
        name: isUser ? 'Тестер' : 'Ризанд',
        is_user: isUser,
        is_system: false,
        send_date: 'December 28, 2026 9:00am',
        mes: text,
        extra: {},
    }));
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
console.log(`Wrote ${count} messages (${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB) to ${outPath}`);
