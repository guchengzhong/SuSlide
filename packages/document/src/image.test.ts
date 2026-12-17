import test from 'node:test';
import assert from 'node:assert/strict';
import { applyBatch, cameraOrientation, rawPhotoCrop, imageUsesCameraExif, cropSchema, dependenciesFor, fullCrop, imageLayout, imageOptions, makeElement, newDeck, type Deck, type Operation } from './index.ts';
function apply(deck: Deck, ops: Operation[], restore = false) {
  return applyBatch(deck, { idempotencyKey: 'image_test', readSet: dependenciesFor(deck, ops), ops }, { restore });
}
function fixture() {
  const deck = newDeck('image_deck', '图片', 'slide');
  return apply(deck, [{ type: 'addElement', slideId: 'slide', element: makeElement({ id: 'image', type: 'image', assetId: 'original' }) }]).deck;
}
test('裁剪约束拒绝越界、空区域与无穷值；适应留白、填充居中裁边', () => {
  assert.throws(() => cropSchema.parse({ x: .9, y: 0, width: .2, height: 1 }));
  assert.throws(() => cropSchema.parse({ x: 0, y: 0, width: 0, height: 1 }));
  assert.throws(() => cropSchema.parse({ x: NaN, y: 0, width: 1, height: 1 }));
  const frame = { width: 200, height: 200 }, natural = { width: 400, height: 200 };
  assert.deepEqual(imageLayout({ crop: fullCrop, fit: 'contain' }, frame, natural).destination, { x: 0, y: 50, width: 200, height: 100 });
  assert.deepEqual(imageLayout({ crop: fullCrop, fit: 'cover' }, frame, natural).crop, { x: .25, y: 0, width: .5, height: 1 });
  const crop = { x: .25, y: 0, width: .5, height: 1 };
  assert.deepEqual(imageLayout({ crop, fit: 'stretch' }, frame, natural).source, { x: 100, y: 0, width: 200, height: 200 });
});
test('保留图框替换与裁剪可撤销，不覆盖后续几何和透明度', () => {
  const base = fixture();
  const updated = apply(base, [{ type: 'setImage', slideId: 'slide', objectId: 'image', image: { assetId: 'replacement', crop: { x: .25, y: 0, width: .5, height: 1 }, fit: 'contain' } }]);
  assert.deepEqual(updated.deck.slides[0].elements[0].geometry, base.slides[0].elements[0].geometry);
  const moved = apply(updated.deck, [{ type: 'setGeometry', slideId: 'slide', objectId: 'image', geometry: { x: 500 } }, { type: 'setStyle', slideId: 'slide', objectId: 'image', style: { opacity: .5 } }]).deck;
  const restored = applyBatch(moved, { idempotencyKey: 'undo_image', readSet: updated.undoReadSet, ops: updated.inverse }, { restore: true }).deck.slides[0].elements[0];
  assert.equal(restored.assetId, 'original'); assert.equal(restored.geometry.x, 500); assert.equal(restored.style.opacity, .5);
  assert.deepEqual(imageOptions(restored), { fit: 'stretch', crop: fullCrop });
});
test('图片内容按独立字段校验并发，旧裁剪不覆盖新替换；恢复对象也使旧读取过期', () => {
  const base = fixture(), ops: Operation[] = [{ type: 'setImage', slideId: 'slide', objectId: 'image', image: { fit: 'cover' } }];
  const old = { idempotencyKey: 'old_crop', readSet: dependenciesFor(base, ops), ops };
  const changed = apply(base, [{ type: 'setImage', slideId: 'slide', objectId: 'image', image: { assetId: 'new_asset' } }]).deck;
  assert.throws(() => applyBatch(changed, old));
  const moved = apply(base, [{ type: 'setGeometry', slideId: 'slide', objectId: 'image', geometry: { y: 300 } }]).deck;
  assert.equal(applyBatch(moved, old).deck.slides[0].elements[0].image?.fit, 'cover');
  const deleted = apply(base, [{ type: 'deleteElement', slideId: 'slide', objectId: 'image' }]);
  const restored = applyBatch(deleted.deck, { idempotencyKey: 'restore', readSet: deleted.undoReadSet, ops: deleted.inverse }, { restore: true }).deck;
  assert.throws(() => applyBatch(restored, old));
});
test('锁定图片不能裁剪或替换', () => {
  const locked = apply(fixture(), [{ type: 'setObjectState', slideId: 'slide', objectId: 'image', state: { locked: true } }]).deck;
  assert.throws(() => apply(locked, [{ type: 'setImage', slideId: 'slide', objectId: 'image', image: { fit: 'cover' } }]));
});

test('所有 EXIF 方向的原始裁剪映射回相机画面，旧稿按原始来源选择方向', () => {
  const crop = {x:.13,y:.21,width:.59,height:.60};
  for (let orientation=1;orientation<=8;orientation++) {
    const size=cameraOrientation(320,240,orientation), raw=rawPhotoCrop(crop,orientation);
    const [a,b,c,d,e,f]=size.matrix;
    const corners = [raw.x,raw.x+raw.width].flatMap(x => [raw.y,raw.y+raw.height].map(y => [
      (a*x*320+c*y*240+e)/size.width,(b*x*320+d*y*240+f)/size.height]));
    const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
    for (const [expected,actual] of [[crop.x,Math.min(...xs)],[crop.y,Math.min(...ys)],[crop.x+crop.width,Math.max(...xs)],[crop.y+crop.height,Math.max(...ys)]]) {
      assert.ok(Math.abs(expected-actual)<1e-8, String(orientation));
    }
  }
  assert.equal(imageUsesCameraExif({},false),true);
  assert.equal(imageUsesCameraExif({},true),false);
  const d=fixture(),edit=apply(d,[{type:'setImage',slideId:'slide',objectId:'image',image:{exif:'camera',flipH:true}}]);
  assert.equal(imageUsesCameraExif(edit.deck.slides[0].elements[0],true),true);
  const restored=apply(edit.deck,edit.inverse,true).deck.slides[0].elements[0];
  assert.equal(restored.image?.exif,undefined);
  assert.equal(restored.image?.flipH,undefined);
});
