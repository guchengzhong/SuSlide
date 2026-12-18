# Third-party notices

This prototype uses the dependencies below. Original license files supplied by direct dependencies are retained in third-party/. The lockfile and third-party/dependency-inventory.json record the installed dependency graph. This inventory is not a complete license audit.

| Dependency | Version | Declared license | Scope |
| --- | --- | --- | --- |
| @fastify/cors | 11.3.1 | MIT | runtime |
| @fastify/websocket | 11.3.4 | MIT | runtime |
| @fontsource/arimo | 5.3.0 | OFL-1.1 | runtime |
| @fontsource/noto-sans-sc | 5.3.1 | OFL-1.1 | runtime |
| @modelcontextprotocol/sdk | 1.32.2 | MIT | runtime |
| @resvg/resvg-js | 2.6.2 | MPL-2.0 | runtime |
| @xmldom/xmldom | 0.9.12 | MIT | runtime |
| fastify | 5.12.7 | MIT | runtime |
| image-size | 2.0.4 | MIT | runtime |
| jszip | 3.10.2 | (MIT OR GPL-3.0-or-later) | runtime |
| konva | 10.9.0 | MIT | runtime |
| lucide-react | 1.63.0 | ISC | runtime |
| marked | 18.4.2 | MIT | runtime |
| negotiator | 1.1.0 | MIT | runtime |
| pdf-lib | 1.17.1 | MIT | runtime |
| pdfkit | 0.21.0 | MIT | runtime |
| pg | 8.23.1 | MIT | runtime |
| pptxgenjs | 4.0.1 | MIT | runtime |
| react | 19.3.1 | MIT | runtime |
| react-dom | 19.3.1 | MIT | runtime |
| react-konva | 19.3.2 | MIT | runtime |
| smol-toml | 1.9.1 | BSD-3-Clause | runtime |
| svg-to-pdfkit | 0.1.8 | MIT | runtime |
| zod | 4.6.7 | MIT | runtime |
| @types/negotiator | 0.6.5 | MIT | development |
| @types/node | 26.6.5 | MIT | development |
| @types/pdfkit | 0.17.7 | MIT | development |
| @types/pg | 8.23.1 | MIT | development |
| @types/react | 19.3.0 | MIT | development |
| @types/react-dom | 19.3.0 | MIT | development |
| @types/svg-to-pdfkit | 0.1.5 | MIT | development |
| @types/ws | 8.18.2 | MIT | development |
| @vitejs/plugin-react | 6.1.2 | MIT | development |
| tsx | 4.23.15 | MIT | development |
| typescript | 7.0.2 | Apache-2.0 | development |
| vite | 8.3.5 | MIT | development |

Noto Sans SC fonts are licensed under OFL-1.1. See apps/web/public/fonts/OFL.txt and SOURCE.json. The Arial-compatible Arimo fonts are also licensed under OFL-1.1; see apps/web/public/fonts/Arimo-OFL.txt and Arimo-SOURCE.json. The supplied SFNT files are decompressed from the pinned Fontsource WOFF2 files without changing glyphs or internal font names.

The generated advance-width data in packages/document/src/fontMetrics.json and apps/web/public/fonts/METRICS.json comes from these same bundled fonts. scripts/prepare_fonts.py reproduces both files; no proprietary Arial font data is included.

The server preview renderer @resvg/resvg-js declares MPL-2.0 and is used unmodified. Its license is included in third-party/. Corresponding upstream source for the installed version: https://github.com/yisibl/resvg-js/tree/v2.6.2. Distribution must retain applicable notices and satisfy MPL requirements; these records do not assert that every transitive or bundled native component has been audited.

## Optional local PostgreSQL runtime

On first use, the local launcher downloads the matching Linux binary distribution from [embedded-postgres](https://github.com/leinelissen/embedded-postgres), pinned in [scripts/postgres/package-lock.json](scripts/postgres/package-lock.json). The npm packages declare the MIT license. PostgreSQL is subject to the [PostgreSQL License](https://www.postgresql.org/about/licence/). Binary dependencies are subject to their respective upstream licenses. These binaries are installed on the user's machine and are excluded from this repository.
