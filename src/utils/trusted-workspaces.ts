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

import * as path from 'node:path';
import { ENV } from '../constants.js';
import { isWithinDirectory } from './uri.js';

/**
 * Check whether the user trusts the code in a directory.
 *
 * Trust comes only from LSP_TRUSTED_WORKSPACES, which the user sets in the MCP
 * client configuration: a list of absolute directories, separated like PATH,
 * each covering everything below it. A project must never be able to grant it
 * to itself, so do not read it from a file in the project.
 *
 * Relative entries are ignored, because they would follow the directory the
 * MCP client happened to open. Symlinks are resolved on both sides.
 */
export function isTrustedWorkspace(dir: string): boolean {
  const trusted = (process.env[ENV.TRUSTED_WORKSPACES] ?? '').split(path.delimiter);
  return trusted.some((entry) => path.isAbsolute(entry) && isWithinDirectory(dir, entry));
}
