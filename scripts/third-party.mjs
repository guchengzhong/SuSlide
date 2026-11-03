import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const destination = path.join(root, 'third-party');
fs.mkdirSync(destination, { recursive: true });
const direct = [];
for (const [name, scope] of [
  ...Object.keys(manifest.dependencies).map(name => [name, 'runtime']),
  ...Object.keys(manifest.devDependencies).map(name => [name, 'development']),
]) {
  const directory = path.join(root, 'node_modules', name);
  const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const folder = path.join(destination, name.replaceAll('/', '__'));
  fs.mkdirSync(folder, { recursive: true });
  const files = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^(licen[sc]e|copying|notice)(\.|$|-)/i.test(entry.name));
  for (const file of files) fs.copyFileSync(path.join(directory, file.name), path.join(folder, file.name));
  direct.push({ name, version: pkg.version, scope, license: pkg.license ?? 'UNKNOWN',
    repository: typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url,
    licenseFiles: files.map(file => `third-party/${name.replaceAll('/', '__')}/${file.name}`) });
}
const dependencies = Object.entries(lock.packages).filter(([name]) => name.includes('node_modules/'))
  .map(([location, pkg]) => ({ location, version: pkg.version, license: pkg.license ?? 'UNKNOWN',
    dev: Boolean(pkg.dev), resolved: pkg.resolved, integrity: pkg.integrity }));
fs.writeFileSync(path.join(destination, 'dependency-inventory.json'), JSON.stringify({
  generatedAt: new Date().toISOString(), scope: 'Installed package-lock metadata and direct dependency license files; not a complete legal audit.', direct, dependencies,
}, null, 2) + '\n');
const rows = direct.map(pkg => `| ${pkg.name} | ${pkg.version} | ${pkg.license} | ${pkg.scope} |`).join('\n');
const notice = `# Third-party notices\n\n` +
  `This prototype uses the dependencies below. Original license files supplied by direct dependencies are retained in third-party/. ` +
  `The lockfile and third-party/dependency-inventory.json record the installed dependency graph. This inventory is not a complete license audit.\n\n` +
  `| Dependency | Version | Declared license | Scope |\n| --- | --- | --- | --- |\n${rows}\n\n` +
  `Noto Sans SC fonts are licensed under OFL-1.1. See apps/web/public/fonts/OFL.txt and SOURCE.json. ` +
  `The Arial-compatible Arimo fonts are also licensed under OFL-1.1; see apps/web/public/fonts/Arimo-OFL.txt and Arimo-SOURCE.json. ` +
  `The supplied SFNT files are decompressed from the pinned Fontsource WOFF2 files without changing glyphs or internal font names.\n\n` +
  `The server preview renderer @resvg/resvg-js declares MPL-2.0 and is used unmodified. Its license is included in third-party/. ` +
  `Corresponding upstream source for the installed version: https://github.com/yisibl/resvg-js/tree/v${manifest.dependencies['@resvg/resvg-js']}. ` +
  `Distribution must retain applicable notices and satisfy MPL requirements; these records do not assert that every transitive or bundled native component has been audited.\n`;
fs.writeFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), notice);
console.log(`Recorded ${direct.length} direct dependencies and ${dependencies.length} lockfile entries.`);
