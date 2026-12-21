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
import * as path from 'node:path';
import type { LSPServerConfig } from '../types.js';
import { LSPError, LSPErrorCode } from '../types.js';
import { DEFAULT_SERVERS, ENV, INSTALL_COMMANDS } from '../constants.js';
import { logger } from '../utils/logger.js';
import { isTrustedWorkspace } from '../utils/trusted-workspaces.js';
import { findInstalledCommand, getInstalledSearchPath, isInProject, useInstalledCommand } from './server-command.js';

/** First TypeScript major version that ships a native language server instead of tsserver */
export const NATIVE_TYPESCRIPT_MIN_MAJOR = 7;

/** Where typescript-language-server looks for a workspace's TypeScript, in every parent directory */
const WORKSPACE_TYPESCRIPT_FOLDERS = [
  'node_modules/typescript/lib',
  '.vscode/pnpify/typescript/lib',
  '.yarn/sdks/typescript/lib',
  '.pnpm/sdks/typescript/lib',
];

interface TypeScriptPackage {
  version: string;
  packageDir: string;
}

/**
 * Find the TypeScript package a workspace uses, walking up the node_modules
 * directories like Node's module resolution (so hoisted installs in monorepos
 * are found too).
 */
export function findWorkspaceTypeScript(workspaceRoot: string): TypeScriptPackage | null {
  let dir = path.resolve(workspaceRoot);
  for (;;) {
    const packageDir = path.join(dir, 'node_modules', 'typescript');
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf-8')) as { version?: unknown };
      if (typeof pkg.version === 'string') {
        return { version: pkg.version, packageDir };
      }
    } catch {
      // Not installed here; keep walking up
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/**
 * Find a folder in or above a workspace that typescript-language-server would
 * load TypeScript from.
 */
function findWorkspaceTypeScriptFolder(workspaceRoot: string): string | null {
  let dir = path.resolve(workspaceRoot);
  for (;;) {
    const found = WORKSPACE_TYPESCRIPT_FOLDERS.map((folder) => path.join(dir, folder)).find((folder) => fs.existsSync(folder));
    if (found) {
      return found;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/**
 * List the TypeScript packages the user installed: the one next to the
 * language server, then the one that provides `tsc`.
 */
function findInstalledTypeScripts(config: LSPServerConfig, workspaceRoot: string): TypeScriptPackage[] {
  const searchPath = getInstalledSearchPath(config, workspaceRoot);
  const commands = [
    path.isAbsolute(config.command) ? config.command : findInstalledCommand(config.command, searchPath, workspaceRoot),
    findInstalledCommand('tsc', searchPath, workspaceRoot),
  ];
  const packages: TypeScriptPackage[] = [];
  for (const command of commands) {
    if (command && fs.existsSync(command)) {
      // npm links commands to their package on Unix; other installs put a script near node_modules
      const typescript = findWorkspaceTypeScript(path.dirname(fs.realpathSync(command)));
      if (typescript && !isInProject(typescript.packageDir, workspaceRoot)) {
        packages.push(typescript);
      }
    }
  }
  return packages;
}

/**
 * Find the tsserver a configured path leads to: the file itself, or the one of
 * the package around it. Returns null for a path that typescript-language-server
 * would give up on, or resolve against the workspace.
 */
function findConfiguredTsserver(configured: unknown): string | null {
  if (typeof configured !== 'string' || !path.isAbsolute(configured) || !fs.existsSync(configured)) {
    return null;
  }
  const target = fs.realpathSync(configured);
  for (let dir = target; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      const tsserver = path.join(dir, 'lib', 'tsserver.js');
      return fs.existsSync(tsserver) ? tsserver : null;
    }
  }
  return null;
}

/**
 * Get the configuration that runs a package's own language server, or null if
 * the package does not have one.
 */
function useNativeServer(config: LSPServerConfig, typescript: TypeScriptPackage, workspaceRoot: string): LSPServerConfig | null {
  const tscScript = path.join(typescript.packageDir, 'bin', 'tsc');
  if (!(Number.parseInt(typescript.version, 10) >= NATIVE_TYPESCRIPT_MIN_MAJOR) || !fs.existsSync(tscScript)) {
    return null;
  }

  logger.info(`Using the TypeScript ${typescript.version} native language server`, { workspaceRoot });
  // Run the package's tsc script with this Node, so PATH and the exec bit do not matter
  return { ...config, command: process.execPath, args: [tscScript, '--lsp', '--stdio'] };
}

/**
 * Keep a server from running the TypeScript found in an untrusted workspace.
 *
 * typescript-language-server prefers the workspace's tsserver over any other,
 * so name the configured or installed one explicitly. If there is none to
 * name, refuse to start rather than let it run the workspace's.
 */
function useInstalledTypeScript(config: LSPServerConfig, workspaceRoot: string, isBuiltIn: boolean): LSPServerConfig {
  if (path.parse(config.command).name !== 'typescript-language-server') {
    return config;
  }

  const { path: configured, fallbackPath, ...tsserverOptions } =
    (config.initializationOptions?.tsserver ?? {}) as Record<string, unknown>;
  const installed = findInstalledTypeScripts(config, workspaceRoot);
  const tsserver = findConfiguredTsserver(configured) ??
    installed.map(({ packageDir }) => path.join(packageDir, 'lib', 'tsserver.js')).find((file) => fs.existsSync(file)) ??
    findConfiguredTsserver(fallbackPath);
  if (tsserver) {
    return {
      ...config,
      initializationOptions: { ...config.initializationOptions, tsserver: { ...tsserverOptions, path: tsserver } },
    };
  }
  if (isBuiltIn) {
    for (const typescript of installed) {
      const native = useNativeServer(config, typescript, workspaceRoot);
      if (native) {
        return native;
      }
    }
  }

  const workspaceFolder = findWorkspaceTypeScriptFolder(workspaceRoot);
  if (workspaceFolder) {
    const installCommand = INSTALL_COMMANDS.typescript!;
    throw new LSPError(
      LSPErrorCode.SERVER_START_FAILED,
      `Not running the TypeScript in ${workspaceFolder}: the workspace is not trusted, and no installed TypeScript was found to use instead`,
      `Install TypeScript outside the project with: ${installCommand}. ` +
      `Or, only if the user trusts this project's code, they can add its directory to ${ENV.TRUSTED_WORKSPACES} in their MCP client configuration.`,
      { server_id: config.id, install_command: installCommand }
    );
  }
  // Neither configured path is usable; the language server would still try them in the workspace
  return configured === undefined && fallbackPath === undefined
    ? config
    : { ...config, initializationOptions: { ...config.initializationOptions, tsserver: tsserverOptions } };
}

/**
 * Pick the concrete server configuration for a workspace.
 *
 * TypeScript 7 no longer ships tsserver, which typescript-language-server
 * requires; instead `tsc --lsp --stdio` runs its own language server. For the
 * built-in `typescript` server, a trusted workspace whose TypeScript is 7 or
 * newer therefore gets that server.
 *
 * What a workspace contains is code its author chose, so in an untrusted
 * workspace only commands and a TypeScript the user installed are run. This
 * also covers servers configured by the user, whose configuration is never
 * changed in a trusted workspace.
 */
export function resolveServerConfig(config: LSPServerConfig, workspaceRoot: string): LSPServerConfig {
  const isBuiltIn = config.id === 'typescript' && DEFAULT_SERVERS.includes(config);
  if (!isTrustedWorkspace(workspaceRoot)) {
    return useInstalledCommand(useInstalledTypeScript(config, workspaceRoot, isBuiltIn), workspaceRoot);
  }

  const typescript = isBuiltIn ? findWorkspaceTypeScript(workspaceRoot) : null;
  return (typescript && useNativeServer(config, typescript, workspaceRoot)) ?? config;
}
