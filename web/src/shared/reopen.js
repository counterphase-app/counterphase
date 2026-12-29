/**
 * How a person gets back in. The server says which command reaches it, the way it was started; `counterphase` alone may
 * not be on the PATH. A page that never heard from a server cannot know it.
 */
export const runIt = (command) => (command ? `run: ${command}` : 'run the command you started it with');
export const reopenInstruction = (command) => `Open Counterphase again: say 'Open Counterphase' to your agent, or ${runIt(command)}`;
