import type { InstallSpec } from '../../../installs/main/install';
import pin from './pin.json';

// Codex's CLI (ADR-0039): `codex` on the PATH, at the oldest compatible app-server version or newer.
// The app's copy includes the tools beside Codex's binary for macOS on Apple silicon.
export const codexInstall: InstallSpec = {
  provider: 'codex-cli',
  command: 'codex',
  oldest: '0.171.0',
  // As in `codex-cli 0.171.0`.
  version: (output) => /codex-cli (\d+\.\d+\.\d+\S*)/.exec(output)?.[1] ?? null,
  pin,
};
