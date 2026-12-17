import type { RunStyle, TextParagraph } from '@suslide/document';
import { xmlChild as child, xmlChildren as children, xmlDescendant as descendant, xmlElements } from './officeXml.ts';

const mcNs = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const a14Ns = 'http://schemas.microsoft.com/office/drawing/2010/main';
const mathNs = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const pNs = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const aNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const rNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const supportedChoiceNamespaces = new Set([a14Ns, mathNs, pNs, aNs, rNs]);
const drawingShapeNames = new Set(['sp', 'txSp', 'grpSp', 'pic', 'cxnSp', 'graphicFrame']);

export const formulaReadOnlyPlaceholder = '[公式只读占位]';

export function isAlternateContent(node: globalThis.Element | null | undefined): boolean {
  return Boolean(node && node.localName === 'AlternateContent' && (!node.namespaceURI || node.namespaceURI === mcNs));
}

export function isOfficeMathNode(node: globalThis.Element | null | undefined): boolean {
  if (!node) return false;
  if (node.localName === 'oMathPara' || node.localName === 'oMath') return true;
  if (node.localName === 'm' && !child(node, 'mr')) {
    return node.namespaceURI === a14Ns
      || Boolean(child(node, 'oMathPara') || child(node, 'oMath'));
  }
  return false;
}

export function containsOfficeMath(node: globalThis.Element | null | undefined): boolean {
  if (!node) return false;
  if (isOfficeMathNode(node)) return true;
  for (const tag of ['oMath', 'oMathPara']) {
    if (node.getElementsByTagNameNS('*', tag).length > 0) return true;
  }
  return false;
}

function lookupPrefixNamespace(node: Element, prefix: string): string | undefined {
  let cur: Node | null = node;
  const attrName = `xmlns:${prefix}`;
  while (cur && cur.nodeType === 1) {
    const el = cur as Element;
    if (el.hasAttribute(attrName)) return el.getAttribute(attrName) || undefined;
    for (const attr of Array.from(el.attributes)) {
      if (attr.name === attrName) return attr.value || undefined;
    }
    cur = el.parentNode;
  }
  const lookedUp = typeof node.lookupNamespaceURI === 'function' ? node.lookupNamespaceURI(prefix) : null;
  return lookedUp || undefined;
}

export function hasNodeTransform(node: Element | null | undefined): boolean {
  if (!node) return false;
  const props = child(node, node.localName === 'grpSp' ? 'grpSpPr' : 'spPr');
  const xfrm = child(props, 'xfrm') ?? child(node, 'xfrm');
  if (!xfrm) return false;
  if (node.localName === 'grpSp') {
    const ext = child(xfrm, 'ext'), chExt = child(xfrm, 'chExt');
    const sx = Number(ext?.getAttribute('cx') ?? 0) / Number(chExt?.getAttribute('cx') ?? 1);
    const sy = Number(ext?.getAttribute('cy') ?? 0) / Number(chExt?.getAttribute('cy') ?? 1);
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) return false;
  }
  return true;
}

export type ResolvedAlternateContent = {
  nodes: Element[];
  emptyFallback?: boolean;
  missingTransform?: boolean;
  tooDeep?: boolean;
  name: string;
};

function branchName(ac: Element): string {
  return descendant(ac, 'cNvPr')?.getAttribute('name')?.slice(0, 80) || 'Office 兼容对象';
}

function choiceUnderstood(choice: Element): boolean {
  const raw = choice.getAttribute('Requires');
  if (raw === null) return false;
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return false;
  for (const token of tokens) {
    const uri = lookupPrefixNamespace(choice, token);
    if (!uri || !supportedChoiceNamespaces.has(uri)) return false;
  }
  return true;
}

function unwrapBranchChildren(
  branch: Element,
  depth: number,
  maxDepth: number,
): { nodes: Element[]; empty: boolean; tooDeep?: boolean; missingTransform?: boolean } {
  const rawChildren = xmlElements(branch).filter(e => e.localName !== 'extLst');
  if (!rawChildren.length) return { nodes: [], empty: true };
  const out: Element[] = [];
  let sawMissingTransform = false;
  for (const member of rawChildren) {
    if (isAlternateContent(member)) {
      const inner = resolveAlternateContent(member, maxDepth, depth + 1);
      if (inner.tooDeep) return { nodes: [], empty: false, tooDeep: true };
      if (inner.missingTransform) sawMissingTransform = true;
      out.push(...inner.nodes);
    } else {
      out.push(member);
    }
  }
  return { nodes: out, empty: out.length === 0 && !sawMissingTransform, missingTransform: sawMissingTransform };
}

