import { useState } from 'react';
import { Check, FileText, LayoutTemplate, Plus, Trash2, X } from 'lucide-react';
import type { ReferenceLayoutProfile } from '@suslide/document';
import {
  designMethodBrowserNotice,
  extractDesignMethodFromProfile,
  maxAppliedDesignMethods,
  maxDesignMethodInjectionChars,
  maxDesignMethodNameLength,
  maxDesignMethodSummaryLength,
  resolveActiveDesignMethods,
  type SavedDesignMethod,
} from './designMethodLibrary.ts';

type Props = {
  methods: SavedDesignMethod[];
  selectedIds: string[];
  libraryDisabled: boolean;
  refProfile: ReferenceLayoutProfile | null;
  selectionLocked: boolean;
  canRun: boolean;
  busy: boolean;
  onCreateMethod: (draft: { name: string; summary: string; tags: string[] }, selectAfterSave: boolean) => void;
  onReviseMethod: (id: string, patch: { name?: string; summary?: string; enabled?: boolean }) => void;
  onRemoveMethod: (id: string) => void;
  onChangeSelection: (nextIds: string[]) => void;
  onToggleLibraryDisabled: (disabled: boolean) => void;
};

export function DesignMethodLibrary({
  methods,
  selectedIds,
  libraryDisabled,
  refProfile,
  selectionLocked,
  canRun,
  busy,
  onCreateMethod,
  onReviseMethod,
  onRemoveMethod,
  onChangeSelection,
  onToggleLibraryDisabled,
}: Props) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [selectOnSave, setSelectOnSave] = useState(true);
  const [composerError, setComposerError] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editError, setEditError] = useState('');

  const activeSelected = resolveActiveDesignMethods(methods, selectedIds, libraryDisabled);

  function openExtractFromReference() {
    if (!refProfile) return;
    const extracted = extractDesignMethodFromProfile(refProfile);
    setDraftName(extracted.name);
    setDraftSummary(extracted.summary);
    setDraftTags(extracted.tags);
    setSelectOnSave(!selectionLocked);
    setComposerError('');
    setComposerOpen(true);
  }

  function openBlankComposer() {
    setDraftName('');
    setDraftSummary('');
    setDraftTags([]);
    setSelectOnSave(!selectionLocked);
    setComposerError('');
    setComposerOpen(true);
  }

  function handleSaveNew() {
    if (!draftSummary.trim()) {
      setComposerError('请填写可解释的版式与审美建议内容。');
      return;
    }
    onCreateMethod(
      {
        name: draftName.trim() || '未命名设计方法',
        summary: draftSummary,
        tags: draftTags,
      },
      selectOnSave && !selectionLocked,
    );
    setComposerOpen(false);
    setComposerError('');
  }

  function startEditing(method: SavedDesignMethod) {
    setEditingId(method.id);
    setEditName(method.name);
    setEditSummary(method.summary);
    setEditError('');
  }

  function handleSaveRevision(id: string) {
    if (!editSummary.trim()) {
      setEditError('版式建议内容不能为空。');
      return;
    }
    onReviseMethod(id, {
      name: editName.trim() || '未命名设计方法',
      summary: editSummary,
    });
    setEditingId(null);
    setEditError('');
  }

  function toggleSelected(id: string, checked: boolean) {
    if (selectionLocked) return;
    if (checked) {
      if (selectedIds.includes(id) || selectedIds.length >= maxAppliedDesignMethods) return;
      onChangeSelection([...selectedIds, id]);
    } else {
      onChangeSelection(selectedIds.filter(x => x !== id));
    }
  }

  return (
    <div className="design-method-library" role="region" aria-label="设计方法库">
      <div className="design-method-header">
        <span className="design-method-title">
          <LayoutTemplate size={11} /> 设计方法库
        </span>
        <span className="design-method-browser-note" data-testid="design-method-local-notice">
          {designMethodBrowserNotice}
        </span>
      </div>

      <div className="design-method-toolbar">
        {refProfile && (
          <button
            type="button"
            className="design-method-extract-btn"
            disabled={!canRun || busy}
            onClick={openExtractFromReference}
          >
            <Plus size={11} /> 从当前参考分析提炼方法
          </button>
        )}
        <button
          type="button"
          className="design-method-secondary-btn"
          disabled={!canRun || busy}
          onClick={openBlankComposer}
        >
          <Plus size={11} /> 新建方法
        </button>
        {methods.length > 0 && (
          <button
            type="button"
            className={`design-method-secondary-btn ${libraryDisabled ? 'active-warn' : ''}`}
            disabled={selectionLocked}
            onClick={() => onToggleLibraryDisabled(!libraryDisabled)}
          >
            {libraryDisabled ? '启用方法注入' : '禁用方法注入'}
          </button>
        )}
        {selectedIds.length > 0 && (
          <button
            type="button"
            className="design-method-secondary-btn"
            disabled={selectionLocked}
            onClick={() => onChangeSelection([])}
          >
            取消选择（{selectedIds.length}）
          </button>
        )}
      </div>

      {composerOpen && (
        <div className="design-method-editor" aria-label="新建设计方法">
          <span className="tiny-label">
            提炼并保存可复用版式规范（仅保留边距、留白、字号层级与配色角色，不保存原稿文字或敏感数据）
          </span>
          <input
            type="text"
            aria-label="设计方法名称"
            maxLength={maxDesignMethodNameLength}
            placeholder="为这套设计方法起名（例如：科技发布浅色高留白）"
            value={draftName}
            onChange={e => setDraftName(e.target.value)}
          />
          {draftTags.length > 0 && (
            <div className="design-method-tags">
              {draftTags.map(tag => (
                <span key={tag} className="design-method-tag">
                  {tag}
                </span>
              ))}
            </div>
          )}
          <textarea
            aria-label="设计方法版式建议"
            rows={3}
            maxLength={maxDesignMethodSummaryLength}
            placeholder="输入可解释的版式与审美建议（边距、留白比例、标题正文字号比、构图节奏等）…"
            value={draftSummary}
            onChange={e => setDraftSummary(e.target.value)}
          />
          {!selectionLocked && (
            <label className="design-method-check-inline">
              <input
                type="checkbox"
                checked={selectOnSave}
                disabled={selectedIds.length >= maxAppliedDesignMethods || libraryDisabled}
                onChange={e => setSelectOnSave(e.target.checked)}
              />
              <span>保存后选用至待发起任务（最多同时选 {maxAppliedDesignMethods} 项）</span>
            </label>
          )}
          {composerError && <p className="task-error">{composerError}</p>}
          <div className="design-method-editor-actions">
            <button type="button" className="confirm-btn" onClick={handleSaveNew}>
              <Check size={11} /> 保存到方法库
            </button>
            <button type="button" onClick={() => setComposerOpen(false)}>
              取消
            </button>
          </div>
        </div>
      )}

      {methods.length === 0 ? (
        <p className="task-help">
          尚未保存设计方法。{refProfile ? '可点击“从当前参考分析提炼方法”保存复用，' : '可先在上方选择参考文稿分析版式特征后提炼保存，'}
          所有方法仅保存在此浏览器的当前账号下。
        </p>
      ) : (
        <div className="design-method-list">
          {methods.map(method => {
            const isSelected = selectedIds.includes(method.id);
            const isEditing = editingId === method.id;
            const atLimit = !isSelected && selectedIds.length >= maxAppliedDesignMethods;
            return (
              <div
                key={method.id}
                className={`design-method-item ${isSelected && method.enabled && !libraryDisabled ? 'selected' : ''} ${!method.enabled ? 'disabled' : ''}`}
              >
                {isEditing ? (
                  <div className="design-method-editor">
                    <input
                      type="text"
                      aria-label={`修订设计方法名称 ${method.name}`}
                      maxLength={maxDesignMethodNameLength}
                      value={editName}
                      onChange={e => setEditName(e.target.value)}
                    />
                    <textarea
                      aria-label={`修订设计方法内容 ${method.name}`}
                      rows={3}
                      maxLength={maxDesignMethodSummaryLength}
                      value={editSummary}
                      onChange={e => setEditSummary(e.target.value)}
                    />
                    {editError && <p className="task-error">{editError}</p>}
                    <div className="design-method-editor-actions">
                      <button type="button" className="confirm-btn" onClick={() => handleSaveRevision(method.id)}>
                        <Check size={11} /> 保存修订
                      </button>
                      <button type="button" onClick={() => setEditingId(null)}>
                        <X size={11} /> 取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="design-method-item-top">
                      <label className="design-method-select">
                        <input
                          type="checkbox"
                          aria-label={`选用设计方法 ${method.name}`}
                          checked={isSelected}
                          disabled={selectionLocked || !method.enabled || libraryDisabled || atLimit}
                          onChange={e => toggleSelected(method.id, e.target.checked)}
                        />
                        <strong>{method.name}</strong>
                      </label>
                      {!method.enabled && <span className="design-method-status-pill">已禁用</span>}
                      <div className="design-method-item-actions">
                        <button
                          type="button"
                          title="修订名称与版式建议"
                          disabled={!canRun || busy}
                          onClick={() => startEditing(method)}
                        >
                          <FileText size={10} /> 修订
                        </button>
                        <button
                          type="button"
                          title={method.enabled ? '禁用此方法（保留记录但不注入任务）' : '重新启用此方法'}
                          disabled={!canRun || busy || selectionLocked}
                          onClick={() => onReviseMethod(method.id, { enabled: !method.enabled })}
                        >
                          {method.enabled ? '禁用' : '启用'}
                        </button>
                        <button
                          type="button"
                          title="从本浏览器移除此设计方法"
                          disabled={!canRun || busy || selectionLocked}
                          onClick={() => onRemoveMethod(method.id)}
                        >
                          <Trash2 size={10} /> 移除
                        </button>
                      </div>
                    </div>
                    {method.tags.length > 0 && (
                      <div className="design-method-tags">
                        {method.tags.map(tag => (
                          <span key={tag} className="design-method-tag">
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="design-method-summary">{method.summary}</p>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {libraryDisabled ? (
        <p className="task-help">已禁用方法库注入：当前不会向新任务附加任何设计方法提示。</p>
      ) : activeSelected.length > 0 ? (
        <p className="task-help">
          明确选用 {activeSelected.length} 项方法：仅在新发起任务时作为附加版式参考注入（总附加限长 ≤{maxDesignMethodInjectionChars} 字，不覆盖您的本次直接要求，不修改已有计划和已完成任务）。
        </p>
      ) : null}
    </div>
  );
}
