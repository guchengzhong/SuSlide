import path from 'node:path';
import { metricFontFamily, metricFontNames } from '@suslide/document';
export { measureFontText as measurePreviewText } from '@suslide/document';

export const fontDirectory=path.resolve(import.meta.dirname,'../../web/public/fonts');
export const previewFontFamily=metricFontFamily;
export const previewFontFiles=metricFontNames.map(name=>path.join(fontDirectory,name+'.ttf'));