export function resolveAlternateContent(
  ac: Element,
  maxDepth = 8,
  depth = 0,
): ResolvedAlternateContent {
  const name = branchName(ac);
  if (depth > maxDepth) return { nodes: [], tooDeep: true, missingTransform: true, name };

  const members = xmlElements(ac);
  const choices = members.filter(e => e.localName === 'Choice');
  const fallback = members.find(e => e.localName === 'Fallback');

  // 1. Check understood <mc:Choice> branches first (e.g. Requires="a14" carrying DrawingML shapes / OMML math).
  for (const choice of choices) {
    if (!choiceUnderstood(choice)) continue;
    const unwrapped = unwrapBranchChildren(choice, depth, maxDepth);
    if (unwrapped.tooDeep) return { nodes: [], tooDeep: true, missingTransform: true, name };
    if (
      unwrapped.nodes.length > 0 &&
      unwrapped.nodes.every(n => drawingShapeNames.has(n.localName) && hasNodeTransform(n))
    ) {
      return { nodes: unwrapped.nodes, name };
    }
  }

  // 2. Standard MCE fallback branch.
  if (fallback) {
    const unwrapped = unwrapBranchChildren(fallback, depth, maxDepth);
    if (unwrapped.tooDeep) return { nodes: [], tooDeep: true, missingTransform: true, name };
    if (unwrapped.empty) return { nodes: [], emptyFallback: true, name };
    if (unwrapped.nodes.length > 0 && unwrapped.nodes.every(hasNodeTransform)) {
      return { nodes: unwrapped.nodes, name };
    }
  }

  // 3. Safe recovery: if Fallback was omitted or lacked xfrm, pick the first Choice whose resolved shapes have valid xfrm.
  for (const choice of choices) {
    const unwrapped = unwrapBranchChildren(choice, depth, maxDepth);
    if (unwrapped.tooDeep) return { nodes: [], tooDeep: true, missingTransform: true, name };
    if (unwrapped.nodes.length > 0 && unwrapped.nodes.every(hasNodeTransform)) {
      return { nodes: unwrapped.nodes, name };
    }
  }

  // 4. No branch has a positionable drawing node.
  if (!choices.length && !fallback) return { nodes: [], emptyFallback: true, name };
  return { nodes: [], missingTransform: true, name };
}

/** Collect direct branch shape IDs inside an AlternateContent wrapper so connectors targeting any branch stay attached. */
export function alternateContentBranchIds(ac: Element): string[] {
  const ids: string[] = [];
  const walk = (node: Element, depth: number) => {
    if (depth > 8) return;
    for (const branch of xmlElements(node)) {
      if (branch.localName !== 'Choice' && branch.localName !== 'Fallback') continue;
      for (const item of xmlElements(branch)) {
        if (isAlternateContent(item)) walk(item, depth + 1);
        else {
          const id = child(xmlElements(item).find(e => e.localName.startsWith('nv')), 'cNvPr')?.getAttribute('id')
            ?? descendant(item, 'cNvPr')?.getAttribute('id');
          if (id && !ids.includes(id)) ids.push(id);
        }
      }
    }
  };
  walk(ac, 0);
  return ids;
}

/**
 * Return every single-shape branch node inside AlternateContent so pure translation
 * can move Choice and Fallback coordinates in lockstep.
 * Rejects multi-member branches, nested grpSp wrappers, or any non-empty branch lacking xfrm.
 */
export function alternateContentTransformTargets(ac: globalThis.Element): globalThis.Element[] | null {
  const targets: globalThis.Element[] = [];
  const walk = (node: globalThis.Element, depth: number): boolean => {
    if (depth > 8) return false;
    for (const branch of xmlElements(node)) {
      if (branch.localName !== 'Choice' && branch.localName !== 'Fallback') continue;
      const items = xmlElements(branch).filter(e => e.localName !== 'extLst');
      if (items.length > 1) return false;
      if (items.length === 0) continue;
      const item = items[0];
      if (isAlternateContent(item)) {
        if (!walk(item, depth + 1)) return false;
      } else {
        if (item.localName === 'grpSp' || !drawingShapeNames.has(item.localName) || !hasNodeTransform(item)) return false;
        targets.push(item);
      }
    }
    return true;
  };
  return walk(ac, 0) && targets.length > 0 ? targets : null;
}

export function hasSingleShapeAlternateBranches(ac: globalThis.Element): boolean {
  return alternateContentTransformTargets(ac) !== null;
}

function mathVal(node: Element | undefined): string | undefined {
  if (!node) return undefined;
  if (node.hasAttribute('m:val')) return node.getAttribute('m:val') ?? undefined;
  if (node.hasAttribute('val')) return node.getAttribute('val') ?? undefined;
  for (const attr of Array.from(node.attributes)) {
    if (attr.localName === 'val') return attr.value;
  }
  return undefined;
}

function isMathTruthy(node: Element | undefined): boolean {
  if (!node) return false;
  const val = mathVal(node);
  if (val === undefined) return true;
  return !['0', 'off', 'false'].includes(val.toLowerCase());
}

