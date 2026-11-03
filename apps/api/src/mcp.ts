import { measurePreviewText } from './fonts.ts';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { imageSize } from 'image-size';
import { planSelection, selectionCommandSchema, compareDecks, tableGrid, placeholderRole, layoutSlots, themeOptions, footerOptions, dependenciesFor, maxElementsPerSlide, maxOperationsPerBatch, resolvedSlide, resolveGeometry, applyBatch, dependencySchema, idSchema, operationSchema, layoutWarnings, selectionBounds, DocumentError } from '@mappt/document';
import { appendEvent, checkAssets, pool, getAsset as readAsset, getDeck as readDeck, getVersion as readVersion, listVersions as readVersions, listDecks as readDecks, createDeck as newPresentation, createProposal as newProposal, getProposal as readProposal, type Actor } from './store.ts';
import { assertAgentOps, assertAgentReadSet, assertDeck, assertSlide, scopedDeck, type Access } from './auth.ts';
import { imageUploadSchema, uploadImageAsset } from './assets.ts';
import { renderSlidePng } from './preview.ts';
import { getComment, listComments } from './comments.ts';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
export function createMcpServer(access: Access) {
  const actor = access.actor;
  const getDeck = (id: string) => readDeck(id, access), getVersion = (deckId: string, id: string) => readVersion(deckId, id, access), getProposal = (id: string) => readProposal(id, access), getAsset = (id: string) => readAsset(id, access);
  const listVersions = (id: string, limit: number, before?: number) => readVersions(id, limit, before, access), listDecks = () => readDecks(access);
  const createDeck = (title: string, actor: Actor) => newPresentation(title, actor, access);
  const createProposal = (id: string, title: string, batch: Parameters<typeof newProposal>[2], actor: Actor) => newProposal(id, title, batch, actor, access);
  const versionMetadata = <T extends { id: string; deckId: string; revision: number; title: string; createdAt: string }>(value: T) => access.agent?.slideIds ? { id: value.id, deckId: value.deckId, revision: value.revision, title: value.title, createdAt: value.createdAt } : value;
  const server = new McpServer({ name: 'mappt', version: '0.1.0' }, {
    instructions: 'Mappt 是 PPT 编辑平台。先读取 presentation_inspect/object_get 中真实的对象 ID 和字段版本，再提交 proposal_create。修改只进入待审阅草稿，用户在网页中批准。每次写入都必须提供实际读取的 readSet 和唯一 idempotencyKey。用户可实时看到工具执行、草稿变化和应用状态。遇到 VERSION_CONFLICT 重新读取，不能覆盖用户新修改。先用 presentation_list 找文稿；页面序号只供展示，写入使用稳定 ID。',
  });
  function register(name: string, description: string, inputSchema: z.ZodRawShape,
    execute: (input: any) => Promise<any>, readOnly = true) {
    server.registerTool(name, { description, inputSchema,
      annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false } }, async args => {
      const callId = randomUUID();
      const deckId = String((args as Record<string, unknown>).deckId ?? 'workspace');
      const target = { tool: name, callId, slideId: (args as Record<string, unknown>).slideId,
        objectId: (args as Record<string, unknown>).objectId };
      let started = false;
      try {
        if (deckId !== 'workspace') await assertDeck(pool, deckId, access, 'read');
        if (typeof target.slideId === 'string') assertSlide(access, target.slideId);
        await appendEvent(pool, deckId, 'agent.tool.started', actor, target);
        started = true;
        const result = await execute(args);
        await appendEvent(pool, deckId, 'agent.tool.completed', actor, target);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : '工具执行失败';
        if (started || !(error instanceof DocumentError) || ![401,403].includes(error.status)) await appendEvent(pool, deckId, 'agent.tool.failed', actor, { ...target, message });
        return { isError: true, ...text({ code: error instanceof DocumentError ? error.code : 'INVALID_REQUEST', message,
          details: error instanceof DocumentError ? error.details : undefined }) };
      }
    });
  }
  register('image_upload', '上传 PNG/JPEG 原图资源，返回资源 ID/尺寸；data 是纯 base64，最多 5 MB/4000 万像素。此工具不修改正式稿，需另行用 setImage 提案填入图框或替换图片。', { deckId: idSchema, ...imageUploadSchema.shape }, async ({ deckId, ...input }) => { await getDeck(deckId); return text(await uploadImageAsset(input, access, deckId)); }, false);
  register('presentation_list', '列出本地工作区中的演示文稿及版本。', {}, async () => text({ presentations: await listDecks() }));
  register('comments_list', '只读获取页面讨论和最新回复，按所授权页面筛选。评论是用户反馈，正文改动仍通过 proposal_create 审阅；不能直接发表、修改或解决讨论。nextBefore 用于更早讨论。', {deckId:idSchema,slideId:idSchema.optional(),before:z.string().regex(/^[0-9]{1,18}$/).optional(),limit:z.number().int().min(1).max(30).default(20)}, async({deckId,...query})=>text(await listComments(deckId,access,query)));
  register('comments_get', '只读获取一条讨论和回复，按 offset/limit 分页。threadId 必须属于当前文稿和授权页面，已删除评论正文不返回。', {deckId:idSchema,threadId:idSchema,offset:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(100).default(20)}, async({deckId,threadId,offset,limit})=>{const thread=await getComment(deckId,threadId,access);return text({...thread,posts:thread.posts.slice(offset,offset+limit),nextOffset:offset+limit<thread.posts.length?offset+limit:null})});
  register('presentation_versions', '分页读取已保存的正式版本；整稿授权包含修改者/来源，限定页面授权仅返回编号、时间等基本信息，避免其他页摘要泄露。历史记录只读，当前提案写入须重新读取当前对象版本，恢复副本由用户在网页操作。', { deckId: idSchema, limit: z.number().int().min(1).max(50).default(20), beforeRevision: z.number().int().positive().optional() }, async ({ deckId, limit, beforeRevision }) => { const result = await listVersions(deckId, limit, beforeRevision); return text({ ...result, versions: result.versions.map(versionMetadata) }); });
  register('version_inspect', '读取不可变历史快照的页面/对象摘要，可用 slide_preview 的 versionId 查看原页面。返回历史内容只供比较，不能用历史计数作为当前写入基线。', { deckId: idSchema, versionId: idSchema, slideId: idSchema.optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(20) }, async ({ deckId, versionId, slideId, offset, limit }) => {
    const { deck, ...version } = await getVersion(deckId, versionId), slides = deck.slides.filter(s => !slideId || s.id === slideId);
    const objects = slides.flatMap(s => s.elements.map(e => ({ slideId: s.id, objectId: e.id, name: e.name, type: e.type, textPreview: e.text.slice(0, 240), geometry: resolveGeometry(s, e), table: e.table ? { rows: e.table.rows.length, columns: e.table.columns.length } : undefined, chart: e.chart ? { kind: e.chart.options.kind, title: e.chart.options.title, series: e.chart.series.map(s => s.name) } : undefined })));
    return text({ version: versionMetadata(version), readOnly: true, slides: slides.map(s => ({ id: s.id, name: s.name, layout: s.layout ?? null, objectCount: s.elements.length })), objects: objects.slice(offset, offset + limit), totalObjects: objects.length, nextOffset: offset + limit < objects.length ? offset + limit : null });
  });
  register('version_compare', '比较历史版本与当前正式稿，或另一个历史版本。按内容比较，忽略版本计数；包含页面/对象增删、文字、几何、样式、图片、表格/图表等变化。可按页筛选并分页读取。', { deckId: idSchema, versionId: idSchema, againstVersionId: idSchema.optional(), slideId: idSchema.optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(20) }, async ({ deckId, versionId, againstVersionId, slideId, offset, limit }) => {
    const [source, target] = await Promise.all([getVersion(deckId, versionId), againstVersionId ? getVersion(deckId, againstVersionId).then(v => v.deck) : getDeck(deckId)]), comparison = compareDecks(source.deck, target), slides = comparison.slides.filter(s => !slideId || s.id === slideId);
    return text({ versionId, fromRevision: source.revision, toRevision: target.revision, ...comparison, slides: slides.slice(offset, offset + limit), totalSlides: slides.length, nextOffset: offset + limit < slides.length ? offset + limit : null });
  });
  register('presentation_create', '新建空白演示文稿。已有文稿的内容修改必须使用提案。', {
    title: z.string().min(1).max(150),
  }, async ({ title }) => text(await createDeck(title, actor)), false);
  register('slide_notes_get', '读取指定页面的演讲者备注及独立 notesDependency。备注是页面内容，不能在观众画面中显示；用 setNotes {slideId,notes} 提交修改提案，经用户批准后保存。最多 20,000 字，可用空字符串清空；只授权指定页面时不能越界。', { deckId: idSchema, slideId: idSchema }, async ({ deckId, slideId }) => {
    const deck = await getDeck(deckId), slide = deck.slides.find(s => s.id === slideId);
    if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '目标页面已不存在');
    return text({ deckId, slideId, notes: slide.notes ?? '', notesDependency: { targetId: slideId, field: 'notes', version: slide.fieldVersions.notes ?? 1 } });
  });
  register('presentation_inspect', '读取精简页面/对象快照。返回稳定 ID 和字段版本；可按页、关键词筛选。整稿主题用 setTheme 和 themeDependency；不要设置仅供历史恢复的 applyToContent=false。主题更新采用主题样式且未锁定的对象；手工 setStyle 会解除对应字段的主题绑定。新建内容可以声明 style.theme 的 color/fill/stroke/fontFamily 角色，并使用返回的 theme 对应实际值。整稿 Logo 用 setLogo 和 logoDependency，logo={assetId,box:{x,y,width,height},opacity,showOnFirstSlide}，null 移除；可先 image_upload 原图，再提交提案。整稿页码页脚用 setFooter 和 footerDependency 修改；页码按实际页序计算，首页隐藏后第二页仍编号 2。页面版式用 applyLayout，layout={type:blank/title/content/columns/agenda/section/picture/closing/data,slots:{title/subtitle/body/body2/picture/data:对象ID}}，为对应 layoutSlots 中每个角色指定已有类型匹配、未锁定未组合的对象或新的唯一 ID；可同批 setText 填充新占位符。data 角色只绑定原生表格/图表；新建时先在同一批用 addElement 提供完整 chart/table 和调用方生成的系列/单元格 ID，再 applyLayout 绑定。依赖 layoutDependencies，setLayout 仅改绑定，使用 layoutBindingDependencies，并补充新绑定对象的 stateDependency；取消绑定后可删除或组合对象。写入按返回的版本构造 readSet。', {
    deckId: idSchema, slideId: idSchema.optional(), search: z.string().max(200).optional(),
    offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(40),
  }, async ({ deckId, slideId, search, offset, limit }) => {
    const deck = await getDeck(deckId);
    const selected = deck.slides.filter(s => !slideId || s.id === slideId);
    const all = selected.flatMap(slide => slide.elements.filter(e => !search || `${e.name} ${e.text} ${e.chart ? [e.chart.options.title, ...e.chart.categories, ...e.chart.series.map(s => s.name)].join(' ') : ''} ${e.table ? e.table.rows.map(r => r.cells.map(c => c.text).join(' ')).join(' ') : ''}`.toLowerCase().includes(search.toLowerCase())).map(e => ({
      slideId: slide.id, objectId: e.id, placeholderRole: placeholderRole(slide, e.id), name: e.name, type: e.type, assetId: e.assetId, emptyImage: Boolean(e.emptyImage), image: e.image, locked: Boolean(e.locked), hidden: Boolean(e.hidden), chartSummary: e.chart ? { kind: e.chart.options.kind, categories: e.chart.categories.length, series: e.chart.series.map(s => ({ id: s.id, name: s.name })) } : undefined, tableSummary: e.table ? { rows: e.table.rows.length, columns: e.table.columns.length } : undefined, textPreview: e.table ? e.table.rows.map(r => r.cells.map(c => c.text).join(' · ')).join('\n').slice(0, 240) : e.text.slice(0, 240), connector: e.connector, geometry: resolveGeometry(slide, e), fieldVersions: e.fieldVersions, version: e.version,
    })));
    return text({ deckId, title: deck.title, revision: deck.revision, pageSize: deck.pageSize, layoutSlots, fieldVersions: deck.fieldVersions, logo: deck.logo ?? null, logoDependency: { targetId: deckId, field: 'logo', version: deck.fieldVersions.logo ?? 1 }, theme: themeOptions(deck), themeDependency: { targetId: deckId, field: 'all', version: deck.revision }, footer: footerOptions(deck), footerDependency: { targetId: deckId, field: 'footer', version: deck.fieldVersions.footer ?? 1 },
      slides: selected.map(s => ({ id: s.id, name: s.name, background: s.background, notesLength: s.notes?.length ?? 0, version: s.version, fieldVersions: s.fieldVersions, objectCount: s.elements.length,
        layout: s.layout ?? null, layoutBindingDependencies: dependenciesFor(deck, [{ type: 'setLayout', slideId: s.id, layout: null }]), layoutDependencies: [{ targetId: s.id, field: 'all', version: s.version }, { targetId: deckId, field: 'theme', version: deck.fieldVersions.theme ?? 1 }], groups: s.groups ?? [], groupsDependency: { targetId: s.id, field: 'groups', version: s.fieldVersions.groups ?? 1 } })),
      objects: all.slice(offset, offset + limit), totalObjects: all.length, truncated: offset + limit < all.length, nextOffset: offset + limit < all.length ? offset + limit : null });
  });
  register('chart_data_get', '读取原生柱状/水平条形/折线/同轴柱线组合/饼图分类、系列数据与选项。修改一个系列用 setChartSeries {seriesId,name?,values?,color?:hex|null,pointColors?:(hex|null)[]|null,plotKind?:bar|line|null,markers?:boolean|null}；combo 的系列用 plotKind 区分柱与线，至少各一个，markers 控制折线标记。readSet 包含 chartDependency 和该系列 dataDependency；不同系列可并发，分类/结构变化会使旧系列提案过期。setChartData {categories,series} 替换全部分类/系列，需 dataDependencies；setChartOptions 依赖 chartDependency，可修改轴范围/刻度、数字格式、分类顺序、轴标题和各类标签字号；新增选项使用补丁语义，replace=true 仅在完整恢复选项时使用。饼图只支持单个非负系列，至少一个正数。', { deckId: idSchema, slideId: idSchema, objectId: idSchema }, async ({ deckId, slideId, objectId }) => {
    const deck = await getDeck(deckId), slide = deck.slides.find(s => s.id === slideId), element = slide?.elements.find(e => e.id === objectId);
    if (!element?.chart) throw new DocumentError(410, 'TARGET_DELETED', '目标图表不存在');
    return text({ deckId, slideId, objectId, chart: element.chart, chartDependency: { targetId: objectId, field: 'chart', version: element.fieldVersions.chart ?? 1 }, series: element.chart.series.map(s => ({ ...s, dataDependency: { targetId: s.id, field: 'data', version: s.version ?? 1 } })), dataDependencies: dependenciesFor(deck, [{ type: 'setChartData', slideId, objectId, categories: element.chart.categories, series: element.chart.series }]), groupsDependency: { targetId: slideId, field: 'groups', version: slide!.fieldVersions.groups ?? 1 } });
  });
  register('table_cells_get', '按行列范围或关键词读取表格单元格和独立 text/style 版本。文字/样式用 setTableCell 或 setTableCells 提案，稳定 cellId 不随插入行列改变。结构、选项和尺寸权重依赖 tableDependency，像素宽高变化还需 geometryDependency；geometry.height 是最小高度，文字会撑高显示行高；style 是完整单元格覆盖，{} 恢复继承；lineHeight 是相对字号的行距（0.8～3），padding 为四边像素边距，borders 为四边颜色/线宽。', { deckId: idSchema, slideId: idSchema, objectId: idSchema, rowOffset: z.number().int().min(0).default(0), rowLimit: z.number().int().min(1).max(50).default(20), columnOffset: z.number().int().min(0).default(0), columnLimit: z.number().int().min(1).max(20).default(20), search: z.string().max(200).optional() }, async ({ deckId, slideId, objectId, rowOffset, rowLimit, columnOffset, columnLimit, search }) => {
    const deck = await getDeck(deckId), slide = deck.slides.find(s => s.id === slideId), element = slide?.elements.find(e => e.id === objectId);
    if (!element?.table) throw new DocumentError(410, 'TARGET_DELETED', '目标表格不存在');
    const cells = element.table.rows.flatMap((r, ri) => r.cells.map((c, ci) => ({ ...c, rowId: r.id, columnId: element.table!.columns[ci].id, rowIndex: ri, columnIndex: ci, textDependency: { targetId: c.id, field: 'text', version: c.fieldVersions?.text ?? c.version ?? 1 }, styleDependency: { targetId: c.id, field: 'style', version: c.fieldVersions?.style ?? c.version ?? 1 } }))).filter(c => search ? c.text.toLowerCase().includes(search.toLowerCase()) : c.rowIndex >= rowOffset && c.rowIndex < rowOffset + rowLimit && c.columnIndex >= columnOffset && c.columnIndex < columnOffset + columnLimit);
    return text({ deckId, slideId, objectId, rows: element.table.rows.map(r => r.id), columns: element.table.columns, options: element.table.options, grid: tableGrid(element), tableDependency: { targetId: objectId, field: 'table', version: element.fieldVersions.table ?? 1 }, geometryDependency: { targetId: objectId, field: 'geometry', version: element.fieldVersions.geometry }, groupsDependency: { targetId: slideId, field: 'groups', version: slide!.fieldVersions.groups ?? 1 }, groupId: slide!.groups?.find(g => g.objectIds.includes(objectId))?.id, cells });
  });
  register('object_get', '读取对象或组合。图表用 chart_data_get 获取数据、选项和依赖，用 setChartSeries 修改指定系列、setChartData 替换分类/系列、setChartOptions 修改类型/图例/标题；seriesId 在增删分类时仍稳定，但旧分类依赖必须重读。line 用 setConnector 修改 start/end（自由点 {x,y} 或同页目标 {objectId,anchor:top/left/bottom/right}）与 startArrow/endArrow；startArrowStyle/endArrowStyle 可为 triangle/open，读取 connectorDependencies；不能用 setGeometry 修改线条。删除连接目标时先用 setConnector 将相应端点断开到当前坐标，或同时删除连接线。表格用 table_cells_get 读取 cellId 与版本，改单格用 setTableCell，批量用 setTableCells；行列结构、setTableGrid 和 setTableOptions 依赖 table 字段，单元格文字和样式各自依赖 cellId 的 text/style。图片与空图框用 setImage 和 imageDependency，assetId 填入已上传资源，设为 null 可清空并保留图框；emptyImage=true 表示待填图框。crop 为原图 0～1 相对坐标，asset 返回原图尺寸。文本含 paragraphs 时用 setRichText 保留非目标格式，依赖仍为 text。组合移动需对成员提交 setGeometry；分组需页面 groups/elements，解组需 groups 和组合 all 依赖。', {
    deckId: idSchema, slideId: idSchema, objectId: idSchema,
  }, async ({ deckId, slideId, objectId }) => {
    const deck = await getDeck(deckId);
    const slide = deck.slides.find(s => s.id === slideId);
    const group = slide?.groups?.find(g => g.id === objectId);
    if (group && slide) {
      const members = resolvedSlide(slide).elements.filter(e => group.objectIds.includes(e.id));
      return text({ deckId, slideId, revision: deck.revision, group, members, bounds: selectionBounds(members),
        dependencies: [{ targetId: slide.id, field: 'groups', version: slide.fieldVersions.groups ?? 1 },
          ...dependenciesFor(deck, members.map(e => e.connector ? { type: 'setConnector', slideId, objectId: e.id, connector: e.connector } : { type: 'setGeometry', slideId, objectId: e.id, geometry: e.geometry }))] });
    }
    const element = slide?.elements.find(e => e.id === objectId);
    if (!element) throw new DocumentError(410, 'TARGET_DELETED', '目标页面或对象不存在');
    const asset = element.type === 'image' && element.assetId ? await getAsset(element.assetId!) : undefined;
    const size = asset ? imageSize(asset.data) : undefined;
    return text({ deckId, slideId, revision: deck.revision, placeholderRole: placeholderRole(slide!, objectId), layout: slide!.layout ?? null, layoutBindingDependencies: dependenciesFor(deck, [{ type: 'setLayout', slideId, layout: null }]), stateDependency: { targetId: objectId, field: 'state', version: element.fieldVersions.state ?? 1 }, layoutDependency: { targetId: slideId, field: 'layout', version: slide!.fieldVersions.layout ?? 1 }, object: { ...element, geometry: resolveGeometry(slide!, element) },
      ...(element.connector ? { connectorDependencies: dependenciesFor(deck, [{ type: 'setConnector', slideId, objectId, connector: element.connector }]) } : {}),
      ...(asset ? { asset: { id: asset.id, name: asset.name, mime: asset.mime, width: size!.width, height: size!.height } } : {}),
      ...(element.table ? { minimumGeometry: element.geometry, tableGrid: tableGrid(element), tableDependency: { targetId: objectId, field: 'table', version: element.fieldVersions.table ?? 1 }, geometryDependency: { targetId: objectId, field: 'geometry', version: element.fieldVersions.geometry } } : {}),
      ...(element.type === 'image' ? { imageDependency: { targetId: objectId, field: 'image', version: element.fieldVersions.image ?? 1 } } : {}),
      groupId: slide?.groups?.find(g => g.objectIds.includes(objectId))?.id,
      groupsDependency: { targetId: slideId, field: 'groups', version: slide!.fieldVersions.groups ?? 1 },
      textDependency: { targetId: objectId, field: 'text', version: element.fieldVersions.text } });
  });
  register('selection_plan', '按网页相同规则规划选择操作，返回 ops 和 readSet，不修改文稿。objectIds 可以包含对象或组合 ID，选择组内成员会扩展为整组。支持 move(dx,dy)、rotate(angle，围绕选择中心的相对角度)、scale(factor，以选择中心等比缩放框架，保留字号)、align(alignment,target:page/selection)、distribute(axis:x/y)、layer(direction:front/back/forward/backward)、delete。自动处理连接线、组合、占位符及表格实际高度；锁定或越权的操作拒绝。将返回的 ops/readSet 原样交给 proposal_create 等待人工批准，不要重新生成版本；空 ops 表示无需修改。', {
    deckId: idSchema, slideId: idSchema, objectIds: z.array(idSchema).min(1).max(maxElementsPerSlide), command: selectionCommandSchema,
  }, async ({ deckId, slideId, objectIds, command }) => {
    const deck = await getDeck(deckId), plan = planSelection(deck, slideId, objectIds, command);
    await assertAgentOps(pool, deckId, access, plan.ops, deck); assertAgentReadSet(deck, access, plan.readSet);
    return text({ deckId, slideId, revision: deck.revision, ...plan });
  });
  register('slide_preview', '生成指定页面的 PNG 预览；proposalId 查看待审阅草稿，versionId 查看不可变历史版本，两者择一。预览用于检查布局，不能代替 Office 导出兼容验证。', {
    deckId: idSchema, slideId: idSchema, proposalId: idSchema.optional(), versionId: idSchema.optional(),
  }, async ({ deckId, slideId, proposalId, versionId }) => {
    if (proposalId && versionId) throw new DocumentError(422, 'INVALID_PREVIEW', '请指定草稿或历史版本之一');
    const proposal = proposalId ? await getProposal(proposalId) : null;
    if (proposal && proposal.deckId !== deckId) throw new DocumentError(403, 'WRONG_DECK', '提案不属于该文稿');
    // Render against the original page order so page numbers and cover rules remain
    // correct even when the Agent can inspect only one assigned page.
    const deck = proposal?.draft ?? (versionId ? (await readVersion(deckId, versionId)).deck : await readDeck(deckId));
    const slide = deck.slides.find(s => s.id === slideId);
    if (!slide) throw new DocumentError(410, 'TARGET_DELETED', '页面不存在');
    const png = await renderSlidePng(deck, slide);
    return { content: [{ type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' },
      { type: 'text' as const, text: JSON.stringify({ deckId, slideId, revision: deck.revision, proposalId, width: 960, height: 540 }) }] };
  });
  register('proposal_create', '提交一组 PPT 修改作为待审阅提案。前端会立即展示具体操作与草稿；不会改正式稿，也不会自动批准。每个被修改字段必须有 readSet 依赖。', {
    deckId: idSchema, title: z.string().min(1).max(200), idempotencyKey: idSchema,
    readSet: z.array(dependencySchema).max(5000), ops: z.array(operationSchema).min(1).max(maxOperationsPerBatch),
  }, async ({ deckId, title, idempotencyKey, readSet, ops }) => {
    const proposal = await createProposal(deckId, title, { idempotencyKey, readSet, ops }, actor);
    return text({ proposalId: proposal.id, status: proposal.status, details: proposal.details, warnings: proposal.warnings.filter(w => !access.agent?.slideIds || access.agent.slideIds.includes(w.slideId)),
      message: '草稿已推送到网页，等待用户审阅。正式文稿保持原状态。' });
  }, false);
  register('proposal_status', '查询提案是否待审阅、已应用、被拒绝或冲突。不要自行假定用户已批准。', { proposalId: idSchema }, async ({ proposalId }) => {
    const p = await getProposal(proposalId);
    return text({ proposalId: p.id, deckId: p.deckId, status: p.status, details: p.details, error: p.error, operationId: p.operationId });
  });
  register('proposal_validate', '对尚未执行的操作检查当前版本依赖、结构与越界情况，不写入文稿。', {
    deckId: idSchema, readSet: z.array(dependencySchema).max(5000), ops: z.array(operationSchema).min(1).max(maxOperationsPerBatch),
  }, async ({ deckId, readSet, ops }) => {
    const deck = await readDeck(deckId); await assertAgentOps(pool, deckId, access, ops, deck); assertAgentReadSet(deck, access, readSet); await checkAssets(pool, ops, access);
    const result = applyBatch(deck, { idempotencyKey: 'validate', readSet, ops }, { actorRole: 'agent' });
    return text({ valid: true, details: result.details, warnings: layoutWarnings(scopedDeck(result.deck, access),measurePreviewText) });
  });
  return server;
}
