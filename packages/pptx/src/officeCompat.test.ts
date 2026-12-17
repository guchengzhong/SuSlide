import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  applyBatch,
  createChart,
  createTable,
  dependenciesFor,
  DocumentError,
  makeElement,
  newDeck,
  planSelection,
  type Deck,
  type Operation,
} from '@suslide/document';
import { exportPptx, type ImageAsset } from './index.ts';
import { importPptx } from './import.ts';
import { exportPreservedPptx, preservationIssues } from './roundtrip.ts';
import { formulaReadOnlyPlaceholder } from './officeMath.ts';
import { ns, parseXml, readXml, relationshipPath, relationships, resolvePart, serializeXml } from './archive.ts';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant } from './officeXml.ts';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);

const apply = (deck: Deck, ops: Operation[]) =>
  applyBatch(deck, { idempotencyKey: 'office_compat_test', ops, readSet: dependenciesFor(deck, ops) }).deck;

const mcNs = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const a14Ns = 'http://schemas.microsoft.com/office/drawing/2010/main';
const mathNs = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

const appleTaxFormulaXml = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:a="${ns.a}" xmlns:p="${ns.p}">
  <mc:Choice xmlns:a14="${a14Ns}" Requires="a14">
    <p:sp>
      <p:nvSpPr>
        <p:cNvPr id="51" name="tax-lfl-formula"/>
        <p:cNvSpPr txBox="1"><a:spLocks noGrp="1"/></p:cNvSpPr>
        <p:nvPr/>
      </p:nvSpPr>
      <p:spPr>
        <a:xfrm><a:off x="400050" y="1390650"/><a:ext cx="6858000" cy="495300"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:noFill/><a:ln><a:noFill/></a:ln>
      </p:spPr>
      <p:txBody>
        <a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" wrap="none" anchor="ctr"><a:normAutofit/></a:bodyPr>
        <a:lstStyle/>
        <a:p><a:pPr algn="ctr"/>
          <a14:m>
            <m:oMathPara xmlns:m="${mathNs}">
              <m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr>
              <m:oMath>
                <m:r><m:rPr><m:sty m:val="p"/></m:rPr><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="14213D"/></a:solidFill><a:latin typeface="Cambria Math"/></a:rPr><m:t>LFL Growth = </m:t></m:r>
                <m:f>
                  <m:fPr><m:type m:val="bar"/></m:fPr>
                  <m:num><m:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="14213D"/></a:solidFill><a:latin typeface="Cambria Math"/></a:rPr><m:t>112,010 − 103,982</m:t></m:r></m:num>
                  <m:den><m:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="14213D"/></a:solidFill><a:latin typeface="Cambria Math"/></a:rPr><m:t>103,982</m:t></m:r></m:den>
                </m:f>
                <m:r><m:rPr><m:sty m:val="p"/></m:rPr><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="14213D"/></a:solidFill><a:latin typeface="Cambria Math"/></a:rPr><m:t> = +7.72%</m:t></m:r>
              </m:oMath>
            </m:oMathPara>
          </a14:m>
        </a:p>
      </p:txBody>
    </p:sp>
  </mc:Choice>
  <mc:Fallback>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="52" name="TextBox 52"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="400050" y="1390650"/><a:ext cx="6858000" cy="495300"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>LFL Fallback</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </mc:Fallback>
</mc:AlternateContent>`;

const attentionLayerNormXml = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:a="${ns.a}" xmlns:a14="${a14Ns}" xmlns:m="${mathNs}" xmlns:p="${ns.p}">
  <mc:Choice Requires="a14">
    <p:sp>
      <p:nvSpPr>
        <p:cNvPr id="66" name="layernorm-formula"/>
        <p:cNvSpPr txBox="1"><a:spLocks noGrp="1"/></p:cNvSpPr>
        <p:nvPr/>
      </p:nvSpPr>
      <p:spPr>
        <a:xfrm><a:off x="7696200" y="1657350"/><a:ext cx="3848100" cy="476250"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:noFill/><a:ln><a:noFill/></a:ln>
      </p:spPr>
      <p:txBody>
        <a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" wrap="none" anchor="ctr"><a:normAutofit/></a:bodyPr>
        <a:lstStyle/>
        <a:p><a:pPr algn="ctr"/>
          <a14:m><m:oMathPara><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr><m:oMath>
            <m:r><m:rPr><m:sty m:val="p"/></m:rPr><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="F5A623"/></a:solidFill><a:latin typeface="Cambria Math"/></a:rPr><m:t>LayerNorm</m:t></m:r>
            <m:d><m:dPr><m:begChr m:val="("/><m:sepChr m:val=""/><m:endChr m:val=")"/></m:dPr>
              <m:e>
                <m:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="F5A623"/></a:solidFill></a:rPr><m:t>x</m:t></m:r>
                <m:r><m:rPr><m:sty m:val="p"/></m:rPr><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="F5A623"/></a:solidFill></a:rPr><m:t>+</m:t></m:r>
                <m:r><m:rPr><m:sty m:val="p"/></m:rPr><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="F5A623"/></a:solidFill></a:rPr><m:t>Sublayer</m:t></m:r>
                <m:d><m:dPr><m:begChr m:val="("/><m:sepChr m:val=""/><m:endChr m:val=")"/></m:dPr>
                  <m:e><m:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:srgbClr val="F5A623"/></a:solidFill></a:rPr><m:t>x</m:t></m:r></m:e>
                </m:d>
              </m:e>
            </m:d>
          </m:oMath></m:oMathPara></a14:m>
        </a:p>
      </p:txBody>
    </p:sp>
  </mc:Choice>
  <mc:Fallback>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="67" name="TextBox 67"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="8004899" y="1743075"/><a:ext cx="3230703" cy="352044"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>
      <p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="1800"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:rPr><a:t>LayerNorm(x + Sublayer(x))</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </mc:Fallback>
</mc:AlternateContent>`;

const attentionSdpaAndGreekXml = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:a="${ns.a}" xmlns:r="${ns.r}" xmlns:a14="${a14Ns}" xmlns:m="${mathNs}" xmlns:p="${ns.p}">
  <mc:Choice Requires="a14">
    <p:sp>
      <p:nvSpPr><p:cNvPr id="74" name="sdpa-formula"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr>
        <a:xfrm><a:off x="4838700" y="2600000"/><a:ext cx="6667500" cy="1257300"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:noFill/><a:ln><a:noFill/></a:ln>
      </p:spPr>
      <p:txBody>
        <a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"/>
        <a:lstStyle/>
        <a:p>
          <a14:m><m:oMathPara><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr><m:oMath>
            <m:r><m:rPr><m:sty m:val="p"/></m:rPr><a:rPr sz="2000"><a:solidFill><a:srgbClr val="F5A623"/></a:solidFill></a:rPr><m:t>Attention</m:t></m:r>
            <m:d><m:dPr><m:begChr m:val="("/><m:sepChr m:val=""/><m:endChr m:val=")"/></m:dPr>
              <m:e><m:r><m:t>Q</m:t></m:r><m:r><m:t>,</m:t></m:r><m:r><m:t>K</m:t></m:r><m:r><m:t>,</m:t></m:r><m:r><m:t>V</m:t></m:r></m:e>
            </m:d>
            <m:r><m:t>=</m:t></m:r>
            <m:func>
              <m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>softmax</m:t></m:r></m:fName>
              <m:e>
                <m:d><m:dPr><m:begChr m:val="("/><m:sepChr m:val=""/><m:endChr m:val=")"/></m:dPr>
                  <m:e>
                    <m:f>
                      <m:fPr><m:type m:val="bar"/></m:fPr>
                      <m:num><m:r><m:t>Q</m:t></m:r><m:sSup><m:e><m:r><m:t>K</m:t></m:r></m:e><m:sup><m:r><m:t>T</m:t></m:r></m:sup></m:sSup></m:num>
                      <m:den><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:sSub><m:e><m:r><m:t>d</m:t></m:r></m:e><m:sub><m:r><m:t>k</m:t></m:r></m:sub></m:sSub></m:e></m:rad></m:den>
                    </m:f>
                  </m:e>
                </m:d>
              </m:e>
            </m:func>
            <m:r><m:t>V</m:t></m:r>
            <m:r><m:t>+</m:t></m:r>
            <m:nary>
              <m:naryPr><m:chr m:val="∑"/></m:naryPr>
              <m:sub><m:r><m:t>i=1</m:t></m:r></m:sub>
              <m:sup><m:r><m:t>n</m:t></m:r></m:sup>
              <m:e><m:sSubSup><m:e><m:r><m:t>𝛼</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>−0.5</m:t></m:r></m:sup></m:sSubSup></m:e>
            </m:nary>
          </m:oMath></m:oMathPara></a14:m>
        </a:p>
      </p:txBody>
    </p:sp>
  </mc:Choice>
  <mc:Fallback>
    <p:pic>
      <p:nvPicPr><p:cNvPr id="74" name="sdpa-fallback-pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rIdEqFallback"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
      <p:spPr><a:xfrm><a:off x="4838700" y="2600000"/><a:ext cx="6667500" cy="1257300"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
    </p:pic>
  </mc:Fallback>
