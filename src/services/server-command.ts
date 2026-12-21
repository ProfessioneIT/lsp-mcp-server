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
import type { LSPServerConfig } from '../types.js';
import { LSPError, LSPErrorCode } from '../types.js';
import { DEFAULT_ROOT_MARKERS, ENV, INSTALL_COMMANDS } from '../constants.js';
import { isWithinDirectory } from '../utils/uri.js';
import { includesMarker } from '../utils/workspace.js';

/** Search path for a server when the user's has no usable entry */
const SYSTEM_SEARCH_PATH = process.platform === 'win32'
  ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  : ['/usr/bin', '/bin'].join(path.delimiter);

/**
 * List the directories that hold the project around a workspace: the workspace
 * itself, the directory the MCP client opened, and every directory above them
 * that looks like a project. The `node_modules` above them count even without
 * a marker, because npm puts the commands in all of them on PATH.
 *
 * The home directory and its parents are left out even if they qualify (a
 * client opened there, or dotfiles kept in git): they also hold the commands
 * the user installed.
 */
function getProjectDirs(workspaceRoot: string): string[] {
  const home = os.homedir();
  const starts = [path.resolve(workspaceRoot), process.cwd()];
  const dirs: string[] = [];
  for (const start of starts) {
    for (let dir = start; !(path.isAbsolute(home) && isWithinDirectory(home, dir)); dir = path.dirname(dir)) {
      dirs.push(path.join(dir, 'node_modules'));
      if (dir === start || isMarkedAsProject(dir)) {
        dirs.push(dir);
      }
      if (dir === path.dirname(dir)) {
        break;
      }
    }
  }
  return dirs;
}

function isMarkedAsProject(dir: string): boolean {
  // Look for plain names directly: a directory can be entered without being listable
  if (DEFAULT_ROOT_MARKERS.some((marker) => fs.existsSync(path.join(dir, marker)))) {
    return true;
  }
  try {
    return includesMarker(fs.readdirSync(dir), DEFAULT_ROOT_MARKERS);
  } catch {
    return false;
  }
}

/** Check whether a path, or what it links to, belongs to the project around a workspace. */
export function isInProject(target: string, workspaceRoot: string): boolean {
  return isInAny(target, getProjectDirs(workspaceRoot));
}

function isInAny(target: string, dirs: string[]): boolean {
  return dirs.some((dir) => {
    const relative = path.relative(dir, target);
    const isBelow = relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    return isBelow || isWithinDirectory(target, dir);
  });
}

/**
 * Get a server's search path without the entries that belong to the project.
 * Empty and relative entries do too: servers start in the workspace. For the
 * same reason the result is never empty, which would mean that directory.
 */
export function getInstalledSearchPath(config: LSPServerConfig, workspaceRoot: string): string {
  const projectDirs = getProjectDirs(workspaceRoot);
  return (config.env?.PATH ?? process.env.PATH ?? '')
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry) && !isInAny(entry, projectDirs))
    .join(path.delimiter) || SYSTEM_SEARCH_PATH;
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Find an installed command on a search path from getInstalledSearchPath(). */
export function findInstalledCommand(command: string, searchPath: string, workspaceRoot: string): string | null {
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of searchPath.split(path.delimiter)) {
    for (const extension of extensions) {
      const candidate = path.join(dir, command + extension);
      if (path.isAbsolute(dir) && isExecutable(candidate) && !isInProject(candidate, workspaceRoot)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Make a server in an untrusted workspace run an installed command.
 *
 * The command is looked up here instead of by spawn(), so that what runs is
 * the file that was checked: spawn() follows relative PATH entries into the
 * workspace, and on Windows looks there first. The server gets the same
 * reduced PATH, for the commands it starts itself (`#!/usr/bin/env node`).
 *
 * An absolute command is kept wherever it is: the user named that very file.
 */
export function useInstalledCommand(config: LSPServerConfig, workspaceRoot: string): LSPServerConfig {
  const searchPath = getInstalledSearchPath(config, workspaceRoot);
  const env = { ...config.env, PATH: searchPath };
  if (path.isAbsolute(config.command)) {
    return { ...config, env };
  }

  if (path.basename(config.command) !== config.command) {
    throw new LSPError(
      LSPErrorCode.SERVER_START_FAILED,
      `Not running ${config.command} from ${workspaceRoot}: the workspace is not trusted`,
      `Configure an absolute command path. Or, only if the user trusts this project's code, they can add its directory to ${ENV.TRUSTED_WORKSPACES} in their MCP client configuration.`,
      { server_id: config.id }
    );
  }

  const command = findInstalledCommand(config.command, searchPath, workspaceRoot);
  if (!command) {
    const installCommand = INSTALL_COMMANDS[config.id] ?? `Install ${config.command} manually`;
    throw new LSPError(
      LSPErrorCode.SERVER_NOT_FOUND,
      `Failed to start language server: ${config.command}`,
      `Install it with: ${installCommand}. Commands provided by an untrusted project are not used.`,
      { server_id: config.id, install_command: installCommand }
    );
  }
  return { ...config, command, env };
}
