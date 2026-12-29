/** For tests that start a program behind the wall of this system. */
import { wallProblem } from '../server/modules/ai/guarded-program.mjs';

export const problem = await wallProblem();
export const behindWall = { skip: problem || false };

const REFUSED = ['ENOENT', 'EACCES', 'EROFS', 'EBUSY', 'EPERM', 'ENOTDIR', 'EXDEV'];
/** macOS always answers EPERM. On Linux most of it is not even there. */
export const asOnMac = (answer) => (process.platform === 'linux' && REFUSED.includes(answer) ? 'EPERM' : answer);
