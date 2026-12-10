// posix_spawn for CLI runs (invariant 11). Every spawn closes all descriptors by default (POSIX_SPAWN_CLOEXEC_DEFAULT)
// apart from the three pipes it maps to 0, 1 and 2, starts its own process group (POSIX_SPAWN_SETPGROUP, pgid = pid)
// so Stop can signal the whole tree, resets signal handling, and fchdir()s into a verified folder descriptor rather
// than a path. The environment is passed whole; nothing is inherited from the runner.

import Darwin
import Foundation

public struct SpawnedProcess: Sendable {
    public let pid: pid_t
    /// Write end of the child's stdin (the runner closes it after the prompt).
    public let stdin: Int32
    public let stdout: Int32
    public let stderr: Int32
}

public enum Spawner {
    /// Spawn `executable` with `arguments` (argv, including argv[0]) and exactly `environment`.
    /// - Parameter directoryFD: when given, the child fchdir()s into it before exec.
    public static func spawn(executable: String, arguments: [String], environment: [String: String], directoryFD: Int32?) throws(RunProblem) -> SpawnedProcess {
        guard executable.hasPrefix("/"), !arguments.isEmpty else { throw .spawnFailed }
        for (key, value) in environment where key.isEmpty || key.contains("=") || key.utf8.contains(0) || value.utf8.contains(0) {
            throw .spawnFailed
        }
        guard !arguments.contains(where: { $0.utf8.contains(0) }) else { throw .spawnFailed }

        var input: [Int32] = [-1, -1], output: [Int32] = [-1, -1], errors: [Int32] = [-1, -1]
        guard pipe(&input) == 0 else { throw .spawnFailed }
        guard pipe(&output) == 0 else { closeAll(input); throw .spawnFailed }
        guard pipe(&errors) == 0 else { closeAll(input + output); throw .spawnFailed }
        for fd in input + output + errors { _ = fcntl(fd, F_SETFD, FD_CLOEXEC) }
        // A child that exits before reading its prompt must not SIGPIPE the runner.
        _ = fcntl(input[1], F_SETNOSIGPIPE, 1)

        var actions: posix_spawn_file_actions_t?
        var attributes: posix_spawnattr_t?
        posix_spawn_file_actions_init(&actions)
        posix_spawnattr_init(&attributes)
        defer {
            posix_spawn_file_actions_destroy(&actions)
            posix_spawnattr_destroy(&attributes)
        }
        posix_spawn_file_actions_adddup2(&actions, input[0], 0)
        posix_spawn_file_actions_adddup2(&actions, output[1], 1)
        posix_spawn_file_actions_adddup2(&actions, errors[1], 2)
        if let directoryFD { posix_spawn_file_actions_addfchdir_np(&actions, directoryFD) }

        let flags = POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK
        posix_spawnattr_setflags(&attributes, Int16(flags))
        posix_spawnattr_setpgroup(&attributes, 0)
        var noMask = sigset_t()
        sigemptyset(&noMask)
        posix_spawnattr_setsigmask(&attributes, &noMask)
        var defaults = sigset_t()
        sigemptyset(&defaults)
        for signal in [SIGPIPE, SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGCHLD, SIGUSR1, SIGUSR2, SIGALRM, SIGTSTP, SIGTTIN, SIGTTOU] { sigaddset(&defaults, signal) }
        posix_spawnattr_setsigdefault(&attributes, &defaults)

        let argv = arguments.map { strdup($0) } + [nil]
        let envp = environment.sorted { $0.key < $1.key }.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer {
            argv.forEach { free($0) }
            envp.forEach { free($0) }
        }
        var pid: pid_t = 0
        let status = posix_spawn(&pid, executable, &actions, &attributes, argv, envp)
        close(input[0])
        close(output[1])
        close(errors[1])
        guard status == 0 else {
            closeAll([input[1], output[0], errors[0]])
            throw .spawnFailed
        }
        return SpawnedProcess(pid: pid, stdin: input[1], stdout: output[0], stderr: errors[0])
    }

    /// Run a short command to completion and return its stdout (at most `limit` bytes). stderr is discarded. The whole
    /// process group is killed after `timeout`.
    public static func capture(executable: String, arguments: [String], environment: [String: String], directory: String?, timeout: TimeInterval, limit: Int) throws(RunProblem) -> Data {
        var directoryFD: Int32?
        if let directory {
            let fd = open(directory, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
            if fd >= 0 { directoryFD = fd }
        }
        defer { if let directoryFD { close(directoryFD) } }
        let process = try spawn(executable: executable, arguments: arguments, environment: environment, directoryFD: directoryFD)
        close(process.stdin)
        let deadline = DispatchTime.now() + timeout
        let killer = DispatchWorkItem { _ = kill(-process.pid, SIGKILL) }
        DispatchQueue.global().asyncAfter(deadline: deadline, execute: killer)
        let stderrDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            drain(process.stderr)
            stderrDone.signal()
        }
        var collected = Data()
        var buffer = [UInt8](repeating: 0, count: 16 * 1024)
        while true {
            let count = read(process.stdout, &buffer, buffer.count)
            if count <= 0 { break }
            if collected.count < limit { collected.append(contentsOf: buffer[0..<min(count, limit - collected.count)]) }
        }
        close(process.stdout)
        stderrDone.wait()
        var status: Int32 = 0
        while waitpid(process.pid, &status, 0) < 0 && errno == EINTR {}
        killer.cancel()
        return collected
    }

    /// Read and discard until end of file, then close.
    static func drain(_ fd: Int32) {
        var buffer = [UInt8](repeating: 0, count: 16 * 1024)
        while read(fd, &buffer, buffer.count) > 0 {}
        close(fd)
    }

    static func closeAll(_ fds: [Int32]) { fds.filter { $0 >= 0 }.forEach { close($0) } }
}
