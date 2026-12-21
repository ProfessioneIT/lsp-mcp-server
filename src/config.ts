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

import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import type { Config, LSPServerConfig } from './types.js';
import { DEFAULT_CONFIG, DEFAULT_SERVERS, ENV } from './constants.js';
import { isWorkspaceConfigurationMap } from './config/workspace-settings.js';
import { parseMinify } from './utils/json.js';
import { logger } from './utils/logger.js';
import { isTrustedWorkspace } from './utils/trusted-workspaces.js';
import { isFile } from './utils/uri.js';

// ============================================================================
// Configuration Loading
// ============================================================================

/**
 * Configuration file locations (in order of priority).
 *
 * A config file names commands to run. MCP clients start this server inside
 * the project they opened, so files in the current directory belong to whoever
 * wrote that project, and are used only if the user trusts it.
 */
async function getConfigPaths(): Promise<string[]> {
  const home = os.homedir();
  // The XDG spec says to ignore an empty or relative value; following it would
  // read the config from the current directory.
  const xdgEnv = process.env.XDG_CONFIG_HOME;
  const xdgConfig = xdgEnv && path.isAbsolute(xdgEnv) ? xdgEnv : path.join(home, '.config');

  const userPaths = [
    // XDG config directory
    path.join(xdgConfig, 'lsp-mcp', 'config.json'),
    // Home directory
    path.join(home, '.lsp-mcp.json'),
  ].filter((configPath) => path.isAbsolute(configPath));

  const cwd = process.cwd();
  const projectPaths = [path.join(cwd, '.lsp-mcp.json'), path.join(cwd, 'lsp-mcp.json')]
    .filter((configPath) => !userPaths.includes(configPath));

  if (isTrustedWorkspace(cwd)) {
    return [...projectPaths, ...userPaths];
  }

  for (const configPath of projectPaths) {
    if (await isFile(configPath)) {
      logger.warn(
        `Ignoring ${configPath}: a project's configuration can run commands. ` +
        `If you trust this project, add its directory to ${ENV.TRUSTED_WORKSPACES} in your MCP client configuration.`
      );
    }
  }
  return userPaths;
}

/**
 * Try to read a JSON file.
 */
async function tryReadJson(filePath: string): Promise<unknown | null> {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/**
 * Merge server configurations.
 * User servers override built-in servers with the same ID.
 */
function mergeServers(
  builtIn: LSPServerConfig[],
  user: LSPServerConfig[]
): LSPServerConfig[] {
  const merged = new Map<string, LSPServerConfig>();

  // Add built-in servers
  for (const server of builtIn) {
    merged.set(server.id, server);
  }

  // Override/add user servers
  for (const server of user) {
    merged.set(server.id, server);
  }

  return Array.from(merged.values());
}

/**
 * Validate a server configuration.
 */
function validateServerConfig(server: unknown): server is LSPServerConfig {
  if (!server || typeof server !== 'object') {
    return false;
  }

  const s = server as Record<string, unknown>;
  return (
    typeof s.id === 'string' &&
    Array.isArray(s.extensions) &&
    s.extensions.every((e) => typeof e === 'string') &&
    Array.isArray(s.languageIds) &&
    s.languageIds.every((l) => typeof l === 'string') &&
    typeof s.command === 'string' &&
    Array.isArray(s.args) &&
    s.args.every((a) => typeof a === 'string') &&
    (s.workspaceConfigurations === undefined ||
      isWorkspaceConfigurationMap(s.workspaceConfigurations))
  );
}

/**
 * Load configuration from file or environment.
 */
export async function loadConfig(): Promise<Config> {
  const config: Config = {
    ...DEFAULT_CONFIG,
    servers: [...DEFAULT_SERVERS],
  };

  // Try to load config file
  const configPaths = await getConfigPaths();
  let userConfig: Record<string, unknown> | null = null;

  for (const configPath of configPaths) {
    const loaded = await tryReadJson(configPath);
    if (loaded && typeof loaded === 'object') {
      userConfig = loaded as Record<string, unknown>;
      break;
    }
  }

  // Apply user configuration
  if (userConfig) {
    // Merge servers
    if (Array.isArray(userConfig.servers)) {
      const validServers = userConfig.servers.filter(validateServerConfig);
      config.servers = mergeServers(DEFAULT_SERVERS, validServers);
    }

    // Apply other settings
    if (typeof userConfig.requestTimeout === 'number') {
      config.requestTimeout = userConfig.requestTimeout;
    }

    if (typeof userConfig.autoStart === 'boolean') {
      config.autoStart = userConfig.autoStart;
    }

    if (typeof userConfig.logLevel === 'string') {
      const level = userConfig.logLevel as string;
      if (['debug', 'info', 'warn', 'error'].includes(level)) {
        config.logLevel = level as Config['logLevel'];
      }
    }

    if (typeof userConfig.idleTimeout === 'number') {
      config.idleTimeout = userConfig.idleTimeout;
    }

    config.minify = parseMinify(userConfig.minify);
  }

  // Environment variable overrides.
  // Standardised on the LSP_* prefix (matches README + ENV constants).
  // The legacy LSP_MCP_* names are still honoured but should be considered deprecated.
  const envLogLevel = process.env.LSP_LOG_LEVEL ?? process.env.LSP_MCP_LOG_LEVEL;
  if (envLogLevel && ['debug', 'info', 'warn', 'error'].includes(envLogLevel)) {
    config.logLevel = envLogLevel as Config['logLevel'];
  }

  const envTimeout = process.env.LSP_REQUEST_TIMEOUT ?? process.env.LSP_MCP_REQUEST_TIMEOUT;
  if (envTimeout) {
    const timeout = parseInt(envTimeout, 10);
    if (!isNaN(timeout) && timeout > 0) {
      config.requestTimeout = timeout;
    }
  }

  return config;
}

/**
 * Get server config by ID.
 */
export function getServerConfig(
  config: Config,
  serverId: string
): LSPServerConfig | undefined {
  return config.servers.find((s) => s.id === serverId);
}

/**
 * Find server config by file extension.
 */
export function findServerByExtension(
  config: Config,
  extension: string
): LSPServerConfig | undefined {
  return config.servers.find((s) => s.extensions.includes(extension));
}

/**
 * Find server config by language ID.
 */
export function findServerByLanguageId(
  config: Config,
  languageId: string
): LSPServerConfig | undefined {
  return config.servers.find((s) => s.languageIds.includes(languageId));
}
