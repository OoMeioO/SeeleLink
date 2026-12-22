import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const runner = require('../../tests/run-all.cjs');

const allFilesExist = () => true;

describe('run-all gate: no silent skips', () => {
  it('default mode selects offline + online groups', () => {
    expect(runner.selectGroups(runner.parseArgs([]))).toEqual(['offline', 'online']);
  });

  it('--offline selects only offline tests', () => {
    const groups = runner.selectGroups(runner.parseArgs(['--offline']));
    expect(groups).toEqual(['offline']);
    const plan = runner.buildPlan({
      groups,
      controlOk: false,
      mcpOk: false,
      fileExists: allFilesExist,
      nodeModulesExists: true,
    });
    expect(plan.length).toBeGreaterThan(0);
    expect(plan.every((t: any) => t.group === 'offline')).toBe(true);
    expect(plan.every((t: any) => t.status === 'run')).toBe(true);
  });

  it('fails online tests when services are not running (no false green)', () => {
    const plan = runner.buildPlan({
      groups: ['offline', 'online'],
      controlOk: false,
      mcpOk: false,
      fileExists: allFilesExist,
      nodeModulesExists: true,
    });
    const online = plan.filter((t: any) => t.group === 'online');
    expect(online.length).toBeGreaterThan(0);
    for (const t of online) {
      expect(t.status).toBe('failed');
      expect(t.reason).toMatch(/not running/);
    }
    expect(plan.some((t: any) => t.status === 'skipped')).toBe(false);
  });

  it('fails only MCP-dependent tests when MCP is down', () => {
    const plan = runner.buildPlan({
      groups: ['online'],
      controlOk: true,
      mcpOk: false,
      fileExists: allFilesExist,
      nodeModulesExists: true,
    });
    for (const t of plan) {
      if (t.needsMcp) {
        expect(t.status).toBe('failed');
        expect(t.reason).toMatch(/MCP API/);
      } else {
        expect(t.status).toBe('run');
      }
    }
  });

  it('fails when a test file is missing', () => {
    const plan = runner.buildPlan({
      groups: ['offline'],
      controlOk: true,
      mcpOk: true,
      fileExists: (file: string) => file !== 'ftp-e2e.cjs',
      nodeModulesExists: true,
    });
    const missing = plan.find((t: any) => t.file === 'ftp-e2e.cjs');
    expect(missing.status).toBe('failed');
    expect(missing.reason).toMatch(/test file not found/);
  });

  it('fails dependency-requiring tests when node_modules is missing', () => {
    const plan = runner.buildPlan({
      groups: ['offline'],
      controlOk: true,
      mcpOk: true,
      fileExists: allFilesExist,
      nodeModulesExists: false,
    });
    const ftp = plan.find((t: any) => t.file === 'ftp-e2e.cjs');
    expect(ftp.status).toBe('failed');
    expect(ftp.reason).toMatch(/node_modules/);
    const smoke = plan.find((t: any) => t.file === 'ui-smoke.cjs');
    expect(smoke.status).toBe('run');
  });

  it('electron E2E group does not require pre-started services', () => {
    const plan = runner.buildPlan({
      groups: ['e2e'],
      controlOk: false,
      mcpOk: false,
      fileExists: allFilesExist,
      nodeModulesExists: true,
    });
    expect(plan.length).toBe(1);
    expect(plan[0].status).toBe('run');
  });
});
