/** Update an installed Counterphase. The work is done by the installer that came with this version. */
import { CounterphaseError } from '../errors.mjs';
import { findInstallRoot } from './running-server.mjs';

export const usage = 'counterphase update             Check for a new version, then install it after you agree';

export async function run({ argv }) {
  if (!(await findInstallRoot(import.meta.url))) {
    throw new CounterphaseError('This copy runs from a plugin or source folder and is updated there. Only an installed Counterphase updates itself.', 'not_installed');
  }
  // Present in an installed version only. A static import would break the other commands elsewhere.
  const { runInstaller } = await import('../../../packaging/plugin/installer.mjs');
  process.exitCode = await runInstaller(['update', ...argv]);
}
