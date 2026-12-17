import { useEffect, useRef, useState } from 'react';
import { MessageSquare, Sparkles } from 'lucide-react';
import type { Deck } from '@suslide/document';
import { SlideThumbnailPreview } from './Canvas.tsx';

type Props = {
  deck: Deck | null;
  selectedId?: string;
  variant: string;
  activeIds: Set<string>;
  comments: Record<string, { open: number }>;
  onSelect: (id: string) => void;
  onPresent: (id: string) => void;
};

export function SlideThumbnailList({ deck, selectedId, variant, activeIds, comments, onSelect, onPresent }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => new Set<string>());
  const slides = deck?.slides;

  useEffect(() => {
    const root = list.current;
    if (!root || !slides) return;
    const observer = new IntersectionObserver(entries => {
      setVisible(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const id = (entry.target as HTMLButtonElement).dataset.slideId!;
          if (entry.isIntersecting) next.add(id);
          else next.delete(id);
        }
        return next;
      });
    }, { root, rootMargin: '160px 0px' });
    for (const button of root.children) observer.observe(button);
    return () => observer.disconnect();
  }, [slides]);

  return <div className="slide-list" ref={list}>
    {deck?.slides.map((page, index) => {
      const active = activeIds.has(page.id);
      const count = comments[page.id]?.open ?? 0;
      return <button key={page.id} data-slide-id={page.id}
        title={active ? '单击选择；Agent 正在此页操作' : '单击选择，双击从此页放映'}
        className={`slide-thumbnail ${selectedId === page.id ? 'selected' : ''} ${active ? 'agent-active' : ''}`}
        onClick={() => onSelect(page.id)} onDoubleClick={() => onPresent(page.id)}
        aria-label={`选择第 ${index + 1} 页`}>
        <span className="slide-number">{index + 1}</span>
        {count > 0 && <span className="slide-comment-count" title={`${count} 条未解决讨论`}><MessageSquare size={10} />{count}</span>}
        {active && <span className="slide-agent-badge" title="Agent 活跃页面"><Sparkles size={10} /></span>}
        <span className="thumbnail-paper">
          {visible.has(page.id) && <SlideThumbnailPreview deck={deck} slide={page} width={172} index={index} variant={variant} />}
        </span>
        <span className="slide-name">{page.name}</span>
      </button>;
    })}
  </div>;
}