</mc:AlternateContent>`;

test('导入真实 AlternateContent + a14:m/oMath 公式预览，未改稿原字节返回，改其他对象保真保留公式/回退图片/动画/连接线，拒绝危险改公式', async () => {
  const seed = newDeck('math_seed', 'Math deck', 'slide1');
  const built = apply(seed, [
    {
      type: 'addElement',
      slideId: 'slide1',
      element: makeElement({
        id: 'heading',
        name: 'Heading',
        type: 'text',
        text: 'Transformer Architecture',
        geometry: { x: 64, y: 40, width: 620, height: 64, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 'slide1',
      element: makeElement({
        id: 'card',
        name: 'Anchor card',
        type: 'rect',
        geometry: { x: 80, y: 340, width: 200, height: 90, rotation: 0 },
      }),
    },
    {
      type: 'addElement',
      slideId: 'slide1',
      element: makeElement({
        id: 'arrow',
        name: 'Formula link',
        type: 'line',
        connector: { start: { objectId: 'card', anchor: 'right' }, end: { x: 840, y: 192 }, endArrow: true },
      }),
    },
    { type: 'setNotes', slideId: 'slide1', notes: 'Speaker notes v1' },
  ]);

  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  const slideDoc = await readXml(zip, 'ppt/slides/slide1.xml');
  const tree = descendant(slideDoc, 'spTree')!;

  // Add slide-level Morph transition AlternateContent (probe-data.txt slide7/slide11 pattern)
  const morphTransition = parseXml(`<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:p="${ns.p}" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main">
    <mc:Choice Requires="p159"><p:transition p14:dur="800"><p159:morph option="byObject"/></p:transition></mc:Choice>
    <mc:Fallback><p:transition><p:fade/></p:transition></mc:Fallback>
  </mc:AlternateContent>`).documentElement;
  slideDoc.documentElement.appendChild(slideDoc.importNode(morphTransition, true));

  // Add slide animation targeting Choice formula shape ID 66
  const timing = parseXml(`<p:timing xmlns:p="${ns.p}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite"><p:childTnLst><p:set><p:cBhvr><p:cTn id="2" dur="1"/><p:tgtEl><p:spTgt spid="66"/></p:tgtEl></p:cBhvr></p:set></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`).documentElement;
  slideDoc.documentElement.appendChild(slideDoc.importNode(timing, true));

  for (const xml of [appleTaxFormulaXml, attentionLayerNormXml, attentionSdpaAndGreekXml]) {
    tree.appendChild(slideDoc.importNode(parseXml(xml).documentElement, true));
  }

  // Glue connector end to Fallback cNvPr id="67" to verify cross-branch ID binding
  const cxn = slideDoc.getElementsByTagNameNS(ns.p, 'cxnSp')[0];
  const cNvCxn = descendant(cxn, 'cNvCxnSpPr')!;
  const endCxn = slideDoc.createElementNS(ns.a, 'a:endCxn');
  endCxn.setAttribute('id', '67');
  endCxn.setAttribute('idx', '1');
  cNvCxn.appendChild(endCxn);
  const xfrm = descendant(cxn, 'xfrm')!;
  child(xfrm, 'off')!.setAttribute('x', String(280 * 9525));
  child(xfrm, 'off')!.setAttribute('y', String(199 * 9525));
  child(xfrm, 'ext')!.setAttribute('cx', String((808 - 280) * 9525));
  child(xfrm, 'ext')!.setAttribute('cy', String((385 - 199) * 9525));
  xfrm.setAttribute('flipV', '1');

  zip.file('ppt/slides/slide1.xml', serializeXml(slideDoc));
  zip.file('ppt/media/eq_fallback.png', png);
  const relPath = relationshipPath('ppt/slides/slide1.xml');
  const relDoc = await readXml(zip, relPath);
  const rel = relDoc.createElementNS(ns.rel, 'Relationship');
  rel.setAttribute('Id', 'rIdEqFallback');
  rel.setAttribute('Type', `${ns.r}/image`);
  rel.setAttribute('Target', '../media/eq_fallback.png');
  relDoc.documentElement.appendChild(rel);
  zip.file(relPath, serializeXml(relDoc));
  const ctDoc = await readXml(zip, '[Content_Types].xml');
  if (!Array.from(ctDoc.documentElement.childNodes).some(n => n.nodeType === 1 && (n as Element).getAttribute('Extension') === 'png')) {
    const def = ctDoc.createElementNS(ns.ct, 'Default');
    def.setAttribute('Extension', 'png');
    def.setAttribute('ContentType', 'image/png');
    ctDoc.documentElement.appendChild(def);
    zip.file('[Content_Types].xml', serializeXml(ctDoc));
  }

  const originalBytes = await zip.generateAsync({ type: 'nodebuffer' });
  const imported = await importPptx(originalBytes, {
    deckId: 'math_imported',
    sourceId: 'math_src',
    title: 'Math Compatibility',
  });

  const slide = imported.deck.slides[0];
  const lfl = slide.elements.find(e => e.name === 'tax-lfl-formula · 公式预览')!;
  const layernorm = slide.elements.find(e => e.name === 'layernorm-formula · 公式预览')!;
  const sdpa = slide.elements.find(e => e.name === 'sdpa-formula · 公式预览')!;
  const heading = slide.elements.find(e => e.name === 'heading 文字')!;
  const card = slide.elements.find(e => e.name === 'card')!;
  assert.ok(lfl && layernorm && sdpa && heading && card);

  // Formula previews default to locked=true; ordinary shapes on the same slide remain unlocked
  assert.equal(lfl.locked, true);
  assert.equal(layernorm.locked, true);
  assert.equal(sdpa.locked, true);
  assert.equal(Boolean(heading.locked), false);
  assert.equal(Boolean(card.locked), false);

  // Readable OMML previews with styles, fractions, delimiters, radicals, scripts, n-ary & normalized Greek
  assert.equal(lfl.text, 'LFL Growth = (112,010 − 103,982) / 103,982 = +7.72%');
  assert.equal(lfl.style.color.toLowerCase(), '#14213d');
  assert.equal(lfl.style.align, 'center');
  assert.equal(lfl.style.valign, 'middle');

  assert.equal(layernorm.text, 'LayerNorm(x + Sublayer(x))');
  assert.equal(layernorm.style.color.toLowerCase(), '#f5a623');
  assert.equal(layernorm.style.fontSizePt, 18);

  assert.equal(sdpa.text, 'Attention(Q, K, V) = softmax(QKT / √dk)V + ∑i=1n αi−0.5');
  const sdpaRuns = sdpa.paragraphs![0].runs;
  assert.equal(sdpaRuns.find(r => r.text === 'T')?.style?.baseline, 30000);
  assert.equal(sdpaRuns.find(r => r.text === 'k')?.style?.baseline, -25000);
  assert.equal(sdpaRuns.find(r => r.text === '−0.5')?.style?.baseline, 30000);

  // Connector targeting Fallback ID 67 resolved to layernorm-formula
  const importedArrow = slide.elements.find(e => e.type === 'line')!;
  assert.deepEqual(importedArrow.connector?.end, { objectId: layernorm.id, anchor: 'left' });

  // Honest read-only formula preview warning; never claims native formula editing
  assert.ok(imported.source.warnings.some(w => w.includes('公式预览') && w.includes('锁定') && w.includes('暂不支持原生公式编辑')));
  assert.deepEqual(imported.source.baseline, imported.deck);

  // Direct edit without unlocking is immediately blocked by OBJECT_LOCKED
  assert.throws(
    () =>
      apply(imported.deck, [
        { type: 'setRichText', slideId: slide.id, objectId: layernorm.id, paragraphs: [{ runs: [{ text: 'Blocked' }] }] },
      ]),
    (err: unknown) => err instanceof DocumentError && err.status === 409 && err.code === 'OBJECT_LOCKED',
  );

  // 1. Unmodified deck returns exact original bytes
  const untouched = await exportPreservedPptx(imported.deck, new Map(), originalBytes, imported.source);
  assert.equal(untouched.equals(originalBytes), true);

  // 2. Edit sibling heading text, add a new box, and update notes -> preserves all AlternateContent, OMML, Fallback pic & IDs
  const editedOther = apply(imported.deck, [
    {
      type: 'setRichText',
      slideId: slide.id,
      objectId: heading.id,
      paragraphs: [{ runs: [{ text: 'Updated Attention Title', style: { bold: true } }] }],
    },
    {
      type: 'addElement',
      slideId: slide.id,
      element: makeElement({ id: 'extra_badge', name: 'Badge', type: 'rect', geometry: { x: 960, y: 40, width: 120, height: 48, rotation: 0 } }),
    },
    { type: 'setNotes', slideId: slide.id, notes: 'Speaker notes v2' },
  ]);
  const preservedBytes = await exportPreservedPptx(editedOther, new Map(), originalBytes, imported.source);
  const outZip = await JSZip.loadAsync(preservedBytes);
  const outSlide = await readXml(outZip, 'ppt/slides/slide1.xml');
  const outSlideXml = serializeXml(outSlide);

  assert.match(outSlideXml, /Updated Attention Title/);
  assert.equal(outSlide.getElementsByTagNameNS(mcNs, 'AlternateContent').length, 4); // 1 transition + 3 formulas
  assert.equal(outSlide.getElementsByTagNameNS(a14Ns, 'm').length, 3);
  assert.equal(outSlide.getElementsByTagNameNS(mathNs, 'oMath').length, 3);
  assert.equal(outSlide.getElementsByTagNameNS(mcNs, 'Fallback').length, 4);
  assert.ok(descendant(outSlide, 'timing'));
  assert.ok(outZip.file('ppt/media/eq_fallback.png'));
  assert.equal((await outZip.file('ppt/media/eq_fallback.png')!.async('nodebuffer')).equals(png), true);

  // Added shape ID must be >= 75 so it never collides with Choice/Fallback IDs 51, 52, 66, 67, 74
  const badgeShape = Array.from(outSlide.getElementsByTagNameNS(ns.p, 'sp')).find(
    s => descendant(s, 'cNvPr')?.getAttribute('name') === 'extra_badge',
  )!;
  assert.ok(Number(descendant(badgeShape, 'cNvPr')?.getAttribute('id')) >= 75);

  // 3. Pure translation of single-shape formula (unlock -> move -> re-lock) shifts BOTH Choice (id=66) and Fallback (id=67) in lockstep
  const movedFormula = apply(imported.deck, [
    { type: 'setObjectState', slideId: slide.id, objectId: layernorm.id, state: { locked: false } },
    { type: 'setGeometry', slideId: slide.id, objectId: layernorm.id, geometry: { x: layernorm.geometry.x + 20, y: layernorm.geometry.y + 10 } },
    { type: 'setObjectState', slideId: slide.id, objectId: layernorm.id, state: { locked: true } },
  ]);
  assert.deepEqual(preservationIssues(movedFormula, imported.source), []);
  const movedSlide = await readXml(await JSZip.loadAsync(await exportPreservedPptx(movedFormula, new Map(), originalBytes, imported.source)), 'ppt/slides/slide1.xml');
  const findSpById = (doc: Document, targetId: string) =>
    Array.from(doc.getElementsByTagNameNS(ns.p, 'sp')).find(s => descendant(s, 'cNvPr')?.getAttribute('id') === targetId)!;
  assert.equal(Number(child(descendant(findSpById(movedSlide, '66'), 'xfrm'), 'off')!.getAttribute('x')), 7696200 + 20 * 9525);
  assert.equal(Number(child(descendant(findSpById(movedSlide, '67'), 'xfrm'), 'off')!.getAttribute('x')), 8004899 + 20 * 9525);
  assert.equal(movedSlide.getElementsByTagNameNS(mathNs, 'oMath').length, 3);

  // 4. Even if unlocked, dangerous modifications to formula text, style, or size are explicitly rejected
  const mutatedText = apply(imported.deck, [
    { type: 'setObjectState', slideId: slide.id, objectId: layernorm.id, state: { locked: false } },
    { type: 'setRichText', slideId: slide.id, objectId: layernorm.id, paragraphs: [{ runs: [{ text: 'Corrupted(x)' }] }] },
  ]);
  const textIssues = preservationIssues(mutatedText, imported.source);
  assert.equal(textIssues.length, 1);
  assert.equal(textIssues[0].objectId, layernorm.id);
  assert.match(textIssues[0].message, /原生数学公式|公式预览/);
  await assert.rejects(
    () => exportPreservedPptx(mutatedText, new Map(), originalBytes, imported.source),
    (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'PPTX_PRESERVATION_UNSUPPORTED',
  );

  const mutatedStyle = apply(imported.deck, [
    { type: 'setObjectState', slideId: slide.id, objectId: lfl.id, state: { locked: false } },
    { type: 'setStyle', slideId: slide.id, objectId: lfl.id, style: { color: '#FF0000' } },
  ]);
  assert.equal(preservationIssues(mutatedStyle, imported.source).length, 1);

  const resizedFormula = apply(imported.deck, [
    { type: 'setObjectState', slideId: slide.id, objectId: lfl.id, state: { locked: false } },
    { type: 'setGeometry', slideId: slide.id, objectId: lfl.id, geometry: { width: lfl.geometry.width + 50 } },
  ]);
  assert.equal(preservationIssues(resizedFormula, imported.source).length, 1);
});

test('支持矩阵/根号/上下标与未知 OMML 只读占位提示，处理组合嵌套、缺 xfrm 安全回退与外链防泄露', async () => {
  const seed = newDeck('nested_seed', 'Nested AlternateContent', 'slide1');
  const built = apply(seed, [
    {
      type: 'addElement',
      slideId: 'slide1',
      element: makeElement({ id: 'keep_txt', name: 'Normal text', type: 'text', text: 'Safe body', geometry: { x: 60, y: 40, width: 300, height: 50, rotation: 0 } }),
    },
  ]);
  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  const slideDoc = await readXml(zip, 'ppt/slides/slide1.xml');
  const tree = descendant(slideDoc, 'spTree')!;

  // 1. Group containing nested AlternateContent (matrix + cube root + unknown OMML tag) AND a normal shape
  const groupedAcXml = `<p:grpSp xmlns:p="${ns.p}" xmlns:a="${ns.a}" xmlns:mc="${mcNs}" xmlns:a14="${a14Ns}" xmlns:m="${mathNs}">
    <p:nvGrpSpPr><p:cNvPr id="80" name="FormulaGroup"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr><a:xfrm><a:off x="952500" y="1143000"/><a:ext cx="4762500" cy="1524000"/><a:chOff x="952500" y="1143000"/><a:chExt cx="4762500" cy="1524000"/></a:xfrm></p:grpSpPr>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="81" name="group-box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="952500" y="1143000"/><a:ext cx="1200000" cy="600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="E8EEF9"/></a:solidFill></p:spPr>
    </p:sp>
    <mc:AlternateContent>
      <mc:Choice Requires="a14">
        <mc:AlternateContent>
          <mc:Choice Requires="a14">
            <p:sp>
              <p:nvSpPr><p:cNvPr id="82" name="matrix-unknown-formula"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
              <p:spPr><a:xfrm><a:off x="2300000" y="1143000"/><a:ext cx="3200000" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
              <p:txBody><a:bodyPr/><a:lstStyle/>
                <a:p>
                  <a:r><a:t>M = </a:t></a:r>
                  <a14:m><m:oMath>
                    <m:m>
                      <m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e><m:e><m:rad><m:deg><m:r><m:t>3</m:t></m:r></m:deg><m:e><m:r><m:t>x + 1</m:t></m:r></m:e></m:rad></m:e></m:mr>
                      <m:mr><m:e><m:r><m:t>0</m:t></m:r></m:e><m:e><m:futureUnsupportedTag><m:foo>bar</m:foo></m:futureUnsupportedTag></m:e></m:mr>
                    </m:m>
                  </m:oMath></a14:m>
                </a:p>
              </p:txBody>
            </p:sp>
          </mc:Choice>
        </mc:AlternateContent>
      </mc:Choice>
      <mc:Fallback>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="83" name="matrix-fallback"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="2300000" y="1143000"/><a:ext cx="3200000" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
          <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Fallback Matrix</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </mc:Fallback>
    </mc:AlternateContent>
  </p:grpSp>`;
  tree.appendChild(slideDoc.importNode(parseXml(groupedAcXml).documentElement, true));

  // 2. AlternateContent where Choice is missing <a:xfrm>, safely falling back to Fallback which HAS <a:xfrm>
  const brokenChoiceValidFallback = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:p="${ns.p}" xmlns:a="${ns.a}" xmlns:a14="${a14Ns}">
    <mc:Choice Requires="a14">
      <p:sp>
        <p:nvSpPr><p:cNvPr id="90" name="choice-no-xfrm"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Broken choice</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </mc:Choice>
    <mc:Fallback>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="91" name="recovered-fallback"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="952500" y="3200000"/><a:ext cx="2800000" cy="500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Recovered from Fallback</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </mc:Fallback>
  </mc:AlternateContent>`;
  tree.appendChild(slideDoc.importNode(parseXml(brokenChoiceValidFallback).documentElement, true));

  // 3. AlternateContent where NEITHER branch has xfrm -> safely skipped with warning, preserved on export
  const noXfrmBothBranches = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:p="${ns.p}">
    <mc:Choice Requires="p15"><p:contentPart id="92"/></mc:Choice>
    <mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="93" name="unpositioned-compat"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/></p:sp></mc:Fallback>
  </mc:AlternateContent>`;
  tree.appendChild(slideDoc.importNode(parseXml(noXfrmBothBranches).documentElement, true));

  // 4. AlternateContent Fallback referencing an external image URL -> never fetched or leaked
  const externalPicAc = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:p="${ns.p}" xmlns:a="${ns.a}" xmlns:r="${ns.r}">
    <mc:Choice Requires="unknown3d"><p:contentPart r:id="rIdExtLeak"/></mc:Choice>
    <mc:Fallback>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="95" name="external-compat-pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdExtLeak"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="4500000" y="3200000"/><a:ext cx="1800000" cy="900000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
    </mc:Fallback>
  </mc:AlternateContent>`;
  tree.appendChild(slideDoc.importNode(parseXml(externalPicAc).documentElement, true));

  zip.file('ppt/slides/slide1.xml', serializeXml(slideDoc));
  const relPath = relationshipPath('ppt/slides/slide1.xml');
  const relDoc = await readXml(zip, relPath);
  const extRel = relDoc.createElementNS(ns.rel, 'Relationship');
  extRel.setAttribute('Id', 'rIdExtLeak');
  extRel.setAttribute('Type', `${ns.r}/image`);
  extRel.setAttribute('Target', 'https://secret.corp.invalid/private-formula-canary.png');
  extRel.setAttribute('TargetMode', 'External');
  relDoc.documentElement.appendChild(extRel);
  zip.file(relPath, serializeXml(relDoc));

  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const imported = await importPptx(bytes, {
    deckId: 'nested_imported',
    sourceId: 'nested_src',
    title: 'Nested Compat',
    render: async items => items.map(() => ({ image: png.toString('base64'), placeholder: true })),
  });

  const slide = imported.deck.slides[0];
  const matrixEl = slide.elements.find(e => e.name === 'matrix-unknown-formula · 公式预览')!;
  const groupBox = slide.elements.find(e => e.name === 'group-box')!;
  assert.ok(matrixEl && groupBox);
  assert.equal(matrixEl.locked, true);
  assert.equal(Boolean(groupBox.locked), false);
  assert.equal(matrixEl.text, `M = [a, ∛(x + 1); 0, ${formulaReadOnlyPlaceholder}]`);
  assert.ok(imported.source.warnings.some(w => w.includes('只读占位') && w.includes('公式预览')));

  const recovered = slide.elements.find(e => e.name === 'recovered-fallback')!;
  assert.equal(recovered?.text, 'Recovered from Fallback');

  // Unpositioned AlternateContent skipped safely with clear warning
  assert.ok(imported.source.warnings.some(w => w.includes('unpositioned-compat') && w.includes('缺少位置信息')));

  // External URL never leaked anywhere in deck JSON or warnings
  const serializedAll = JSON.stringify({ deck: imported.deck, warnings: imported.source.warnings });
  assert.doesNotMatch(serializedAll, /secret\.corp\.invalid|private-formula-canary/);

  // Moving the outer group (after temporary unlock -> group move -> re-lock) updates group & single-shape inner AlternateContent branches cleanly
  assert.equal(slide.groups?.length, 1);
  const unlockedForMove = apply(imported.deck, [
    { type: 'setObjectState', slideId: slide.id, objectId: matrixEl.id, state: { locked: false } },
  ]);
  const movedGroupTemp = applyBatch(unlockedForMove, {
    idempotencyKey: 'move_formula_grp',
    ...planSelection(unlockedForMove, slide.id, [slide.groups![0].id], { type: 'move', dx: 24, dy: 16 }),
  }).deck;
  const movedGroupDeck = apply(movedGroupTemp, [
    { type: 'setObjectState', slideId: slide.id, objectId: matrixEl.id, state: { locked: true } },
  ]);
  const assets = new Map<string, ImageAsset>(imported.assets.map(a => [a.id, a]));
  const savedBytes = await exportPreservedPptx(movedGroupDeck, assets, bytes, imported.source);
  const savedDoc = await readXml(await JSZip.loadAsync(savedBytes), 'ppt/slides/slide1.xml');
  assert.equal(savedDoc.getElementsByTagNameNS(mcNs, 'AlternateContent').length, 5);
  assert.ok(Array.from(savedDoc.getElementsByTagNameNS(ns.p, 'sp')).some(s => descendant(s, 'cNvPr')?.getAttribute('id') === '93'));
});

