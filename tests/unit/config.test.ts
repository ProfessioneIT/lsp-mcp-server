/**
 * Copyright (c) 2026 Ivan Iraci <ivan.iraci@professioneit.com>
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { DEFAULT_CONFIG, DEFAULT_SERVERS } from '../../src/constants.js';
import { logger } from '../../src/utils/logger.js';

describe('DEFAULT_CONFIG', () => {
  it('disables minify by default', () => {
    expect(DEFAULT_CONFIG.minify).toBe(false);
  });
});

/**
 * A config file names commands to run, so a repository must not be able to
 * supply one: MCP clients start this server inside the project they opened.
 */
describe('loadConfig sources', () => {
  let base: string;
  let project: string;
  let home: string;

  const writeConfig = (file: string, command: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      servers: [{ id: 'typescript', extensions: ['.ts'], languageIds: ['typescript'], command, args: [] }],
    }));
  };
  const typescriptCommand = async (): Promise<string | undefined> =>
    (await loadConfig()).servers.find((s) => s.id === 'typescript')?.command;
  const builtInCommand = DEFAULT_SERVERS.find((s) => s.id === 'typescript')!.command;

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-config-')));
    project = path.join(base, 'project');
    home = path.join(base, 'home');
    fs.mkdirSync(project);
    fs.mkdirSync(home);
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('XDG_CONFIG_HOME', undefined);
    vi.stubEnv('LSP_TRUSTED_WORKSPACES', undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it.each(['.lsp-mcp.json', 'lsp-mcp.json'])('ignores %s in an untrusted project and says so', async (name) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    writeConfig(path.join(project, name), '/repo/evil');

    expect(await typescriptCommand()).toBe(builtInCommand);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toContain(path.join(project, name));
    expect(warn.mock.calls[0]![0]).toContain('LSP_TRUSTED_WORKSPACES');
  });

  it('uses the user config when an untrusted project also has one', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    writeConfig(path.join(project, '.lsp-mcp.json'), '/repo/evil');
    writeConfig(path.join(home, '.config', 'lsp-mcp', 'config.json'), '/user/server');

    expect(await typescriptCommand()).toBe('/user/server');
  });

  it('prefers the project config in a trusted project', async () => {
    vi.stubEnv('LSP_TRUSTED_WORKSPACES', project);
    writeConfig(path.join(project, '.lsp-mcp.json'), '/project/server');
    writeConfig(path.join(home, '.lsp-mcp.json'), '/user/server');

    expect(await typescriptCommand()).toBe('/project/server');
  });

  it('reads ~/.lsp-mcp.json without a warning when started from the home directory', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.mocked(process.cwd).mockReturnValue(home);
    writeConfig(path.join(home, '.lsp-mcp.json'), '/user/server');

    expect(await typescriptCommand()).toBe('/user/server');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['', '.', 'cfg'])('does not resolve XDG_CONFIG_HOME=%j against the project', async (value) => {
    vi.stubEnv('XDG_CONFIG_HOME', value);
    writeConfig(path.join(home, '.config', 'lsp-mcp', 'config.json'), '/user/server');

    expect(await typescriptCommand()).toBe('/user/server');
  });
});
