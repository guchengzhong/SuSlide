import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatImageDrafts, checkChatImage, imageBytes, maxChatImageBytes, pastedImages, type ChatImage } from './chatImages.ts';

const file = (name = '截图.png', bytes = 1, type = 'image/png') => new File([new Uint8Array(bytes)], name, { type });
const read = async (file: File): Promise<ChatImage> => ({
  name: file.name,
  mime: 'image/png',
  data: Buffer.from(await file.arrayBuffer()).toString('base64'),
});

test('同时提供 files 和 items 时只接收一次图片，空 files 仍可用 items，普通文本不生成附件', () => {
  const image = file();
  const source = {
    files: [image],
    items: [{ kind: 'string', type: 'text/plain' }, { kind: 'file', type: 'image/png', getAsFile: () => image }],
  } as unknown as DataTransfer;
  assert.deepEqual(pastedImages(source), [image]);
  assert.deepEqual(pastedImages({ ...source, files: [] as unknown as FileList }), [image]);
  assert.deepEqual(pastedImages({ files: [], items: [{ kind: 'string', type: 'text/plain' }] } as unknown as DataTransfer), []);
});

test('A 读取期间切换到 B，B 独立添加并发送，A 的迟到结果仍留在 A', async () => {
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const store = new ChatImageDrafts(async f => {
    if (f.name === 'A') await gate;
    return read(f);
  }, () => {});
  const pending = store.add('doc/A', [file('A')]);
  assert.equal(store.get('doc/A').busy, true);
  await store.add('doc/B', [file('B')]);
  assert.deepEqual(store.get('doc/B').images.map(i => i.name), ['B']);
  store.clear('doc/B', store.get('doc/B').images);
  resume();
  await pending;
  assert.deepEqual(store.get('doc/A').images.map(i => i.name), ['A']);
  assert.deepEqual(store.get('doc/B').images, []);
  assert.equal(store.get('doc/A').busy, false);
});

test('旧发送回执只清除原附件，保留后来重贴的同名同内容图片', async () => {
  const store = new ChatImageDrafts(read, () => {});
  await store.add('a', [file()]);
  const sent = store.get('a').images;
  await store.add('a', [file()]);
  const later = store.get('a').images[1];
  store.clear('a', sent);
  store.clear('a', sent);
  assert.equal(store.get('a').images.length, 1);
  assert.equal(store.get('a').images[0], later);
});

test('并发粘贴按顺序保留前四张，第五张在读取前被拒绝，移除后可重新添加', async () => {
  const store = new ChatImageDrafts(read, () => {});
  await Promise.all([1, 2, 3, 4, 5].map(i => store.add('a', [file(String(i))])));
  assert.deepEqual(store.get('a').images.map(i => i.name), ['1', '2', '3', '4']);
  assert.match(store.get('a').error, /4 张/);
  store.clear('a', [store.get('a').images[1]]);
  await store.add('a', [file('6')]);
  assert.deepEqual(store.get('a').images.map(i => i.name), ['1', '3', '4', '6']);
  assert.equal(store.get('a').error, '');
});

test('按原始大小计算容量，含待处理文件，5 MiB 可用，多一个字节也拒绝', async () => {
  const store = new ChatImageDrafts(read, () => {});
  const large = store.add('a', [file('large', maxChatImageBytes - 1)]);
  await store.add('a', [file('too much', 2)]);
  await large;
  assert.match(store.get('a').error, /5 MiB/);
  await store.add('a', [file()]);
  const images = store.get('a').images;
  assert.equal(images.reduce((n, i) => n + imageBytes(i), 0), maxChatImageBytes);
  assert.ok(JSON.stringify({ images }).length < 8 * 1024 * 1024);
  await store.add('a', [file()]);
  assert.match(store.get('a').error, /5 MiB/);
  assert.equal(store.get('a').images.length, 2);
});

test('拒绝空文件、其他格式和伪装 PNG，批次读取失败不提交半份附件', async () => {
  const store = new ChatImageDrafts(async f => {
    if (f.name === 'broken') throw new Error('图片损坏');
    return read(f);
  }, () => {});
  await store.add('a', [file('empty', 0)]);
  assert.ok(store.get('a').error);
  await store.add('a', [file('animated.gif', 10, 'image/gif')]);
  assert.match(store.get('a').error, /PNG/);
  await assert.rejects(checkChatImage(file('fake.png', 8)), /格式/);
  await store.add('a', [file('ok'), file('broken')]);
  assert.equal(store.get('a').error, '图片损坏');
  assert.equal(store.get('a').images.length, 0);
  assert.equal(store.get('a').busy, false);
  await store.add('a', [file('retry')]);
  assert.equal(store.get('a').images.length, 1);
  assert.equal(store.get('a').error, '');
});
