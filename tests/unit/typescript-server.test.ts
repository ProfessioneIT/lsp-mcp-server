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
import { DEFAULT_SERVERS } from '../../src/constants.js';
import { findWorkspaceTypeScript, resolveServerConfig } from '../../src/services/typescript-server.js';
import { LSPErrorCode, type LSPServerConfig } from '../../src/types.js';

/** Lay out a typescript package; only versions before 7 ship tsserver. */
function installTypeScript(dir: string, version: string): string {
  const pkg = path.join(dir, 'node_modules', 'typescript');
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'typescript', version }));
  fs.writeFileSync(path.join(pkg, 'bin', 'tsc'), '#!/usr/bin/env node\n', { mode: 0o755 });
  if (Number.parseInt(version, 10) < 7) {
    fs.writeFileSync(path.join(pkg, 'lib', 'tsserver.js'), '');
  }
  return pkg;
}

/** Install a package's command the way `npm install -g` does: a symlink in bin/. */
function linkGlobalBin(prefix: string, name: string, target: string): void {
  const bin = path.join(prefix, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(target, path.join(bin, name));
}

function installGlobally(prefix: string, packages: { typescript?: string; languageServer?: boolean }): void {
  const lib = path.join(prefix, 'lib');
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  if (packages.typescript) {
    linkGlobalBin(prefix, 'tsc', path.join(installTypeScript(lib, packages.typescript), 'bin', 'tsc'));
  }
  if (packages.languageServer) {
    const cli = path.join(lib, 'node_modules', 'typescript-language-server', 'lib', 'cli.mjs');
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, '#!/usr/bin/env node\n', { mode: 0o755 });
    linkGlobalBin(prefix, 'typescript-language-server', cli);
  }
}

