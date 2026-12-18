import path from 'node:path';
import type JSZip from 'jszip';
import { defaultTheme, DocumentError, type Theme } from '@suslide/document';
import { ns, readXml, relationshipPath, relationships, resolvePart, serializeXml } from './archive.ts';
import { xmlChild as child, xmlElements, xmlDescendant as descendant } from './officeXml.ts';

// Only edit those roles represented by the editor. Keep auxiliary swatches,
// effects, alternate schemes and script-specific fallback fonts from Office.
const palette = { dk1: 'heading', dk2: 'text', lt1: 'background', accent1: 'accent', accent2: 'softAccent' } as const;
const families = { majorFont: 'heading', minorFont: 'body' } as const;

function unsupported(message: string): never {
  throw new DocumentError(422, 'PPTX_PRESERVATION_UNSUPPORTED', message, [{message}]);
}

function patchTheme(doc: Document, theme: Theme) {
  const root = doc.documentElement, elements = child(root,'themeElements');
  const colors = child(elements,'clrScheme'), fonts = child(elements,'fontScheme');
  if (root.namespaceURI !== ns.a || root.localName !== 'theme' || !colors || !fonts) {
    unsupported('原稿母版主题结构不完整，请使用标准导出');
  }
  for (const group of [root, colors, fonts]) group.setAttribute('name', theme.name);
  for (const [slot, role] of Object.entries(palette)) {
    const target = child(colors, slot);
    if (!target || xmlElements(target).length !== 1) unsupported('原稿主题配色槽缺失或有歧义，请使用标准导出');
    const value = doc.createElementNS(ns.a,'a:srgbClr');
    value.setAttribute('val',theme.colors[role].slice(1));
    target.replaceChild(value,xmlElements(target)[0]);
  }
  for (const [kind,role] of Object.entries(families)) {
    const group = child(fonts,kind);
    if (!group || !child(group,'latin') || !child(group,'ea')) unsupported('原稿主题字体不完整，请使用标准导出');
    const face = theme.fonts[role] === 'Noto Sans CJK SC' ? 'Noto Sans SC' : theme.fonts[role];
    for (const font of xmlElements(group)) {
      if (['latin','ea','cs'].includes(font.localName) || (font.localName === 'font' && font.getAttribute('script') === 'Hans')) {
        font.setAttribute('typeface',face);
      }
    }
  }
}

/** Discover slide master themes by OPC relationships, never theme filenames. */
async function masterThemeParts(zip: JSZip, presentation: string) {
  const rels = await relationships(zip,presentation);
  const doc = await readXml(zip,presentation);
  const masters = xmlElements(descendant(doc,'sldMasterIdLst')).filter(m => m.localName === 'sldMasterId').map(m => {
    const ref = rels.find(r => r.id === m.getAttributeNS(ns.r,'id') && !r.external && r.type.endsWith('/slideMaster'));
    if (!ref) unsupported('原稿缺少母版关系，请使用标准导出');
    return resolvePart(presentation,ref.target);
  });
  const affected = new Set<string>();
  for (const master of masters) {
    const links = (await relationships(zip,master)).filter(r => r.type.endsWith('/theme'));
    if (links.length !== 1 || links[0].external) unsupported('幻灯片母版缺少唯一内部主题，请使用标准导出');
    affected.add(resolvePart(master,links[0].target));
  }
  if (!affected.size) unsupported('找不到可回写的幻灯片母版主题，请使用标准导出');

  return { rels, masters, affected };
}

export async function nativeThemeIssue(zip: JSZip, presentation: string): Promise<string | undefined> {
  const types = xmlElements((await readXml(zip,'[Content_Types].xml')).documentElement);
  if (types.some(type => type.getAttribute('ContentType')?.toLowerCase().endsWith('.themeoverride+xml'))) {
    return '原稿含局部主题覆盖，修改整稿主题请使用标准导出';
  }
  try {
    const { affected } = await masterThemeParts(zip,presentation);
    // Preflight clones are never written back to the source package.
    for (const part of affected) patchTheme(await readXml(zip,part),defaultTheme);
  } catch (error) {
    if (error instanceof DocumentError) return error.message;
    throw error;
  }
}

export async function patchMasterThemes(zip: JSZip, presentation: string, theme: Theme) {
  const { rels, masters, affected } = await masterThemeParts(zip,presentation);
  // A notes or handout master can share a theme with the main slides. Fork
  // the presentation's copy and keep these unrelated consumers byte-identical.
  const shared = new Set<string>();
  for (const rel of rels.filter(r => !r.external && /\/(notesMaster|handoutMaster)$/.test(r.type))) {
    const master = resolvePart(presentation, rel.target);
    for (const t of await relationships(zip, master)) {
      if (!t.external && t.type.endsWith('/theme')) shared.add(resolvePart(master,t.target));
    }
  }
  const types = await readXml(zip,'[Content_Types].xml');
  const forks = new Map<string,string>();
  for (const part of affected) {
    const doc = await readXml(zip,part);
    patchTheme(doc,theme);
    let target = part;
    if (shared.has(part)) {
      const type = xmlElements(types.documentElement).find(e => e.localName === 'Override' && e.getAttribute('PartName') === '/' + part);
      if (!type) unsupported('共享主题缺少文件类型声明，请使用标准导出');
      let n = 1;
      do { target = path.posix.join(path.posix.dirname(part), 'theme' + n++ + '.xml'); }
      while (zip.file(target) || zip.file(relationshipPath(target)));
      forks.set(part,target);
      const entry = type.cloneNode(true) as Element;
      entry.setAttribute('PartName','/' + target);
      types.documentElement.appendChild(entry);
      const links = zip.file(relationshipPath(part));
      if (links) zip.file(relationshipPath(target), await links.async('nodebuffer'));
    }
    zip.file(target,serializeXml(doc));
  }
  if (forks.size) {
    zip.file('[Content_Types].xml',serializeXml(types));
    for (const owner of [presentation,...masters]) {
      const doc = await readXml(zip,relationshipPath(owner));
      let changed = false;
      for (const entry of xmlElements(doc.documentElement)) {
        if (!entry.getAttribute('Type')?.endsWith('/theme') || entry.getAttribute('TargetMode') === 'External') continue;
        const target = forks.get(resolvePart(owner,entry.getAttribute('Target')!));
        if (target) {
          entry.setAttribute('Target',path.posix.relative(path.posix.dirname(owner),target));
          changed = true;
        }
      }
      if (changed) zip.file(relationshipPath(owner),serializeXml(doc));
    }
  }
}
