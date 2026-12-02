// gen-api-inventory.cjs — 从代码提取 Control API 命令与 MCP 工具清单,
// 生成 docs/generated-api-inventory.md,保证文档与代码不脱节。
// 用法: node scripts/gen-api-inventory.cjs  (建议每次改命令后重跑)
'use strict';
const fs = require('fs');
const path = require('path');

const mainPath = path.join(__dirname, '..', 'electron', 'main.cjs');
const src = fs.readFileSync(mainPath, 'utf8');

function sliceFunction(src, fnName) {
  const start = src.indexOf(`function ${fnName}`);
  if (start < 0) return '';
  // 粗粒度:function 到下一个顶层 "function " / "async function " 或文件尾
  const candidates = [
    src.indexOf('\nfunction ', start + 1),
    src.indexOf('\nasync function ', start + 1),
  ].filter((n) => n > 0);
  const after = candidates.length ? Math.min(...candidates) : -1;
  return src.slice(start, after > 0 ? after : src.length);
}

const cc = sliceFunction(src, 'handleControlCommand');
const bt = sliceFunction(src, 'buildMcpTools');

// buildMcpTools() 是 `return [ ... ]`;只在这个数组里找工具名,避免把
// startMcpServer/stopMcpServer 里的 name: 'SeeleLink' / 'xterm-256color'
// 误算成工具。
const toolsStart = bt.indexOf('return [');
const toolsEnd = bt.indexOf('\n  ];', toolsStart);
const toolsSrc = toolsStart >= 0 && toolsEnd > toolsStart ? bt.slice(toolsStart, toolsEnd) : bt;

const controlCmds = [...cc.matchAll(/\n\s*case\s+'([^']+)':/g)].map(m => m[1]);
const mcpTools = [...toolsSrc.matchAll(/\n\s*\{\s*name:\s*'([^']+)'/g)].map(m => m[1]);

const dedupe = (a) => [...new Set(a)];
const sorted = (a) => dedupe(a).sort();

const now = new Date().toISOString().slice(0, 10);
const out = `# 自动生成的 API 清单(勿手改)

> 由 \`scripts/gen-api-inventory.cjs\` 从 \`electron/main.cjs\` 提取生成,日期 ${now}。
> 修改命令/工具后请重跑: \`node scripts/gen-api-inventory.cjs\`

## Control API 命令(${sorted(controlCmds).length})

\`\`\`
${sorted(controlCmds).join('\n')}
\`\`\`

## MCP 工具(${sorted(mcpTools).length})

\`\`\`
${sorted(mcpTools).join('\n')}
\`\`\`
`;

const outPath = path.join(__dirname, '..', 'docs', 'generated-api-inventory.md');
fs.writeFileSync(outPath, out);
console.log(`wrote ${outPath}`);
console.log(`control commands: ${sorted(controlCmds).length}, mcp tools: ${sorted(mcpTools).length}`);