/** Normalize Unicode Mathematical Alphanumeric Symbols (U+1D400..U+1D7FF) to BMP glyphs supported by standard UI fonts. */
function normalizeMathCodePoint(cp: number): { char: string; bold?: boolean; italic?: boolean } | null {
  // Bold A-Z, a-z
  if (cp >= 0x1D400 && cp <= 0x1D419) return { char: String.fromCodePoint(0x41 + (cp - 0x1D400)), bold: true };
  if (cp >= 0x1D41A && cp <= 0x1D433) return { char: String.fromCodePoint(0x61 + (cp - 0x1D41A)), bold: true };
  // Italic A-Z, a-z (h is U+210E, 0x1D455 unassigned)
  if (cp >= 0x1D434 && cp <= 0x1D44D) return { char: String.fromCodePoint(0x41 + (cp - 0x1D434)), italic: true };
  if (cp >= 0x1D44E && cp <= 0x1D467) return { char: String.fromCodePoint(0x61 + (cp - 0x1D44E)), italic: true };
  // Bold Italic A-Z, a-z
  if (cp >= 0x1D468 && cp <= 0x1D481) return { char: String.fromCodePoint(0x41 + (cp - 0x1D468)), bold: true, italic: true };
  if (cp >= 0x1D482 && cp <= 0x1D49B) return { char: String.fromCodePoint(0x61 + (cp - 0x1D482)), bold: true, italic: true };
  // Sans-serif / Monospace / Script / Fraktur / Double-struck Latin digits & letters
  for (const [base, bold, italic] of [
    [0x1D49C, false, false], [0x1D4D0, true, false], [0x1D504, false, false], [0x1D538, false, false],
    [0x1D56C, true, false], [0x1D5A0, false, false], [0x1D5D4, true, false], [0x1D608, false, true],
    [0x1D63C, true, true], [0x1D670, false, false],
  ] as const) {
    if (cp >= base && cp <= base + 25) return { char: String.fromCodePoint(0x41 + (cp - base)), ...(bold ? { bold } : {}), ...(italic ? { italic } : {}) };
    if (cp >= base + 26 && cp <= base + 51) return { char: String.fromCodePoint(0x61 + (cp - base - 26)), ...(bold ? { bold } : {}), ...(italic ? { italic } : {}) };
  }
  // Mathematical Greek blocks (Bold 1D6A8, Italic 1D6E2, Bold-Italic 1D71C, Sans-Bold 1D756, Sans-Bold-Italic 1D790)
  const greekUpper = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΘΣΤΥΦΧΨΩ∇';
  const greekLower = 'αβγδεζηθικλμνξοπρςστυφχψω∂ϵϑϰϕϱϖ';
  for (const [base, bold, italic] of [
    [0x1D6A8, true, false], [0x1D6E2, false, true], [0x1D71C, true, true], [0x1D756, true, false], [0x1D790, true, true],
  ] as const) {
    if (cp >= base && cp < base + 26) return { char: greekUpper[cp - base], ...(bold ? { bold } : {}), ...(italic ? { italic } : {}) };
    if (cp >= base + 26 && cp < base + 58) return { char: greekLower[cp - base - 26], ...(bold ? { bold } : {}), ...(italic ? { italic } : {}) };
  }
  // Mathematical digits (Bold, Double-struck, Sans, Sans-Bold, Monospace: 5 blocks of 10 from 1D7CE..1D7FF)
  if (cp >= 0x1D7CE && cp <= 0x1D7FF) {
    const offset = cp - 0x1D7CE;
    const bold = offset < 10 || (offset >= 30 && offset < 40);
    return { char: String.fromCodePoint(0x30 + (offset % 10)), ...(bold ? { bold } : {}) };
  }
  if (cp === 0x210E) return { char: 'h', italic: true };
  return null;
}

function sanitizeMathText(raw: string): { text: string; bold?: boolean; italic?: boolean } {
  let out = '';
  let sawBold = false;
  let sawItalic = false;
  let count = 0;
  for (const ch of raw) {
    const cp = ch.codePointAt(0)!;
    // Strip invisible math operators & zero-width spaces that render as missing glyphs in SVG/PDF fonts
    if ((cp >= 0x2061 && cp <= 0x2064) || cp === 0x200B || cp === 0xFEFF) continue;
    const mapped = cp >= 0x1D400 || cp === 0x210E ? normalizeMathCodePoint(cp) : null;
    if (mapped) {
      out += mapped.char;
      if (mapped.bold) sawBold = true;
      if (mapped.italic) sawItalic = true;
      count++;
    } else {
      out += ch;
      if (!/\s/.test(ch)) count++;
    }
  }
  return {
    text: out.replace(/[\r\n\v]+/g, ' '),
    ...(count > 0 && sawBold ? { bold: true } : {}),
    ...(count > 0 && sawItalic ? { italic: true } : {}),
  };
}

type MathRun = { text: string; style: RunStyle; standaloneOp?: boolean };

