import { useReducer, useRef, useState, type ClipboardEvent } from 'react';
import { ImagePlus, LoaderCircle, Plus, X } from 'lucide-react';
import { imageUpload } from './clipboard.ts';
import { ChatImageDrafts, checkChatImage, maxChatImages, pastedImages, type ChatImage } from './chatImages.ts';
import './ChatImages.css';

async function readImage(file: File): Promise<ChatImage> {
  const mime = await checkChatImage(file);
  const { name, data } = await imageUpload(file);
  return { name, mime, data };
}

export function useChatImages(scopeKey: string) {
  const [, redraw] = useReducer(value => value + 1, 0);
  const [drafts] = useState(() => new ChatImageDrafts(readImage, redraw));
  const draft = drafts.get(scopeKey);
  const add = (files: File[], sourceNote?: string) => drafts.add(scopeKey, files, sourceNote);

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    event.stopPropagation();
    if (event.currentTarget.readOnly || event.currentTarget.disabled) return;
    const files = pastedImages(event.clipboardData);
    if (!files.length) return;
    // Let the browser insert plain text at the selection, including in mixed image/text pastes.
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    void add(files);
  }

  return {
    ...draft,
    add,
    onPaste,
    moveTo: (target: string) => drafts.move(scopeKey, target),
    clear: (sent: readonly ChatImage[] = draft.images) => drafts.clear(scopeKey, sent),
    remove: (image: ChatImage) => drafts.clear(scopeKey, [image]),
  };
}

export function ChatImageAddButton({
  state,
  disabled = false,
}: {
  state: ReturnType<typeof useChatImages>;
  disabled?: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const full = state.images.length >= maxChatImages;
  const buttonDisabled = disabled || full || state.busy;

  return (
    <>
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg"
        multiple
        hidden
        disabled={buttonDisabled}
        aria-label="选择本地图片"
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (!disabled) void state.add(files);
        }}
      />
      <button
        type="button"
        className="chat-image-plus-btn"
        data-testid="composer-add-image-btn"
        aria-label="添加图片"
        disabled={buttonDisabled}
        title={
          full
            ? '每轮最多添加 4 张图片'
            : '选择或 Ctrl+V 粘贴 PNG/JPEG 参考图（最多 4 张，合计 ≤ 5 MiB）'
        }
        onClick={() => picker.current?.click()}
      >
        {state.busy ? <LoaderCircle size={15} className="spin" /> : <Plus size={16} />}
      </button>
    </>
  );
}

export function ChatImages({
  state,
  disabled = false,
  hideTrigger = false,
}: {
  state: ReturnType<typeof useChatImages>;
  disabled?: boolean;
  hideTrigger?: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const full = state.images.length >= maxChatImages;

  if (hideTrigger && state.images.length === 0 && !state.error && !state.busy) {
    return null;
  }

  return (
    <div className={`chat-images ${hideTrigger ? 'compact' : ''}`} data-testid="chat-images">
      {state.images.length > 0 && (
        <ul className="chat-images-list" aria-label="待发送图片">
          {state.images.map((image, index) => (
            <li key={index} title={image.sourceNote || image.name}>
              <img alt={image.name} src={`data:${image.mime};base64,${image.data}`} />
              <button
                type="button"
                aria-label={`移除第 ${index + 1} 张图片`}
                disabled={disabled}
                onClick={() => state.remove(image)}
              >
                <X size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!hideTrigger && (
        <div className="chat-images-actions">
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg"
            multiple
            hidden
            disabled={disabled || full}
            aria-label="选择本地图片"
            onChange={event => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (!disabled) void state.add(files);
            }}
          />
          <button
            className="chat-images-choose"
            type="button"
            disabled={disabled || full}
            title="支持粘贴或选择 PNG、JPEG 图片，最多 4 张，合计 5 MiB"
            onClick={() => picker.current?.click()}
          >
            <ImagePlus size={14} /> 添加图片
          </button>
          <span role="status">
            {state.busy
              ? '读取中…'
              : state.images.length
                ? `${state.images.length}/4 张 · 合计 ≤ 5 MiB`
                : '可粘贴图片 · 最多 4 张，共 5 MiB'}
          </span>
        </div>
      )}
      {hideTrigger && state.busy && !state.images.length && (
        <div className="chat-images-reading" role="status">
          正在读取图片…
        </div>
      )}
      {state.error && (
        <div className="chat-images-error" role="alert">
          {state.error}
        </div>
      )}
    </div>
  );
}
