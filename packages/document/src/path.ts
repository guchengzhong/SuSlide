import { z } from 'zod';

// Normalized coordinates keep vector outlines editable under ordinary object transforms.
const coordinate = z.number().finite().min(-100).max(100);
export const pathCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('M'), x: coordinate, y: coordinate }),
  z.object({ type: z.literal('L'), x: coordinate, y: coordinate }),
  z.object({ type: z.literal('C'), x1: coordinate, y1: coordinate, x2: coordinate, y2: coordinate, x: coordinate, y: coordinate }),
  z.object({ type: z.literal('Q'), x1: coordinate, y1: coordinate, x: coordinate, y: coordinate }),
  z.object({ type: z.literal('Z') }),
]);
export const vectorPathSchema = z.array(z.object({
  commands: z.array(pathCommandSchema).min(1).max(2000).refine(commands => commands[0].type === 'M', '路径必须从起点开始'),
  fill: z.boolean(), stroke: z.boolean(),
})).min(1).max(100).refine(paths => paths.reduce((n, p) => n + p.commands.length, 0) <= 5000, '矢量路径过于复杂');
export type PathCommand = z.infer<typeof pathCommandSchema>;
export type VectorPath = z.infer<typeof vectorPathSchema>;
export function pathData(commands: PathCommand[], width: number, height: number): string {
  return commands.map(c => c.type === 'Z' ? 'Z' : c.type === 'C' ? `C ${c.x1*width} ${c.y1*height} ${c.x2*width} ${c.y2*height} ${c.x*width} ${c.y*height}`
    : c.type === 'Q' ? `Q ${c.x1*width} ${c.y1*height} ${c.x*width} ${c.y*height}` : `${c.type} ${c.x*width} ${c.y*height}`).join(' ');
}
export function paintColor(color: string, opacity = 1): string {
  return opacity === 1 ? color : `rgba(${[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)).join(',')},${opacity})`;
}