const relationOperators = new Set(['=', '≠', '≈', '≅', '≡', '≤', '≥', '<', '>', '≪', '≫', '→', '←', '↔', '⇒', '⇐', '⇔', '↦', '∈', '∉', '⊂', '⊆', '⊃', '⊇', '∝', '∼']);
const binaryArithmeticOperators = new Set(['+', '-', '−', '±', '∓', '·', '⋅', '×', '÷', '⊕', '⊗']);
const accentCombiningMap: Record<string, string> = {
  '^': '\u0302', '\u02C6': '\u0302', '\u0302': '\u0302',
  '~': '\u0303', '\u02DC': '\u0303', '\u0303': '\u0303',
  '-': '\u0304', '¯': '\u0304', '\u203E': '\u0304', '\u0304': '\u0304', '\u0305': '\u0304',
  '.': '\u0307', '˙': '\u0307', '\u0307': '\u0307',
  '¨': '\u0308', '\u0308': '\u0308',
  '→': '\u20D7', '⇀': '\u20D7', '\u20D7': '\u20D7', '\u20D6': '\u20D7',
};

function runsText(runs: MathRun[]): string {
  return runs.map(r => r.text).join('');
}

function hasBalancedOuterParens(text: string): boolean {
  const s = text.trim();
  if (s.length < 2) return false;
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const close = pairs[s[0]];
  if (!close || s.at(-1) !== close) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (pairs[s[i]]) depth++;
    else if (s[i] === ')' || s[i] === ']' || s[i] === '}') {
      depth--;
      if (depth === 0 && i < s.length - 1) return false;
    }
  }
  return depth === 0;
}

function needsFractionParens(runs: MathRun[], isDenominator: boolean): boolean {
  const text = runsText(runs).trim();
  if (!text || hasBalancedOuterParens(text)) return false;
  if (/^[+-−]?[\d,._]+%?$/.test(text)) return false;
  // Single variable / word / radical optionally followed by subscript/superscript runs
  const nonScriptText = runs.filter(r => !r.style.baseline).map(r => r.text).join('').trim();
  if (/^(?:[√∛∜])?[A-Za-z\u0370-\u03FF\d_]+$/.test(nonScriptText)) return false;
  if (/[+\-−=≠≈≤≥,;\/\s]/.test(nonScriptText)) return true;
  if (isDenominator && /[·⋅×÷*]/.test(nonScriptText)) return true;
  return false;
}

function needsRadicalParens(runs: MathRun[]): boolean {
  const text = runsText(runs).trim();
  if (!text || hasBalancedOuterParens(text)) return false;
  if (/^[\d.]+$/.test(text)) return false;
  const nonScriptText = runs.filter(r => !r.style.baseline).map(r => r.text).join('').trim();
  if (/^[A-Za-z\u0370-\u03FF\d_]{1,4}$/.test(nonScriptText)) return false;
  return true;
}

