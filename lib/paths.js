// Single source of truth for every path + marker the installer/uninstaller use.
// Tests override the whole tree by setting CLAUDE_CONFIG_DIR to a temp dir.
import os from 'node:os';
import path from 'node:path';

export function resolveConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

export function paths(configDir = resolveConfigDir()) {
  const hookdir = path.join(configDir, 'hooks', 'caveman');
  return {
    configDir,
    settings: path.join(configDir, 'settings.json'),
    bak: path.join(configDir, 'settings.json.bak'),
    hookdir,
    flag: path.join(configDir, '.caveman-mode'),
    lock: path.join(configDir, '.caveman-install.lock'),
    flagLib: path.join(hookdir, 'caveman-flag.sh'),
    sessionHook: path.join(hookdir, 'caveman-session-start.sh'),
    promptHook: path.join(hookdir, 'caveman-user-prompt-submit.sh'),
  };
}

// Author-scoped markers: matched as a PATH SEGMENT inside a hook command string,
// so a coincidental bare-token substring elsewhere can never match.
export const MARK_SS = '/caveman/caveman-session-start.sh';
export const MARK_UPS = '/caveman/caveman-user-prompt-submit.sh';

export const MODES = ['off', 'lite', 'full', 'ultra'];
export const DEFAULT_MODE = 'lite';
