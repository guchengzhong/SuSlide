import test from 'node:test';
import assert from 'node:assert/strict';
import { maxPptxFileBytes } from '../../../packages/pptx/src/fileFormat.ts';
import { isFileDrag, pptxDragError, pptxFileError } from './pptxDrop.ts';

const file = { name: '城市骑行报告.PPTX', size: maxPptxFileBytes };

test('window file handling ignores internal slides, objects, text and links', () => {
  for (const types of [[], ['text/plain'], ['text/uri-list'], ['application/x-suslide-slides']]) {
    assert.equal(isFileDrag({ types, files: [], items: [] }), false);
  }
  assert.equal(isFileDrag({ types: [], files: [file], items: [] }), true);
});

test('protected file drags show a hint and revalidate on drop, even with text metadata', () => {
  const drag = { types: ['Files', 'text/plain'], files: [], items: [{ kind: 'file' }, { kind: 'string' }] };
  assert.equal(isFileDrag(drag), true);
  assert.equal(pptxDragError(drag, false), '');
  assert.match(pptxDragError(drag, true), /一份/);
  assert.match(pptxDragError({ ...drag, items: [...drag.items, { kind: 'file' }] }, false), /一份/);
  assert.equal(pptxDragError({ ...drag, files: [file] }, true), '');
});

test('PPTX import accepts the exact size limit and rejects empty, multiple, wrong format or oversized files', () => {
  assert.equal(pptxFileError([file]), '');
  assert.match(pptxFileError([file, file]), /一份/);
  assert.match(pptxFileError([{ ...file, size: 0 }]), /为空/);
  assert.match(pptxFileError([{ ...file, size: file.size + 1 }]), /25 MB/);
  for (const name of ['test.ppt', 'test.pptx.zip', 'test.png']) {
    assert.match(pptxFileError([{ ...file, name }]), /\.pptx/);
  }
});