function formatSpacing(runs: MathRun[], scriptDepth: number): MathRun[] {
  if (scriptDepth > 0 || runs.length <= 1) return runs;
  const result: MathRun[] = [];
  for (let i = 0; i < runs.length; i++) {
    const current = { ...runs[i], style: { ...runs[i].style } };
    const trimmed = current.text.trim();
    const prev = result.at(-1);
    const next = runs[i + 1];
    const prevText = prev?.text ?? '';
    const nextText = next?.text ?? '';
    const isScript = Boolean(current.style.baseline);
    const prevIsOpen = !prev || (!prev.style.baseline && /[\s(\[{|√∛∜]$/.test(prevText));
    const prevIsOperator = Boolean(prev && !prev.style.baseline && (relationOperators.has(prev.text.trim()) || binaryArithmeticOperators.has(prev.text.trim()) || /[,;:]$/.test(prev.text.trim())));

    if (!isScript && current.standaloneOp) {
      if (( trimmed === ',' || trimmed === ';') && !/\s$/.test(current.text) && next && !/^\s/.test(nextText)) {
        current.text = current.text + ' ';
      } else if (relationOperators.has(trimmed)) {
        if (prev && !/\s$/.test(prevText) && !/^\s/.test(current.text)) current.text = ' ' + current.text;
        if (next && !/\s$/.test(current.text) && !/^\s/.test(nextText)) current.text = current.text + ' ';
      } else if (binaryArithmeticOperators.has(trimmed) && !prevIsOpen && !prevIsOperator && next && !next.style.baseline) {
        if (!/\s$/.test(prevText) && !/^\s/.test(current.text)) current.text = ' ' + current.text;
        if (!/\s$/.test(current.text) && !/^\s/.test(nextText)) current.text = current.text + ' ';
      }
    }
    result.push(current);
  }
  return result;
}

function mergeAdjacentRuns(runs: MathRun[]): TextParagraph['runs'] {
  const out: TextParagraph['runs'] = [];
  for (const item of runs) {
    if (!item.text) continue;
    const style = { ...item.style };
    if (!style.baseline) delete style.baseline;
    const prev = out.at(-1);
    const same = prev
      && prev.style?.fontFamily === style.fontFamily
      && prev.style?.fontSizePt === style.fontSizePt
      && prev.style?.bold === style.bold
      && prev.style?.italic === style.italic
      && prev.style?.underline === style.underline
      && prev.style?.color === style.color
      && prev.style?.baseline === style.baseline;
    if (same) prev.text += item.text;
    else out.push({ text: item.text, style });
  }
  return out;
}

const ignoredPropertyTags = new Set([
  'oMathParaPr', 'argPr', 'ctrlPr', 'rPr', 'fPr', 'dPr', 'radPr', 'naryPr', 'sPrePr', 'sSubPr', 'sSupPr',
  'sSubSupPr', 'funcPr', 'limLowPr', 'limUppPr', 'mPr', 'mrPr', 'eqArrPr', 'boxPr', 'borderBoxPr',
  'phantPr', 'accPr', 'barPr', 'groupChrPr', 'brk', 'aln', 'alnScr',
]);

export type ParsedOfficeMath = {
  lines: TextParagraph['runs'][];
  align?: 'left' | 'center' | 'right';
  hasUnsupportedPlaceholder: boolean;
};

export function parseOfficeMathRuns(
  mathRoot: Element,
  baseStyle: (text?: string) => RunStyle,
  applyFont: (target: RunStyle, node: Element | undefined, text?: string) => RunStyle,
): ParsedOfficeMath {
  let hasUnsupportedPlaceholder = false;
  let detectedAlign: 'left' | 'center' | 'right' | undefined;

  function ctrlStyle(ownerPr: Element | undefined, text = ''): RunStyle {
    const ctrl = child(ownerPr, 'ctrlPr');
    const aRPr = child(ctrl, 'rPr') ?? xmlElements(ownerPr).find(e => e.namespaceURI === aNs && e.localName === 'rPr');
    return applyFont(baseStyle(text), aRPr, text);
  }

  function makeToken(text: string, style: RunStyle, scriptBaseline?: number, standaloneOp = false): MathRun {
    const next: RunStyle = { ...style };
    if (scriptBaseline) next.baseline = scriptBaseline;
    return { text, style: next, ...(standaloneOp ? { standaloneOp: true } : {}) };
  }

  function applyScript(runs: MathRun[], baseline: 30000 | -25000, prefix: '^' | '_', scriptDepth: number, fallbackStyle: RunStyle): MathRun[] {
    if (!runs.length) return [];
    if (scriptDepth === 0) {
      return runs.map(r => ({ ...r, style: { ...r.style, baseline } }));
    }
    const innerText = runsText(runs).trim();
    const needsBraces = innerText.length > 1;
    return [
      makeToken(needsBraces ? `${prefix}{` : prefix, fallbackStyle, runs[0].style.baseline),
      ...runs,
      ...(needsBraces ? [makeToken('}', fallbackStyle, runs[0].style.baseline)] : []),
    ];
  }

  function evalChildren(container: Element | undefined, scriptDepth: number, depth: number): MathRun[] {
    if (!container || depth > 24) {
      if (depth > 24) {
        hasUnsupportedPlaceholder = true;
        return [makeToken(formulaReadOnlyPlaceholder, baseStyle(formulaReadOnlyPlaceholder))];
      }
      return [];
    }
    const runs: MathRun[] = [];
    for (const el of xmlElements(container)) {
      if (ignoredPropertyTags.has(el.localName)) continue;
      runs.push(...evalNode(el, scriptDepth, depth + 1));
    }
    return formatSpacing(runs, scriptDepth);
  }

  function evalNode(el: Element, scriptDepth: number, depth: number): MathRun[] {
    if (depth > 24) {
      hasUnsupportedPlaceholder = true;
      return [makeToken(formulaReadOnlyPlaceholder, baseStyle(formulaReadOnlyPlaceholder))];
    }
    const tag = el.localName;
    if (ignoredPropertyTags.has(tag)) return [];

    if (tag === 'r') {
      const rawText = children(el, 't').map(t => t.textContent ?? '').join('') || (el.namespaceURI === aNs ? child(el, 't')?.textContent ?? '' : '');
      const cleaned = sanitizeMathText(rawText);
      if (!cleaned.text) return [];
      const aRPr = xmlElements(el).find(c => c.localName === 'rPr' && (c.namespaceURI === aNs || !child(c, 'sty') && !child(c, 'nor')));
      const mRPr = xmlElements(el).find(c => c.localName === 'rPr' && c !== aRPr);
      let style = applyFont(baseStyle(cleaned.text), aRPr, cleaned.text);
      if (cleaned.bold) style = { ...style, bold: true };
      if (cleaned.italic) style = { ...style, italic: true };
      const styVal = mathVal(child(mRPr, 'sty'));
      if (styVal === 'b') style = { ...style, bold: true, italic: false };
      else if (styVal === 'bi') style = { ...style, bold: true, italic: true };
      else if (styVal === 'i') style = { ...style, italic: true };
      else if (styVal === 'p' || isMathTruthy(child(mRPr, 'nor'))) {
        if (!aRPr?.hasAttribute('i')) style = { ...style, italic: false };
      }
      const trimmed = cleaned.text.trim();
      const standaloneOp = trimmed.length > 0 && (
        trimmed === ',' || trimmed === ';'
        || relationOperators.has(trimmed)
        || binaryArithmeticOperators.has(trimmed)
      );
      return [makeToken(cleaned.text, style, undefined, standaloneOp)];
    }

    if (tag === 't') {
      const cleaned = sanitizeMathText(el.textContent ?? '');
      return cleaned.text ? [makeToken(cleaned.text, baseStyle(cleaned.text))] : [];
    }

    if (tag === 'oMath' || tag === 'e' || tag === 'num' || tag === 'den' || tag === 'fName' || tag === 'sub' || tag === 'sup' || tag === 'deg' || tag === 'lim') {
      return evalChildren(el, scriptDepth, depth);
    }

    if (tag === 'box' || tag === 'borderBox') {
      return evalChildren(child(el, 'e') ?? el, scriptDepth, depth);
    }

    if (tag === 'phant') {
      const showNode = child(child(el, 'phantPr'), 'show');
      if (showNode && !isMathTruthy(showNode)) return [];
      return evalChildren(child(el, 'e'), scriptDepth, depth);
    }

    if (tag === 'f') {
      const fPr = child(el, 'fPr');
      const kind = mathVal(child(fPr, 'type')) ?? 'bar';
      const opStyle = ctrlStyle(fPr, '/');
      const numRuns = evalChildren(child(el, 'num'), scriptDepth, depth);
      const denRuns = evalChildren(child(el, 'den'), scriptDepth, depth);
      const firstStyle = numRuns[0]?.style ?? denRuns[0]?.style ?? opStyle;
      if (kind === 'noBar') {
        return [
          makeToken('(', firstStyle),
          ...numRuns,
          makeToken(', ', firstStyle),
          ...denRuns,
          makeToken(')', firstStyle),
        ];
      }
      const wrapNum = needsFractionParens(numRuns, false);
      const wrapDen = needsFractionParens(denRuns, true);
      const slash = scriptDepth > 0 ? '/' : ' / ';
      return [
        ...(wrapNum ? [makeToken('(', firstStyle)] : []),
        ...numRuns,
        ...(wrapNum ? [makeToken(')', firstStyle)] : []),
        makeToken(slash, firstStyle),
        ...(wrapDen ? [makeToken('(', firstStyle)] : []),
        ...denRuns,
        ...(wrapDen ? [makeToken(')', firstStyle)] : []),
      ];
    }

    if (tag === 'd') {
      const dPr = child(el, 'dPr');
      const begNode = child(dPr, 'begChr'), endNode = child(dPr, 'endChr'), sepNode = child(dPr, 'sepChr');
      const beg = begNode ? (mathVal(begNode) ?? '') : '(';
      const end = endNode ? (mathVal(endNode) ?? '') : ')';
      const items = children(el, 'e');
      const rawSep = sepNode ? (mathVal(sepNode) ?? '') : '|';
      const sep = items.length > 1 && rawSep === '' ? ', ' : rawSep;
      const innerGroups = items.map(item => evalChildren(item, scriptDepth, depth));
      const delimStyle = innerGroups.flat()[0]?.style ?? ctrlStyle(dPr, beg || end || '(');
      const out: MathRun[] = [];
      if (beg) out.push(makeToken(beg, delimStyle));
      innerGroups.forEach((group, idx) => {
        if (idx > 0 && sep) out.push(makeToken(sep === '|' ? ' | ' : sep, delimStyle));
        out.push(...group);
      });
      if (end) out.push(makeToken(end, delimStyle));
      return out;
    }

    if (tag === 'sSup') {
      const baseRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const supRuns = evalChildren(child(el, 'sup'), scriptDepth + 1, depth);
      const fallback = baseRuns.at(-1)?.style ?? supRuns[0]?.style ?? ctrlStyle(child(el, 'sSupPr'));
      return [...baseRuns, ...applyScript(supRuns, 30000, '^', scriptDepth, fallback)];
    }

    if (tag === 'sSub') {
      const baseRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const subRuns = evalChildren(child(el, 'sub'), scriptDepth + 1, depth);
      const fallback = baseRuns.at(-1)?.style ?? subRuns[0]?.style ?? ctrlStyle(child(el, 'sSubPr'));
      return [...baseRuns, ...applyScript(subRuns, -25000, '_', scriptDepth, fallback)];
    }

    if (tag === 'sSubSup') {
      const baseRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const subRuns = evalChildren(child(el, 'sub'), scriptDepth + 1, depth);
      const supRuns = evalChildren(child(el, 'sup'), scriptDepth + 1, depth);
      const fallback = baseRuns.at(-1)?.style ?? subRuns[0]?.style ?? supRuns[0]?.style ?? ctrlStyle(child(el, 'sSubSupPr'));
      return [
        ...baseRuns,
        ...applyScript(subRuns, -25000, '_', scriptDepth, fallback),
        ...applyScript(supRuns, 30000, '^', scriptDepth, fallback),
      ];
    }

    if (tag === 'sPre') {
      const subRuns = evalChildren(child(el, 'sub'), scriptDepth + 1, depth);
      const supRuns = evalChildren(child(el, 'sup'), scriptDepth + 1, depth);
      const baseRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const fallback = baseRuns[0]?.style ?? subRuns[0]?.style ?? supRuns[0]?.style ?? ctrlStyle(child(el, 'sPrePr'));
      return [
        ...applyScript(subRuns, -25000, '_', scriptDepth, fallback),
        ...applyScript(supRuns, 30000, '^', scriptDepth, fallback),
        ...baseRuns,
      ];
    }

    if (tag === 'rad') {
      const radPr = child(el, 'radPr');
      const hideDeg = isMathTruthy(child(radPr, 'degHide'));
      const degRuns = hideDeg ? [] : evalChildren(child(el, 'deg'), scriptDepth + 1, depth);
      const bodyRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const style = bodyRuns[0]?.style ?? ctrlStyle(radPr, '√');
      const degText = runsText(degRuns).trim();
      const prefix: MathRun[] = [];
      if (!degText || degText === '2') prefix.push(makeToken('√', style));
      else if (degText === '3') prefix.push(makeToken('∛', style));
      else if (degText === '4') prefix.push(makeToken('∜', style));
      else {
        prefix.push(...applyScript(degRuns, 30000, '^', scriptDepth, style), makeToken('√', style));
      }
      const wrap = needsRadicalParens(bodyRuns);
      return [
        ...prefix,
        ...(wrap ? [makeToken('(', style)] : []),
        ...bodyRuns,
        ...(wrap ? [makeToken(')', style)] : []),
      ];
    }

    if (tag === 'func') {
      const nameRuns = evalChildren(child(el, 'fName'), scriptDepth, depth);
      const argRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const nameText = runsText(nameRuns);
      const argText = runsText(argRuns);
      const style = nameRuns.at(-1)?.style ?? argRuns[0]?.style ?? ctrlStyle(child(el, 'funcPr'));
      const needsSpace = Boolean(nameText && argText && !/\s$/.test(nameText) && !/^[\s(\[{|]/.test(argText) && !argRuns[0]?.style.baseline);
      return [...nameRuns, ...(needsSpace ? [makeToken(' ', style)] : []), ...argRuns];
    }

    if (tag === 'nary') {
      const naryPr = child(el, 'naryPr');
      const symbol = mathVal(child(naryPr, 'chr')) || '∑';
      const hideSub = isMathTruthy(child(naryPr, 'subHide'));
      const hideSup = isMathTruthy(child(naryPr, 'supHide'));
      const subRuns = hideSub ? [] : evalChildren(child(el, 'sub'), scriptDepth + 1, depth);
      const supRuns = hideSup ? [] : evalChildren(child(el, 'sup'), scriptDepth + 1, depth);
      const bodyRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const style = bodyRuns[0]?.style ?? ctrlStyle(naryPr, symbol);
      const spaceNeeded = bodyRuns.length > 0 && !/^\s/.test(runsText(bodyRuns));
      return [
        makeToken(symbol, style),
        ...applyScript(subRuns, -25000, '_', scriptDepth, style),
        ...applyScript(supRuns, 30000, '^', scriptDepth, style),
        ...(spaceNeeded ? [makeToken(' ', style)] : []),
        ...bodyRuns,
      ];
    }

    if (tag === 'limLow') {
      const baseRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const limRuns = evalChildren(child(el, 'lim'), scriptDepth + 1, depth);
      const style = baseRuns.at(-1)?.style ?? limRuns[0]?.style ?? ctrlStyle(child(el, 'limLowPr'));
      return [...baseRuns, ...applyScript(limRuns, -25000, '_', scriptDepth, style)];
    }

    if (tag === 'limUpp') {
      const baseRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const limRuns = evalChildren(child(el, 'lim'), scriptDepth + 1, depth);
      const style = baseRuns.at(-1)?.style ?? limRuns[0]?.style ?? ctrlStyle(child(el, 'limUppPr'));
      return [...baseRuns, ...applyScript(limRuns, 30000, '^', scriptDepth, style)];
    }

    if (tag === 'acc') {
      const accPr = child(el, 'accPr');
      const rawChr = mathVal(child(accPr, 'chr')) ?? '\u0302';
      const combining = accentCombiningMap[rawChr] ?? (rawChr.codePointAt(0)! >= 0x0300 && rawChr.codePointAt(0)! <= 0x036F ? rawChr : undefined);
      const bodyRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const text = runsText(bodyRuns).trim();
      const style = bodyRuns[0]?.style ?? ctrlStyle(accPr);
      if (combining && [...text].length === 1 && bodyRuns.length === 1) {
        return [{ ...bodyRuns[0], text: bodyRuns[0].text + combining }];
      }
      const label = combining === '\u0304' ? 'bar' : combining === '\u0303' ? 'tilde' : combining === '\u20D7' ? 'vec' : combining === '\u0307' ? 'dot' : combining === '\u0308' ? 'ddot' : 'hat';
      return [makeToken(`${label}(`, style), ...bodyRuns, makeToken(')', style)];
    }

    if (tag === 'bar') {
      const barPr = child(el, 'barPr');
      const pos = mathVal(child(barPr, 'pos')) ?? 'top';
      const bodyRuns = evalChildren(child(el, 'e'), scriptDepth, depth);
      const text = runsText(bodyRuns).trim();
      const style = bodyRuns[0]?.style ?? ctrlStyle(barPr);
      if (pos === 'bot') {
        return bodyRuns.map(r => ({ ...r, style: { ...r.style, underline: true } }));
      }
      if ([...text].length === 1 && bodyRuns.length === 1) {
        return [{ ...bodyRuns[0], text: bodyRuns[0].text + '\u0304' }];
      }
      return [makeToken('bar(', style), ...bodyRuns, makeToken(')', style)];
    }

    if (tag === 'groupChr') {
      return evalChildren(child(el, 'e'), scriptDepth, depth);
    }

    if (tag === 'm') {
      if (isOfficeMathNode(el)) {
        // Nested <a14:m> wrapper
        const inner = children(el, 'oMath');
        return inner.flatMap(n => evalNode(n, scriptDepth, depth));
      }
      // Matrix <m:m> -> <m:mr> -> <m:e>
      const mPr = child(el, 'mPr');
      const rows = children(el, 'mr');
      const style = ctrlStyle(mPr, '[');
      const out: MathRun[] = [makeToken('[', style)];
      rows.forEach((row, rIdx) => {
        if (rIdx > 0) out.push(makeToken('; ', style));
        const cells = children(row, 'e');
        cells.forEach((cell, cIdx) => {
          if (cIdx > 0) out.push(makeToken(', ', style));
          out.push(...evalChildren(cell, scriptDepth, depth));
        });
      });
      out.push(makeToken(']', out[1]?.style ?? style));
      return out;
    }

    if (tag === 'eqArr') {
      const items = children(el, 'e');
      const style = ctrlStyle(child(el, 'eqArrPr'), ';');
      const out: MathRun[] = [];
      items.forEach((item, idx) => {
        if (idx > 0) out.push(makeToken('; ', style));
        out.push(...evalChildren(item, scriptDepth, depth));
      });
      return out;
    }

    // Unrecognized OMML construct: emit clear read-only placeholder rather than silently losing or misrendering math.
    hasUnsupportedPlaceholder = true;
    return [makeToken(formulaReadOnlyPlaceholder, baseStyle(formulaReadOnlyPlaceholder))];
  }

  const rawLines: MathRun[][] = [];
  function collectRoot(node: Element) {
    if (node.localName === 'm' && node.namespaceURI !== mathNs) {
      const childrenNodes = xmlElements(node);
      if (!childrenNodes.length) {
        hasUnsupportedPlaceholder = true;
        rawLines.push([makeToken(formulaReadOnlyPlaceholder, baseStyle(formulaReadOnlyPlaceholder))]);
        return;
      }
      for (const c of childrenNodes) collectRoot(c);
      return;
    }
    if (node.localName === 'oMathPara') {
      const jc = mathVal(child(child(node, 'oMathParaPr'), 'jc'));
      if (jc === 'center' || jc === 'centerGroup') detectedAlign ??= 'center';
      else if (jc === 'right') detectedAlign ??= 'right';
      else if (jc === 'left') detectedAlign ??= 'left';
      const maths = children(node, 'oMath');
      if (!maths.length) {
        if (xmlElements(node).some(e => e.localName !== 'oMathParaPr')) {
          hasUnsupportedPlaceholder = true;
          rawLines.push([makeToken(formulaReadOnlyPlaceholder, baseStyle(formulaReadOnlyPlaceholder))]);
        }
        return;
      }
      for (const m of maths) collectRoot(m);
      return;
    }
    if (node.localName === 'oMath') {
      const direct = xmlElements(node).filter(e => !ignoredPropertyTags.has(e.localName));
      // Top-level eqArr inside oMath expands into distinct visual lines
      if (direct.length === 1 && direct[0].localName === 'eqArr') {
        const entries = children(direct[0], 'e');
        if (entries.length > 0) {
          for (const entry of entries) rawLines.push(evalChildren(entry, 0, 1));
          return;
        }
      }
      const evaluated = evalChildren(node, 0, 1);
      if (!evaluated.length && direct.length > 0) {
        hasUnsupportedPlaceholder = true;
        rawLines.push([makeToken(formulaReadOnlyPlaceholder, baseStyle(formulaReadOnlyPlaceholder))]);
      } else {
        rawLines.push(evaluated);
      }
      return;
    }
    hasUnsupportedPlaceholder = true;
    rawLines.push([makeToken(formulaReadOnlyPlaceholder, baseStyle(formulaReadOnlyPlaceholder))]);
  }

  collectRoot(mathRoot);

  const lines = rawLines.map(mergeAdjacentRuns).filter(line => line.length > 0);
  if (!lines.length && xmlElements(mathRoot).length > 0) {
    hasUnsupportedPlaceholder = true;
    lines.push([{ text: formulaReadOnlyPlaceholder, style: baseStyle(formulaReadOnlyPlaceholder) }]);
  }
  return { lines, align: detectedAlign, hasUnsupportedPlaceholder };
}
