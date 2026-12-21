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
import { isTrustedWorkspace } from '../../src/utils/trusted-workspaces.js';

describe('isTrustedWorkspace', () => {
  let base: string;
  const dir = (...parts: string[]): string => {
    const created = path.join(base, ...parts);
    fs.mkdirSync(created, { recursive: true });
    return created;
  };
  const trust = (...dirs: string[]): void => {
    vi.stubEnv('LSP_TRUSTED_WORKSPACES', dirs.join(path.delimiter));
  };

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-trust-')));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('trusts nothing by default', () => {
    vi.stubEnv('LSP_TRUSTED_WORKSPACES', undefined);
    expect(isTrustedWorkspace(dir('repo'))).toBe(false);
  });

  it('trusts nothing when the variable is empty', () => {
    trust('');
    expect(isTrustedWorkspace(dir('repo'))).toBe(false);
  });

  it('trusts every listed directory and what is below it', () => {
    trust(dir('one'), dir('two'));
    expect(isTrustedWorkspace(dir('one'))).toBe(true);
    expect(isTrustedWorkspace(dir('two', 'packages', 'app'))).toBe(true);
  });

  it('does not trust the parent or a sibling sharing the name prefix', () => {
    trust(dir('work'));
    expect(isTrustedWorkspace(base)).toBe(false);
    expect(isTrustedWorkspace(dir('work-from-stranger'))).toBe(false);
  });

  it('judges a directory by its real path', () => {
    const outside = dir('downloads', 'repo');
    trust(dir('work'));
    fs.symlinkSync(outside, path.join(base, 'work', 'link'));
    expect(isTrustedWorkspace(path.join(base, 'work', 'link'))).toBe(false);
  });

  it('ignores relative entries, which would follow the current directory', () => {
    trust('.', 'node_modules');
    expect(isTrustedWorkspace(process.cwd())).toBe(false);
  });
});
