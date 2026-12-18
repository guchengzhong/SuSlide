export type ChatImage = { name: string; mime: 'image/png' | 'image/jpeg'; data: string; sourceNote?: string };
export const maxChatImages = 4;
export const maxChatImageBytes = 5 * 1024 * 1024;

type Draft = { images: ChatImage[]; busy: boolean; error: string };
const empty: Draft = { images: [], busy: false, error: '' };

export function pastedImages(data: Pick<DataTransfer, 'files' | 'items'>): File[] {
  const files = Array.from(data.files).filter(file => file.type.startsWith('image/'));
  if (files.length) return files;
  return Array.from(data.items)
    .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile())
    .filter((file): file is File => file !== null);
}

export function imageBytes(image: ChatImage) {
  return image.data.length / 4 * 3 - (image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0);
}

export async function checkChatImage(file: File): Promise<ChatImage['mime']> {
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const png = file.type === 'image/png' && [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n);
  const jpeg = file.type === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!png && !jpeg) throw new Error('图片格式不符，请选择 PNG 或 JPEG。');
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('无法读取图片，请确认文件完整。');
  const pixels = bitmap.width * bitmap.height;
  bitmap.close();
  if (!pixels || pixels > 40_000_000) throw new Error('图片尺寸过大，请缩小至 4000 万像素以内。');
  return png ? 'image/png' : 'image/jpeg';
}

// Owned by one mounted composer. Each pending read retains its original scope.
export class ChatImageDrafts {
  private drafts = new Map<string, Draft>();
  private pending = new Map<string, { count: number; bytes: number; tail: Promise<void> }>();

  constructor(
    private read: (file: File) => Promise<ChatImage>,
    private changed: () => void,
  ) {}

  get(key: string) {
    return this.drafts.get(key) ?? empty;
  }

  move(from: string, to: string) {
    if (from === to) return;
    const current = this.drafts.get(from);
    if (!current || current.busy || this.drafts.has(to)) return;
    this.drafts.set(to, current);
    this.drafts.delete(from);
    this.changed();
  }

  private update(key: string, patch: Partial<Draft>) {
    const next = { ...this.get(key), ...patch };
    if (!next.images.length && !next.busy && !next.error) this.drafts.delete(key);
    else this.drafts.set(key, next);
    this.changed();
  }

  // Compare object identities so an old send response cannot clear a later paste of the same file.
  clear(key: string, sent: readonly ChatImage[]) {
    const current = this.get(key);
    const images = current.images.filter(image => !sent.includes(image));
    if (images.length !== current.images.length) this.update(key, { images, error: '' });
  }

  async add(key: string, files: File[], sourceNote?: string) {
    if (!files.length) return;
    const current = this.get(key);
    const pending = this.pending.get(key) ?? { count: 0, bytes: 0, tail: Promise.resolve() };
    if (current.images.length + pending.count + files.length > maxChatImages) {
      return this.update(key, { error: '每条消息最多添加 4 张图片。' });
    }
    if (files.some(file => !file.size || !['image/png', 'image/jpeg'].includes(file.type))) {
      return this.update(key, { error: '请选择有效的 PNG 或 JPEG 图片。' });
    }
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const used = current.images.reduce((sum, image) => sum + imageBytes(image), 0);
    if (used + pending.bytes + bytes > maxChatImageBytes) {
      return this.update(key, { error: '图片合计不能超过 5 MiB，请缩小图片或移除部分图片。' });
    }

    // Reserve capacity synchronously. Read batches in paste order, committing each batch atomically.
    this.pending.set(key, pending);
    pending.count += files.length;
    pending.bytes += bytes;
    this.update(key, { busy: true, error: '' });
    pending.tail = pending.tail.then(async () => {
      const patch: Partial<Draft> = {};
      try {
        const added: ChatImage[] = [];
        for (const file of files) {
          const image = await this.read(file);
          added.push(sourceNote ? { ...image, sourceNote } : image);
        }
        patch.images = [...this.get(key).images, ...added];
      } catch (error) {
        patch.error = error instanceof Error ? error.message : '无法读取图片，请重新选择。';
      } finally {
        pending.count -= files.length;
        pending.bytes -= bytes;
        if (!pending.count) this.pending.delete(key);
        this.update(key, { ...patch, busy: pending.count > 0 });
      }
    });
    return pending.tail;
  }
}