test('多成员或包装组合的 AlternateContent：未改原包与改同页普通文本正常，单成员或不等幅移动显式拒绝防错位', async () => {
  const seed = newDeck('multi_ac_seed', 'Multi AlternateContent', 'slide1');
  const built = apply(seed, [
    {
      type: 'addElement',
      slideId: 'slide1',
      element: makeElement({ id: 'plain_note', name: 'Plain note', type: 'text', text: 'Original plain text', geometry: { x: 60, y: 40, width: 320, height: 50, rotation: 0 } }),
    },
  ]);
  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  const slideDoc = await readXml(zip, 'ppt/slides/slide1.xml');
  const tree = descendant(slideDoc, 'spTree')!;

  // 1. Multi-member AlternateContent (2 sibling shapes inside Choice)
  const multiMemberAc = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:p="${ns.p}" xmlns:a="${ns.a}" xmlns:a14="${a14Ns}">
    <mc:Choice Requires="a14">
      <p:sp>
        <p:nvSpPr><p:cNvPr id="110" name="ac-member-a"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="952500" y="1200000"/><a:ext cx="1800000" cy="450000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Member A</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="111" name="ac-member-b"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="3000000" y="1200000"/><a:ext cx="1800000" cy="450000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Member B</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </mc:Choice>
    <mc:Fallback>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="112" name="ac-merged-fallback"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="952500" y="1200000"/><a:ext cx="3847500" cy="450000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Member A + B</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </mc:Fallback>
  </mc:AlternateContent>`;
  tree.appendChild(slideDoc.importNode(parseXml(multiMemberAc).documentElement, true));

  // 2. AlternateContent wrapping a <p:grpSp>
  const wrappedGroupAc = `<mc:AlternateContent xmlns:mc="${mcNs}" xmlns:p="${ns.p}" xmlns:a="${ns.a}" xmlns:a14="${a14Ns}">
    <mc:Choice Requires="a14">
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="120" name="ac-wrapped-grp"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="952500" y="2200000"/><a:ext cx="2400000" cy="600000"/><a:chOff x="0" y="0"/><a:chExt cx="1200000" cy="300000"/></a:xfrm></p:grpSpPr>
        <p:sp><p:nvSpPr><p:cNvPr id="121" name="wrapped-child-1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="500000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="365799"/></a:solidFill></p:spPr></p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="122" name="wrapped-child-2"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="600000" y="0"/><a:ext cx="500000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="F5A623"/></a:solidFill></p:spPr></p:sp>
      </p:grpSp>
    </mc:Choice>
    <mc:Fallback>
      <p:sp><p:nvSpPr><p:cNvPr id="123" name="wrapped-grp-fallback"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="952500" y="2200000"/><a:ext cx="2400000" cy="600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="CCCCCC"/></a:solidFill></p:spPr></p:sp>
    </mc:Fallback>
  </mc:AlternateContent>`;
  tree.appendChild(slideDoc.importNode(parseXml(wrappedGroupAc).documentElement, true));

  zip.file('ppt/slides/slide1.xml', serializeXml(slideDoc));
  const originalBytes = await zip.generateAsync({ type: 'nodebuffer' });
  const imported = await importPptx(originalBytes, { deckId: 'multi_ac', sourceId: 'multi_ac_src', title: 'Multi AC' });
  const slide = imported.deck.slides[0];
  const plainNote = slide.elements.find(e => e.name === 'plain_note 文字')!;
  const memberA = slide.elements.find(e => e.name === 'ac-member-a')!;
  const memberB = slide.elements.find(e => e.name === 'ac-member-b')!;
  const wrappedChild1 = slide.elements.find(e => e.name === 'wrapped-child-1')!;
  assert.ok(plainNote && memberA && memberB && wrappedChild1);

  // Unmodified bytes identical
  assert.equal((await exportPreservedPptx(imported.deck, new Map(), originalBytes, imported.source)).equals(originalBytes), true);

  // Editing normal sibling text succeeds and keeps both AlternateContent wrappers intact
  const editedSibling = apply(imported.deck, [
    { type: 'setRichText', slideId: slide.id, objectId: plainNote.id, paragraphs: [{ runs: [{ text: 'Updated sibling note' }] }] },
  ]);
  const siblingBytes = await exportPreservedPptx(editedSibling, new Map(), originalBytes, imported.source);
  const siblingSlide = await readXml(await JSZip.loadAsync(siblingBytes), 'ppt/slides/slide1.xml');
  assert.match(siblingSlide.documentElement.textContent ?? '', /Updated sibling note/);
  assert.equal(siblingSlide.getElementsByTagNameNS(mcNs, 'AlternateContent').length, 2);

  // Moving only 1 member of multi-member AlternateContent -> explicitly rejected
  const movedOne = apply(imported.deck, [
    { type: 'setGeometry', slideId: slide.id, objectId: memberA.id, geometry: { x: memberA.geometry.x + 30 } },
  ]);
  assert.ok(preservationIssues(movedOne, imported.source).some(i => i.objectId === memberA.id && /AlternateContent|多成员|错位/.test(i.message)));
  await assert.rejects(
    () => exportPreservedPptx(movedOne, new Map(), originalBytes, imported.source),
    (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'PPTX_PRESERVATION_UNSUPPORTED',
  );

  // Moving both members by different deltas -> explicitly rejected
  const movedUnequal = apply(imported.deck, [
    { type: 'setGeometry', slideId: slide.id, objectId: memberA.id, geometry: { x: memberA.geometry.x + 15 } },
    { type: 'setGeometry', slideId: slide.id, objectId: memberB.id, geometry: { x: memberB.geometry.x + 60 } },
  ]);
  assert.ok(preservationIssues(movedUnequal, imported.source).length >= 2);
  await assert.rejects(
    () => exportPreservedPptx(movedUnequal, new Map(), originalBytes, imported.source),
    (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'PPTX_PRESERVATION_UNSUPPORTED',
  );

  // Moving a child inside an AlternateContent-wrapped <p:grpSp> -> explicitly rejected
  const movedWrappedChild = apply(imported.deck, [
    { type: 'setGeometry', slideId: slide.id, objectId: wrappedChild1.id, geometry: { x: wrappedChild1.geometry.x + 20 } },
  ]);
  assert.ok(preservationIssues(movedWrappedChild, imported.source).some(i => i.objectId === wrappedChild1.id));
  await assert.rejects(
    () => exportPreservedPptx(movedWrappedChild, new Map(), originalBytes, imported.source),
    (err: unknown) => err instanceof DocumentError && err.status === 422 && err.code === 'PPTX_PRESERVATION_UNSUPPORTED',
  );
});

test('识别 varyColors=1 完整显式 dPt 柱状图、带 marker 折线图/组合图，拒绝不完整自动变色/散点/双轴/堆叠/外链/缺数据并给原因', async () => {
  const base = newDeck('charts_compat', 'Charts compat', 'slide1');
  const bar = createChart('apple_bar', 'bar', () => 's_bar');
  bar.chart!.categories = ['Americas', 'Europe', 'Greater China', 'Japan'];
  bar.chart!.series[0].values = [41.7, 24.9, 15.1, 7.5];
  bar.geometry = { x: 40, y: 60, width: 540, height: 260, rotation: 0 };

  const line = createChart('attention_line', 'line', () => 's_line1');
  line.chart!.categories = ['10k', '25k', '50k', '100k'];
  line.chart!.series = [
    { id: 's_line1', name: 'Base', values: [21.4, 24.8, 26.5, 27.3], color: '#68748D', markers: true },
    { id: 's_line2', name: 'Big', values: [22.9, 26.1, 27.8, 28.4], color: '#F5A623', markers: true },
  ];
  line.geometry = { x: 640, y: 60, width: 560, height: 260, rotation: 0 };

  const combo = createChart('maze_combo', 'combo', () => 's_combo_bar');
  combo.chart!.categories = ['B1', 'B2', 'B4'];
  combo.chart!.series = [
    { id: 's_combo_bar', name: 'Throughput', values: [120, 210, 340], color: '#14213D', plotKind: 'bar' },
    { id: 's_combo_line', name: 'SLO Target', values: [200, 200, 200], color: '#C5532F', plotKind: 'line', markers: false },
  ];
  combo.geometry = { x: 40, y: 380, width: 540, height: 260, rotation: 0 };

  const built = apply(base, [
    { type: 'addElement', slideId: 'slide1', element: bar },
    { type: 'addElement', slideId: 'slide1', element: line },
    { type: 'addElement', slideId: 'slide1', element: combo },
  ]);

  const zip = await JSZip.loadAsync(await exportPptx(built, new Map()));
  const chartNs = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
  const slideDoc = await readXml(zip, 'ppt/slides/slide1.xml');
  const slideRels = await relationships(zip, 'ppt/slides/slide1.xml');
  const chartPartFor = (objectName: string) => {
    const frame = Array.from(slideDoc.getElementsByTagNameNS(ns.p, 'graphicFrame')).find(
      f => descendant(f, 'cNvPr')?.getAttribute('name') === objectName,
    )!;
    const rId = descendant(frame, 'chart')!.getAttributeNS(ns.r, 'id')!;
    const rel = slideRels.find(r => r.id === rId)!;
    return resolvePart('ppt/slides/slide1.xml', rel.target);
  };
  const barChartPart = chartPartFor('apple_bar');
  const lineChartPart = chartPartFor('attention_line');

  // Mutate barChart -> varyColors="1", explicit dPt colors with solid ln borders + extLst, gapWidth="150%", omitted ptCount
  const chart1Doc = await readXml(zip, barChartPart);
  const barNode = descendant(chart1Doc, 'barChart')!;
  let varyNode = child(barNode, 'varyColors');
  if (!varyNode) {
    varyNode = chart1Doc.createElementNS(chartNs, 'c:varyColors');
    barNode.insertBefore(varyNode, child(barNode, 'ser') ?? null);
  }
  varyNode.setAttribute('val', '1');
  let gapNode = child(barNode, 'gapWidth');
  if (!gapNode) {
    gapNode = chart1Doc.createElementNS(chartNs, 'c:gapWidth');
    barNode.appendChild(gapNode);
  }
  gapNode.setAttribute('val', '150%');
  for (const ptc of Array.from(chart1Doc.getElementsByTagNameNS(chartNs, 'ptCount'))) {
    ptc.parentNode?.removeChild(ptc);
  }
  const barSer = child(barNode, 'ser')!;
  for (const oldDpt of children(barSer, 'dPt')) barSer.removeChild(oldDpt);
  const beforeBarRef = child(barSer, 'dLbls') ?? child(barSer, 'cat') ?? child(barSer, 'val') ?? null;
  ['14213D', '365799', 'F5A623', '4D9577'].forEach((hex, i) => {
    const dpt = parseXml(
      `<c:dPt xmlns:c="${chartNs}" xmlns:a="${ns.a}"><c:idx val="${i}"/><c:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:ln></c:spPr><c:extLst/></c:dPt>`,
    ).documentElement;
    barSer.insertBefore(chart1Doc.importNode(dpt, true), beforeBarRef);
  });
  zip.file(barChartPart, serializeXml(chart1Doc));

  // Mutate lineChart -> square/circle markers, marker <c:size>, dPt peak marker highlight, keeping real workbook intact
  const chart2Doc = await readXml(zip, lineChartPart);
  const lineSers = children(descendant(chart2Doc, 'lineChart'), 'ser');
  const firstMarker = child(lineSers[0], 'marker')!;
  child(firstMarker, 'symbol')!.setAttribute('val', 'square');
  const sizeEl = chart2Doc.createElementNS(chartNs, 'c:size');
  sizeEl.setAttribute('val', '6');
  firstMarker.appendChild(sizeEl);
  // Omit <c:cat> on second series to verify series[0] category inheritance, and add <c:dPt><c:marker> highlight
  lineSers[1].removeChild(child(lineSers[1], 'cat')!);
  const peakDpt = parseXml(
    `<c:dPt xmlns:c="${chartNs}" xmlns:a="${ns.a}"><c:idx val="3"/><c:marker><c:symbol val="circle"/><c:size val="8"/><c:spPr><a:solidFill><a:srgbClr val="D12F2F"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="D12F2F"/></a:solidFill></a:ln></c:spPr></c:marker></c:dPt>`,
  ).documentElement;
  lineSers[1].insertBefore(chart2Doc.importNode(peakDpt, true), child(lineSers[1], 'dLbls') ?? child(lineSers[1], 'val')!);
  zip.file(lineChartPart, serializeXml(chart2Doc));

  const sourceBytes = await zip.generateAsync({ type: 'nodebuffer' });
  const imported = await importPptx(sourceBytes, {
    deckId: 'charts_imported',
    sourceId: 'charts_src',
    title: 'Charts Imported',
  });

  assert.equal(imported.source.warnings.length, 0);
  const importedCharts = imported.deck.slides[0].elements.filter(e => e.type === 'chart');
  assert.equal(importedCharts.length, 3);

  const importedBar = importedCharts.find(e => e.name === 'apple_bar')!;
  assert.deepEqual(importedBar.chart!.series[0].pointColors, ['#14213d', '#365799', '#f5a623', '#4d9577']);
  assert.equal(importedBar.chart!.options.gapWidth, 150);

  const importedLine = importedCharts.find(e => e.name === 'attention_line')!;
  assert.equal(importedLine.chart!.series[0].markers, true);
  assert.equal(importedLine.chart!.series[1].markers, true);
  assert.deepEqual(importedLine.chart!.series[1].pointColors, [null, null, null, '#d12f2f']);

  const importedCombo = importedCharts.find(e => e.name === 'maze_combo')!;
  assert.equal(importedCombo.chart!.options.kind, 'combo');
  assert.equal(importedCombo.chart!.series[1].markers, false);

  // Edit both workbook-backed varyColors barChart AND cache-only lineChart -> fidelity roundtrip succeeds
  const slideId = imported.deck.slides[0].id;
  const edited = apply(imported.deck, [
    {
      type: 'setChartSeries',
      slideId,
      objectId: importedBar.id,
      seriesId: importedBar.chart!.series[0].id,
      values: [45.0, 26.2, 16.4, 8.1],
      pointColors: ['#112233', '#365799', '#f5a623', '#4d9577'],
    },
    {
      type: 'setChartSeries',
      slideId,
      objectId: importedLine.id,
      seriesId: importedLine.chart!.series[1].id,
      values: [23.0, 26.4, 28.1, 28.9],
      pointColors: [null, null, null, '#008855'],
    },
  ]);
  const savedBytes = await exportPreservedPptx(edited, new Map(), sourceBytes, imported.source);
  const reopened = await importPptx(savedBytes, { deckId: 'charts_reopen', sourceId: 'charts_src2', title: 'Reopen' });
  const reopenedBar = reopened.deck.slides[0].elements.find(e => e.name === 'apple_bar')!.chart!;
  const reopenedLine = reopened.deck.slides[0].elements.find(e => e.name === 'attention_line')!.chart!;
  assert.deepEqual(reopenedBar.series[0].values, [45, 26.2, 16.4, 8.1]);
  assert.deepEqual(reopenedBar.series[0].pointColors, ['#112233', '#365799', '#f5a623', '#4d9577']);
  assert.deepEqual(reopenedLine.series[1].values, [23, 26.4, 28.1, 28.9]);
  assert.deepEqual(reopenedLine.series[1].pointColors, [null, null, null, '#008855']);

  // Verify unsupported chart patterns stay safe fallbacks with specific reasons and preserve original bytes
  const unsupportedCases: { label: string; mutate: (z: JSZip) => Promise<void>; expectedReason: RegExp }[] = [
    {
      label: 'incomplete varyColors=1',
      expectedReason: /自动分点变色/,
      mutate: async z => {
        const doc = await readXml(z, barChartPart);
        const target = children(descendant(doc, 'ser'), 'dPt').find(p => child(p, 'idx')?.getAttribute('val') === '2')!;
        target.parentNode!.removeChild(target);
        z.file(barChartPart, serializeXml(doc));
      },
    },
    {
      label: 'scatterChart',
      expectedReason: /散点图/,
      mutate: async z => {
        const doc = await readXml(z, barChartPart);
        const oldPlot = descendant(doc, 'barChart')!;
        const scatter = parseXml(
          `<c:scatterChart xmlns:c="${chartNs}"><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/></c:scatterChart>`,
        ).documentElement;
        oldPlot.parentNode!.replaceChild(doc.importNode(scatter, true), oldPlot);
        z.file(barChartPart, serializeXml(doc));
      },
    },
    {
      label: 'dual-axis',
      expectedReason: /双轴|多坐标轴/,
      mutate: async z => {
        const doc = await readXml(z, barChartPart);
        const valAx = descendant(doc, 'valAx')!, clone = valAx.cloneNode(true) as Element;
        child(clone, 'axId')!.setAttribute('val', '999999');
        valAx.parentNode!.insertBefore(clone, valAx.nextSibling);
        z.file(barChartPart, serializeXml(doc));
      },
    },
    {
      label: 'stacked',
      expectedReason: /堆叠/,
      mutate: async z => {
        const doc = await readXml(z, barChartPart);
        child(descendant(doc, 'barChart'), 'grouping')!.setAttribute('val', 'percentStacked');
        z.file(barChartPart, serializeXml(doc));
      },
    },
    {
      label: 'external workbook link',
      expectedReason: /外部/,
      mutate: async z => {
        const barRelPath = relationshipPath(barChartPart);
        const relDoc = await readXml(z, barRelPath);
        const pkg = Array.from(relDoc.documentElement.childNodes).find(n => n.nodeType === 1) as Element;
        pkg.setAttribute('Target', 'file:///Users/private/secret-earnings.xlsx');
        pkg.setAttribute('TargetMode', 'External');
        z.file(barRelPath, serializeXml(relDoc));
      },
    },
    {
      label: 'missing cached data',
      expectedReason: /缓存数据/,
      mutate: async z => {
        const doc = await readXml(z, barChartPart);
        const cache = descendant(doc, 'numCache')!;
        cache.parentNode!.removeChild(cache);
        z.file(barChartPart, serializeXml(doc));
      },
    },
  ];

  for (const item of unsupportedCases) {
    const caseZip = await JSZip.loadAsync(sourceBytes);
    await item.mutate(caseZip);
    const caseBytes = await caseZip.generateAsync({ type: 'nodebuffer' });
    const res = await importPptx(caseBytes, {
      deckId: 'unsupported_chart',
      sourceId: 'unsupported_src',
      title: item.label,
      render: async reqs => reqs.map(() => ({ image: png.toString('base64') })),
    });
    const fallbackEl = res.deck.slides[0].elements.find(e => e.officeFallback)!;
    assert.ok(fallbackEl, item.label);
    assert.match(fallbackEl.officeFallback!, item.expectedReason, item.label);
    assert.doesNotMatch(JSON.stringify(res.source.warnings) + fallbackEl.officeFallback, /secret-earnings/, item.label);
    const roundtripped = await exportPreservedPptx(
      res.deck,
      new Map(res.assets.map(a => [a.id, a as ImageAsset])),
      caseBytes,
      res.source,
    );
    assert.equal(roundtripped.equals(caseBytes), true, item.label);
  }
});

test('识别无样式 GUID 与完全显式覆盖的缺 tableStyles 表格（含中英同格双跑），编辑回写一致且拒绝未覆盖未知主题表格', async () => {
  let idCounter = 0;
  const seedTable = createTable('fin_table', 3, 2, () => `tc_${++idCounter}`, [
    ['Segment', 'FY24 Revenue'],
    ['产品营收 (+7.7%)', '$112,010'],
    ['Services', '$96,169'],
  ]);
  const base = newDeck('tbl_compat', 'Table compat', 'slide1');
  const built = apply(base, [{ type: 'addElement', slideId: 'slide1', element: seedTable }]);
  const baseBytes = await exportPptx(built, new Map());

  // 1. Built-in "No Style, No Grid" GUID without tableStyles.xml (cleaning presentation.xml.rels & Content_Types)
  {
    const zip = await JSZip.loadAsync(baseBytes);
    zip.remove('ppt/tableStyles.xml');
    const presRelPath = 'ppt/_rels/presentation.xml.rels';
    if (zip.file(presRelPath)) {
      const presRels = await readXml(zip, presRelPath);
      for (const r of Array.from(presRels.documentElement.childNodes)) {
        if (r.nodeType === 1 && ((r as Element).getAttribute('Type')?.endsWith('/tableStyles') || (r as Element).getAttribute('Target')?.includes('tableStyles'))) {
          presRels.documentElement.removeChild(r);
        }
      }
      zip.file(presRelPath, serializeXml(presRels));
    }
    const ctDoc = await readXml(zip, '[Content_Types].xml');
    for (const item of Array.from(ctDoc.documentElement.childNodes)) {
      if (item.nodeType === 1 && (item as Element).getAttribute('PartName') === '/ppt/tableStyles.xml') {
        ctDoc.documentElement.removeChild(item);
      }
    }
    zip.file('[Content_Types].xml', serializeXml(ctDoc));
    const doc = await readXml(zip, 'ppt/slides/slide1.xml');
    const tbl = descendant(doc, 'tbl')!, props = child(tbl, 'tblPr')!;
    const styleIdNode = doc.createElementNS(ns.a, 'a:tableStyleId');
    styleIdNode.textContent = '{2D5ABB26-0587-4C30-8999-92F81FD0307C}';
    props.appendChild(styleIdNode);
    for (const tc of Array.from(tbl.getElementsByTagNameNS(ns.a, 'tc'))) {
      const cp = child(tc, 'tcPr')!;
      while (cp.firstChild) cp.removeChild(cp.firstChild);
      // Empty <a:lnL/> must resolve to 0-width border, not phantom 1px black border
      cp.appendChild(doc.createElementNS(ns.a, 'a:lnL'));
    }
    zip.file('ppt/slides/slide1.xml', serializeXml(doc));
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const imported = await importPptx(bytes, { deckId: 'no_style_tbl', sourceId: 'src_ns', title: 'No Style' });
    assert.equal(imported.source.warnings.length, 0);
    const tableEl = imported.deck.slides[0].elements.find(e => e.type === 'table')!;
    assert.ok(tableEl);
    assert.equal(tableEl.table!.rows[0].cells[0].style?.fillOpacity, 0);
    assert.equal(tableEl.table!.rows[0].cells[0].style?.borders?.left?.width, 0);
  }

  // 2. python-pptx Medium Style 2 GUID ({5C22544A-7EE6-4342-B048-85BDC9FD1C3A}) with empty tableStyles.xml,
  //    explicit cell fills, and bilingual CJK + English runs in the same cell sharing <a:latin> + <a:ea>
  {
    const zip = await JSZip.loadAsync(baseBytes);
    zip.file('ppt/tableStyles.xml', `<a:tblStyleLst xmlns:a="${ns.a}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);
    const doc = await readXml(zip, 'ppt/slides/slide1.xml');
    const tbl = descendant(doc, 'tbl')!, props = child(tbl, 'tblPr')!;
    props.setAttribute('firstRow', '1');
    props.setAttribute('bandRow', '1');
    const styleIdNode = doc.createElementNS(ns.a, 'a:tableStyleId');
    styleIdNode.textContent = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';
    props.appendChild(styleIdNode);

    // Split row 1 col 0 into two runs ("产品营收" + " (+7.7%)") with identical <a:rPr><a:latin/><a:ea/></a:rPr>
    // and remove explicit borders from tcPr so Medium Style 2 border fallback is exercised
    const cells = Array.from(tbl.getElementsByTagNameNS(ns.a, 'tc'));
    for (const tc of cells) {
      const cp = child(tc, 'tcPr')!;
      for (const side of ['lnL', 'lnR', 'lnT', 'lnB']) {
        const edge = child(cp, side);
        if (edge) cp.removeChild(edge);
      }
    }
    const bilingualParagraph = descendant(cells[2], 'p')!;
    const bilingualReplacement = parseXml(`<a:p xmlns:a="${ns.a}">
      <a:pPr algn="l"/>
      <a:r><a:rPr lang="zh-CN" sz="1600" b="0"><a:solidFill><a:srgbClr val="14213D"/></a:solidFill><a:latin typeface="Calibri"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>产品营收</a:t></a:r>
      <a:r><a:rPr lang="en-US" sz="1600" b="0"><a:solidFill><a:srgbClr val="14213D"/></a:solidFill><a:latin typeface="Calibri"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t> (+7.7%)</a:t></a:r>
    </a:p>`).documentElement;
    bilingualParagraph.parentNode!.replaceChild(doc.importNode(bilingualReplacement, true), bilingualParagraph);

    zip.file('ppt/slides/slide1.xml', serializeXml(doc));
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const imported = await importPptx(bytes, { deckId: 'explicit_tbl', sourceId: 'src_exp', title: 'Explicit Table' });
    assert.equal(imported.source.warnings.length, 0);
    const tableEl = imported.deck.slides[0].elements.find(e => e.type === 'table')!;
    assert.ok(tableEl);
    assert.equal(tableEl.table!.rows[1].cells[0].text, '产品营收 (+7.7%)');
    assert.equal(tableEl.table!.rows[1].cells[0].style?.fontFamily, 'Microsoft YaHei');

    // Edit cell value and verify preserved roundtrip keeps updated value and re-imports cleanly
    const targetCell = tableEl.table!.rows[1].cells[1];
    const edited = apply(imported.deck, [
      { type: 'setTableCell', slideId: imported.deck.slides[0].id, objectId: tableEl.id, cellId: targetCell.id, text: '$118,500' },
    ]);
    const saved = await exportPreservedPptx(edited, new Map(), bytes, imported.source);
    const reopened = await importPptx(saved, { deckId: 'reopen_tbl', sourceId: 'src_reopen', title: 'Reopened Table' });
    assert.equal(reopened.deck.slides[0].elements.find(e => e.type === 'table')!.table!.rows[1].cells[1].text, '$118,500');
  }

  // 3. Animated slide (<p:timing>) table pure cell text edit patches <a:tc> in-place, preserving timing, shape ID, formatting & untouched cells;
  //    structural/style table edits or cells with links/fields still enforce native timing/link restrictions.
  {
    const zip = await JSZip.loadAsync(baseBytes);
    const slideDoc = await readXml(zip, 'ppt/slides/slide1.xml');
    const gFrame = descendant(slideDoc, 'graphicFrame')!;
    const tblShapeId = descendant(gFrame, 'cNvPr')!.getAttribute('id')!;
    const timingXml = `<p:timing xmlns:p="${ns.p}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite"><p:childTnLst><p:set><p:cBhvr><p:cTn id="2" dur="1"/><p:tgtEl><p:spTgt spid="${tblShapeId}"/></p:tgtEl></p:cBhvr></p:set></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
    slideDoc.documentElement.appendChild(slideDoc.importNode(parseXml(timingXml).documentElement, true));
    zip.file('ppt/slides/slide1.xml', serializeXml(slideDoc));
    const animatedBytes = await zip.generateAsync({ type: 'nodebuffer' });

    const imported = await importPptx(animatedBytes, { deckId: 'anim_tbl', sourceId: 'anim_tbl_src', title: 'Animated Table' });
    const slide = imported.deck.slides[0];
    const tableEl = slide.elements.find(e => e.type === 'table')!;
    const cellToEdit = tableEl.table!.rows[2].cells[1];

    const editBatch = applyBatch(imported.deck, {
      idempotencyKey: 'anim_cell_text',
      ops: [{ type: 'setTableCell', slideId: slide.id, objectId: tableEl.id, cellId: cellToEdit.id, text: '$104,250\n(+8.4%)' }],
      readSet: dependenciesFor(imported.deck, [{ type: 'setTableCell', slideId: slide.id, objectId: tableEl.id, cellId: cellToEdit.id, text: '$104,250\n(+8.4%)' }]),
    });
    const savedBytes = await exportPreservedPptx(editBatch.deck, new Map(), animatedBytes, imported.source);
    const beforeSlide = await readXml(await JSZip.loadAsync(animatedBytes), 'ppt/slides/slide1.xml');
    const afterSlide = await readXml(await JSZip.loadAsync(savedBytes), 'ppt/slides/slide1.xml');

    // Slide animation, graphicFrame cNvPr id, and untouched cells remain exact
    assert.equal(serializeXml(descendant(afterSlide, 'timing')!), serializeXml(descendant(beforeSlide, 'timing')!));
    assert.equal(descendant(descendant(afterSlide, 'graphicFrame'), 'cNvPr')?.getAttribute('id'), tblShapeId);
    const beforeTcs = Array.from(beforeSlide.getElementsByTagNameNS(ns.a, 'tc'));
    const afterTcs = Array.from(afterSlide.getElementsByTagNameNS(ns.a, 'tc'));
    assert.equal(afterTcs.length, 6);
    for (let i = 0; i < 5; i++) {
      assert.equal(serializeXml(afterTcs[i]), serializeXml(beforeTcs[i]), `untouched cell ${i}`);
    }

    const reopened = await importPptx(savedBytes, { deckId: 'anim_tbl_reopen', sourceId: 'anim_tbl_src2', title: 'Reopened Animated Table' });
    const reopenedTbl = reopened.deck.slides[0].elements.find(e => e.type === 'table')!.table!;
    assert.equal(reopenedTbl.rows[2].cells[1].text, '$104,250\n(+8.4%)');
    assert.deepEqual(reopenedTbl.rows[2].cells[1].style, cellToEdit.style);

    // Undo restores exact original bytes
    const undone = applyBatch(editBatch.deck, { idempotencyKey: 'undo_anim_cell', ops: editBatch.inverse, readSet: editBatch.undoReadSet }, { restore: true }).deck;
    assert.equal((await exportPreservedPptx(undone, new Map(), animatedBytes, imported.source)).equals(animatedBytes), true);

    // Structural row deletion or cell style mutation on animated table still rejects (preserving hasTiming guarantees)
    const styleEdited = apply(imported.deck, [
      { type: 'setTableCell', slideId: slide.id, objectId: tableEl.id, cellId: cellToEdit.id, style: { ...cellToEdit.style, fill: '#FFCC00' } },
    ]);
    await assert.rejects(
      () => exportPreservedPptx(styleEdited, new Map(), animatedBytes, imported.source),
      (err: unknown) => err instanceof DocumentError && err.status === 422 && /动画/.test(JSON.stringify(err.details) + err.message),
    );

    // Animated table cell containing a dynamic <a:fld> rejects unsafe in-place overwrite
    const fldZip = await JSZip.loadAsync(animatedBytes);
    const fldDoc = await readXml(fldZip, 'ppt/slides/slide1.xml');
    const firstTcRun = descendant(fldDoc.getElementsByTagNameNS(ns.a, 'tc')[0], 'r')!;
    const fldNode = fldDoc.createElementNS(ns.a, 'a:fld');
    fldNode.setAttribute('id', '{11111111-2222-3333-4444-555555555555}');
    fldNode.setAttribute('type', 'datetime1');
    while (firstTcRun.firstChild) fldNode.appendChild(firstTcRun.firstChild);
    firstTcRun.parentNode!.replaceChild(fldNode, firstTcRun);
    fldZip.file('ppt/slides/slide1.xml', serializeXml(fldDoc));
    const fldBytes = await fldZip.generateAsync({ type: 'nodebuffer' });
    const fldImported = await importPptx(fldBytes, { deckId: 'anim_fld_tbl', sourceId: 'anim_fld_src', title: 'Animated Field Table' });
    const fldSlide = fldImported.deck.slides[0], fldTbl = fldSlide.elements.find(e => e.type === 'table')!;
    const fldEdited = apply(fldImported.deck, [
      { type: 'setTableCell', slideId: fldSlide.id, objectId: fldTbl.id, cellId: fldTbl.table!.rows[0].cells[0].id, text: 'Overwrite field' },
    ]);
    await assert.rejects(
      () => exportPreservedPptx(fldEdited, new Map(), fldBytes, fldImported.source),
      (err: unknown) => err instanceof DocumentError && err.status === 422,
    );
  }
});