describe('TypeScript server selection', () => {
  const builtIn = DEFAULT_SERVERS.find((s) => s.id === 'typescript')!;
  const python = DEFAULT_SERVERS.find((s) => s.id === 'python')!;
  let base: string;
  let root: string;
  let prefix: string;

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-ts-')));
    root = path.join(base, 'repo');
    prefix = path.join(base, 'global');
    fs.mkdirSync(root);
    vi.stubEnv('PATH', path.join(prefix, 'bin'));
    vi.stubEnv('LSP_TRUSTED_WORKSPACES', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('finds the workspace TypeScript, including one hoisted to a parent directory', () => {
    installTypeScript(root, '7.0.2');
    const pkg = path.join(root, 'packages', 'app');
    fs.mkdirSync(pkg, { recursive: true });
    expect(findWorkspaceTypeScript(pkg)).toEqual({ version: '7.0.2', packageDir: path.join(root, 'node_modules', 'typescript') });
  });

  it('runs other languages from an installed command in an untrusted workspace', () => {
    installTypeScript(root, '7.0.2');
    const pylsp = path.join(prefix, 'bin', 'pylsp');
    fs.mkdirSync(path.dirname(pylsp), { recursive: true });
    fs.writeFileSync(pylsp, '#!/bin/sh\n', { mode: 0o755 });
    const resolved = resolveServerConfig(python, root);
    expect(resolved.command).toBe(pylsp);
    expect(resolved.initializationOptions).toBeUndefined();
  });

  describe('in a trusted workspace', () => {
    beforeEach(() => {
      vi.stubEnv('LSP_TRUSTED_WORKSPACES', root);
    });

    it('leaves other languages alone', () => {
      installTypeScript(root, '7.0.2');
      expect(resolveServerConfig(python, root)).toBe(python);
    });

    it('uses the native TypeScript 7 language server when the workspace has TypeScript 7', () => {
      installTypeScript(root, '7.0.2');
      const resolved = resolveServerConfig(builtIn, root);
      expect(resolved.command).toBe(process.execPath);
      expect(resolved.args).toEqual([path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--lsp', '--stdio']);
      expect(resolved.id).toBe('typescript');
    });

    it('keeps typescript-language-server for TypeScript 6 and older', () => {
      installTypeScript(root, '5.9.3');
      expect(resolveServerConfig(builtIn, root)).toBe(builtIn);
    });

    it('keeps typescript-language-server when the workspace has no TypeScript', () => {
      expect(resolveServerConfig(builtIn, root)).toBe(builtIn);
    });

    it('never changes a typescript server the user configured', () => {
      installTypeScript(root, '7.0.2');
      const userConfig = { ...builtIn, command: '/opt/custom/typescript-language-server' };
      expect(resolveServerConfig(userConfig, root)).toBe(userConfig);
    });
  });

  // The workspace's TypeScript is code its author chose. typescript-language-server
  // would load it too, unless told which tsserver to use.
  describe('in an untrusted workspace', () => {
    const tsserverOf = (config: LSPServerConfig): unknown =>
      (config.initializationOptions as { tsserver?: { path?: unknown } } | undefined)?.tsserver?.path;
    const installedTsserver = (): string => path.join(prefix, 'lib', 'node_modules', 'typescript', 'lib', 'tsserver.js');

    it.each(['5.9.3', '7.0.2'])('runs the installed tsserver instead of the workspace TypeScript %s', (version) => {
      installTypeScript(root, version);
      installGlobally(prefix, { typescript: '6.0.3', languageServer: true });

      const resolved = resolveServerConfig(builtIn, root);

      expect(resolved.command).toBe(path.join(prefix, 'bin', 'typescript-language-server'));
      expect(tsserverOf(resolved)).toBe(installedTsserver());
    });

    it('runs the installed native server when only TypeScript 7 is installed', () => {
      installTypeScript(root, '7.0.2');
      installGlobally(prefix, { typescript: '7.1.0', languageServer: true });

      const resolved = resolveServerConfig(builtIn, root);

      expect(resolved.command).toBe(process.execPath);
      expect(resolved.args).toEqual([path.join(prefix, 'lib', 'node_modules', 'typescript', 'bin', 'tsc'), '--lsp', '--stdio']);
    });

    it.each([
      'node_modules/typescript/lib',
      '.vscode/pnpify/typescript/lib',
      '.yarn/sdks/typescript/lib',
      '.pnpm/sdks/typescript/lib',
    ])('refuses to start when only the workspace has TypeScript, in %s', (lib) => {
      fs.mkdirSync(path.join(root, lib), { recursive: true });
      const pkg = path.join(root, 'packages', 'app');
      fs.mkdirSync(pkg, { recursive: true });
      installGlobally(prefix, { languageServer: true });

      expect(() => resolveServerConfig(builtIn, pkg)).toThrow(expect.objectContaining({
        code: LSPErrorCode.SERVER_START_FAILED,
        suggestion: expect.stringContaining('LSP_TRUSTED_WORKSPACES') as unknown,
      }));
    });

    it('adds no TypeScript path when there is no TypeScript anywhere', () => {
      installGlobally(prefix, { languageServer: true });
      expect(tsserverOf(resolveServerConfig(builtIn, root))).toBeUndefined();
    });

    it('does not take a relative PATH entry for an installation', () => {
      installTypeScript(root, '5.9.3');
      // This repository has node_modules/.bin/tsc, so the relative entry would match
      vi.stubEnv('PATH', ['', 'node_modules/.bin', path.join(prefix, 'bin')].join(path.delimiter));
      installGlobally(prefix, { typescript: '6.0.3' });
      fs.writeFileSync(path.join(prefix, 'bin', 'typescript-language-server'), '', { mode: 0o755 });
      expect(tsserverOf(resolveServerConfig(builtIn, root))).toBe(installedTsserver());
    });

    it('does not take the workspace TypeScript for an installation when its bin directory is on PATH', () => {
      // npx puts the project's node_modules/.bin first on PATH
      const bin = path.join(root, 'node_modules', '.bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.symlinkSync(path.join(installTypeScript(root, '5.9.3'), 'bin', 'tsc'), path.join(bin, 'tsc'));
      installGlobally(prefix, { languageServer: true });
      vi.stubEnv('PATH', [bin, path.join(prefix, 'bin')].join(path.delimiter));

      expect(() => resolveServerConfig(builtIn, root)).toThrow(expect.objectContaining({ code: LSPErrorCode.SERVER_START_FAILED }));
    });

    it('does not take the TypeScript of the repository around the workspace for an installation', () => {
      const app = path.join(root, 'packages', 'app');
      const bin = path.join(root, 'node_modules', '.bin');
      fs.mkdirSync(path.join(root, '.git'));
      fs.mkdirSync(app, { recursive: true });
      fs.mkdirSync(bin, { recursive: true });
      fs.symlinkSync(path.join(installTypeScript(root, '5.9.3'), 'bin', 'tsc'), path.join(bin, 'tsc'));
      installGlobally(prefix, { languageServer: true });
      vi.stubEnv('PATH', [bin, path.join(prefix, 'bin')].join(path.delimiter));

      expect(() => resolveServerConfig(builtIn, app)).toThrow(expect.objectContaining({ code: LSPErrorCode.SERVER_START_FAILED }));
    });

    it('also protects a typescript-language-server the user configured, keeping its options', () => {
      installTypeScript(root, '5.9.3');
      installGlobally(prefix, { typescript: '6.0.3', languageServer: true });
      const command = path.join(prefix, 'bin', 'typescript-language-server');
      const userConfig = { ...builtIn, command, initializationOptions: { locale: 'it', tsserver: { logVerbosity: 'off' } } };

      const resolved = resolveServerConfig(userConfig, root);

      expect(resolved.command).toBe(command);
      expect(resolved.initializationOptions).toEqual({
        locale: 'it',
        tsserver: { logVerbosity: 'off', path: installedTsserver() },
      });
    });

    it.each(['lib/tsserver.js', 'lib', ''])('keeps a configured tsserver path that names an installed package: %j', (inside) => {
      installTypeScript(root, '5.9.3');
      installGlobally(prefix, { typescript: '6.0.3', languageServer: true });
      const chosen = installTypeScript(path.join(base, 'chosen'), '5.4.2');
      const userConfig = { ...builtIn, initializationOptions: { tsserver: { path: path.join(chosen, inside) } } };
      expect(tsserverOf(resolveServerConfig(userConfig, root))).toBe(path.join(chosen, 'lib', 'tsserver.js'));
    });

    // typescript-language-server falls back to the workspace's TypeScript when
    // the configured path is unusable, and resolves a relative one against it.
    it.each(['/gone/typescript/lib/tsserver.js', 'node_modules/typescript/lib/tsserver.js', 'tsserver'])(
      'replaces a configured tsserver path that would lead to the workspace: %s',
      (configured) => {
        installTypeScript(root, '5.9.3');
        installGlobally(prefix, { typescript: '6.0.3', languageServer: true });
        const userConfig = { ...builtIn, initializationOptions: { tsserver: { path: configured } } };
        expect(tsserverOf(resolveServerConfig(userConfig, root))).toBe(installedTsserver());
      }
    );

    // Resolved against the workspace by typescript-language-server
    it.each(['path', 'fallbackPath'])('drops a relative tsserver.%s when there is no installed TypeScript', (option) => {
      installGlobally(prefix, { languageServer: true });
      const tools = installTypeScript(path.join(root, 'tools'), '5.9.3');
      const configured = path.relative(root, path.join(tools, 'lib', 'tsserver.js'));
      const userConfig = { ...builtIn, initializationOptions: { locale: 'it', tsserver: { [option]: configured, trace: 'off' } } };
      expect(resolveServerConfig(userConfig, root).initializationOptions).toEqual({ locale: 'it', tsserver: { trace: 'off' } });
    });

    it('uses a configured fallback path that names an installed package, after an installed TypeScript', () => {
      installTypeScript(root, '5.9.3');
      installGlobally(prefix, { languageServer: true });
      const fallback = path.join(installTypeScript(path.join(base, 'chosen'), '5.4.2'), 'lib', 'tsserver.js');
      const userConfig = { ...builtIn, initializationOptions: { tsserver: { fallbackPath: fallback } } };
      expect(tsserverOf(resolveServerConfig(userConfig, root))).toBe(fallback);

      installGlobally(prefix, { typescript: '6.0.3' });
      expect(tsserverOf(resolveServerConfig(userConfig, root))).toBe(installedTsserver());
    });

    it('changes only the search path of another server the user configured', () => {
      installTypeScript(root, '7.0.2');
      const userConfig = { ...builtIn, command: '/opt/custom/vtsls' };
      expect(resolveServerConfig(userConfig, root)).toEqual({ ...userConfig, env: { PATH: path.join(prefix, 'bin') } });
    });
  });
});
