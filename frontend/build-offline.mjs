import { build } from 'vite';
import { readFile, writeFile } from 'node:fs/promises';

// Use the same React features in a portable single file without a server or a CDN.
const { output } = await build({ build: {
  write: false, cssCodeSplit: false, modulePreload: false,
  rollupOptions: { input: 'src/lab/offline.tsx', output: { format: 'iife', inlineDynamicImports: true } },
} });
const icon = `data:image/svg+xml;base64,${(await readFile('public/studio.svg')).toString('base64')}`;
const js = output.find(o => o.type === 'chunk').code;
const css = output.find(o => o.fileName.endsWith('.css')).source;
await writeFile('../组合实验室-离线版.html', `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>配置研究室 · 组合实验室（离线版）</title>
<link rel="icon" href="${icon}"><style>${css}</style></head><body><div id="root"></div><script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`);
