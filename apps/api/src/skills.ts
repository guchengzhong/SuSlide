import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DocumentError } from '@suslide/document';

export const scenarioSchema = z.enum(['all', 'edit', 'design', 'quality', 'planning', 'data']);
export type Scenario = z.infer<typeof scenarioSchema>;
export type Skill = { id: string; version: string; name: string; scenario: Scenario; tools: string[]; digest: string; instructions: string };
const definitions = [
  { id: 'local-edit', name: '局部改稿', version: '1.1.0', scenario: 'edit', tools: ['presentation_inspect', 'object_get', 'table_cells_get', 'chart_data_get', 'slide_notes_get', 'selection_plan', 'proposal_validate', 'proposal_create', 'slide_preview', 'proposal_status'] },
  { id: 'visual-polish', name: '视觉美化', version: '1.2.0', scenario: 'design', tools: ['presentation_diagnose','quality_repair_plan','quality_compare','presentation_inspect', 'object_get', 'selection_plan', 'proposal_validate', 'proposal_create', 'slide_preview'] },
  { id: 'quality-check', name: '交付质检', version: '1.2.0', scenario: 'quality', tools: ['presentation_diagnose','quality_report_get','quality_repair_plan','quality_compare','presentation_inspect', 'object_get', 'table_cells_get', 'chart_data_get', 'proposal_validate', 'slide_preview', 'proposal_create'] },
  { id: 'content-planning', name: '内容规划', version: '1.0.0', scenario: 'planning', tools: ['presentation_diagnose','presentation_inspect','object_get','slide_notes_get','slide_preview','proposal_validate'] },
  { id: 'chart-storytelling', name: '图表表达', version: '1.0.0', scenario: 'data', tools: ['presentation_diagnose','chart_data_get','quality_repair_plan','quality_compare','slide_preview','proposal_validate'] },
] as const;
const skills: Skill[] = definitions.map(d => {
  const version = d.version, instructions = readFileSync(new URL(`../../../skills/${d.id}/${version}.md`, import.meta.url), 'utf8');
  return { ...d, tools: [...d.tools, 'draft_begin', 'draft_get', 'draft_update', 'draft_finish', 'draft_stop'], version, instructions, digest: createHash('sha256').update(instructions).digest('hex') };
});
export const skillCatalog = () => skills.map(({ instructions: _instructions, ...skill }) => skill);
export function getSkill(id: string) { const value = skills.find(s => s.id === id); if (!value) throw new DocumentError(404, 'SKILL_NOT_FOUND', '技能不存在'); return value; }
export function taskScenario(prompt: string): Scenario {
  if (/诊断|体检|质量修复/.test(prompt)) return 'quality';
  if (/内容规划|大纲|故事主线|演讲结构|受众|outline|storyline/i.test(prompt)) return 'planning';
  if (/图表|柱状|折线|饼图|数据可视化|chart/i.test(prompt)) return 'data';
  if (/美化|排版|版式|布局|配色|对齐|留白|设计|polish|layout|design/i.test(prompt)) return 'design';
  if (/检查|质检|验收|校验|溢出|出界|quality|check/i.test(prompt)) return 'quality';
  return 'edit';
}
export function selectSkills(prompt: string) { const scenario = taskScenario(prompt); return skills.filter(s => s.scenario === scenario || s.scenario === 'quality'); }
