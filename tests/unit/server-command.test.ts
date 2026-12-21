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
import { useInstalledCommand } from '../../src/services/server-command.js';
import { LSPErrorCode, type LSPServerConfig } from '../../src/types.js';

/**
 * Servers start in the workspace, so a command looked up through a PATH entry
 * that belongs to the project would run whatever the project put there.
 */
describe('useInstalledCommand', () => {
  let base: string;
  let repo: string;
  let app: string;
  let home: string;
  let installed: string;

  const executable = (dir: string, name = 'some-lsp', mode = 0o755): string => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, '#!/bin/sh\n', { mode });
    return file;
  };
  const usePath = (...entries: string[]): void => {
    vi.stubEnv('PATH', entries.join(path.delimiter));
  };
  const server = (overrides: Partial<LSPServerConfig> = {}): LSPServerConfig => ({
    id: 'some', extensions: ['.some'], languageIds: ['some'], command: 'some-lsp', args: ['--stdio'], ...overrides,
  });

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-command-')));
    home = path.join(base, 'home');
    repo = path.join(home, 'repo');
    app = path.join(repo, 'packages', 'app');
    fs.mkdirSync(app, { recursive: true });
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    installed = executable(path.join(home, '.local', 'bin'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('starts exactly the file it found on PATH', () => {
    usePath(path.dirname(installed));
    expect(useInstalledCommand(server(), app)).toMatchObject({ command: installed, args: ['--stdio'] });
  });

  it.each(['', '.', 'node_modules/.bin'])('skips the PATH entry %j, which names a workspace directory', (entry) => {
    executable(path.join(app, entry));
    usePath(entry, path.dirname(installed));

    const resolved = useInstalledCommand(server(), app);

    expect(resolved.command).toBe(installed);
    expect(resolved.env?.PATH).toBe(path.dirname(installed));
  });

  it('skips a PATH entry inside the workspace', () => {
    executable(path.join(app, 'node_modules', '.bin'));
    usePath(path.join(app, 'node_modules', '.bin'), path.dirname(installed));
    expect(useInstalledCommand(server(), app).command).toBe(installed);
  });

  it('skips a PATH entry in the repository around the workspace', () => {
    fs.mkdirSync(path.join(repo, '.git'));
    executable(path.join(repo, 'node_modules', '.bin'));
    usePath(path.join(repo, 'node_modules', '.bin'), path.dirname(installed));
    expect(useInstalledCommand(server(), app).command).toBe(installed);
  });

  it('skips a PATH entry in the directory the MCP client opened', () => {
    vi.spyOn(process, 'cwd').mockReturnValue(repo);
    executable(path.join(repo, 'node_modules', '.bin'));
    usePath(path.join(repo, 'node_modules', '.bin'), path.dirname(installed));
    expect(useInstalledCommand(server(), app).command).toBe(installed);
  });

  it('skips a link that leads into the project', () => {
    const links = path.join(home, 'links');
    fs.mkdirSync(links);
    fs.symlinkSync(executable(path.join(app, 'tools')), path.join(links, 'some-lsp'));
    usePath(links, path.dirname(installed));
    expect(useInstalledCommand(server(), app).command).toBe(installed);
  });

  it('still uses commands under the home directory when that is opened or is a repository', () => {
    fs.mkdirSync(path.join(home, '.git'));
    vi.spyOn(process, 'cwd').mockReturnValue(home);
    usePath(path.dirname(installed));
    expect(useInstalledCommand(server(), app).command).toBe(installed);
  });

  it('passes over a file that is not executable', () => {
    executable(path.join(home, 'data'), 'some-lsp', 0o644);
    usePath(path.join(home, 'data'), path.dirname(installed));
    expect(useInstalledCommand(server(), app).command).toBe(installed);
  });

  it('looks in the PATH configured for the server', () => {
    const other = executable(path.join(home, 'other'));
    usePath(path.dirname(installed));
    expect(useInstalledCommand(server({ env: { PATH: path.dirname(other), LANG: 'C' } }), app))
      .toMatchObject({ command: other, env: { PATH: path.dirname(other), LANG: 'C' } });
  });

  it('reports a command that only the project provides as not found', () => {
    executable(path.join(app, 'node_modules', '.bin'));
    usePath(path.join(app, 'node_modules', '.bin'));
    expect(() => useInstalledCommand(server(), app)).toThrow(expect.objectContaining({ code: LSPErrorCode.SERVER_NOT_FOUND }));
  });

  it('refuses a relative command path, which names a file in the workspace', () => {
    executable(path.join(app, '.venv', 'bin'));
    expect(() => useInstalledCommand(server({ command: '.venv/bin/some-lsp' }), app)).toThrow(expect.objectContaining({
      code: LSPErrorCode.SERVER_START_FAILED,
      suggestion: expect.stringContaining('LSP_TRUSTED_WORKSPACES') as unknown,
    }));
  });

  it('keeps an absolute command, which the user chose explicitly', () => {
    const command = executable(path.join(app, '.venv', 'bin'));
    usePath('node_modules/.bin', path.dirname(installed));
    expect(useInstalledCommand(server({ command }), app)).toMatchObject({ command, env: { PATH: path.dirname(installed) } });
  });
});
