import {
  accessSync,
  constants,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

export const PAUSE_FLAG_FILE_NAME = 'paused';

function envIsTruthy(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  if (
    value.length === 0 ||
    value === 'false' ||
    value === '0' ||
    value === 'no' ||
    value === 'off'
  ) {
    return false;
  }
  return true;
}

export class PauseSwitch {
  private readonly stateDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly flagPath: string;

  constructor(stateDir: string, env: NodeJS.ProcessEnv = process.env) {
    this.stateDir = resolve(stateDir);
    this.env = env;
    this.flagPath = join(this.stateDir, PAUSE_FLAG_FILE_NAME);
  }

  isPaused(): boolean {
    if (envIsTruthy(this.env['AGENT_PAUSED'])) return true;
    try {
      accessSync(this.flagPath, constants.F_OK);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  }

  pause(): void {
    mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(this.flagPath, 'paused\n', { encoding: 'utf8', mode: 0o600 });
  }

  resume(): void {
    rmSync(this.flagPath, { force: true });
  }
}
