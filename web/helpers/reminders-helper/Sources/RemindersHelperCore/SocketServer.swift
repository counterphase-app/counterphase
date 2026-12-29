import Darwin
import Foundation

public enum SocketServerError: Error, Sendable {
    case invalidSocketPath(String)
    case insecureDirectory(String)
    case bindFailed(Int32)
    case listenFailed(Int32)
}

/// Local Unix domain socket server:
/// - Verifies parent directory is 0700 and owned by current user.
/// - Binds socket with mode 0600.
/// - Checks `getpeereid` on every connection (same UID only).
/// - Exits cleanly after `idleTimeoutSeconds` (default 60s) of inactivity.
public final class UnixSocketServer: @unchecked Sendable {
    public let socketPath: String
    private let dispatcher: HelperDispatcher
    private let idleTimeoutSeconds: TimeInterval
    private let maxRequestBytes = 64 * 1024

    private let lock = NSLock()
    private var serverFd: Int32 = -1
    private var stopped = false
    private var lastActivity = Date()

    public init(
        socketPath: String,
        dispatcher: HelperDispatcher,
        idleTimeoutSeconds: TimeInterval = 60.0
    ) {
        self.socketPath = socketPath
        self.dispatcher = dispatcher
        self.idleTimeoutSeconds = max(0.05, idleTimeoutSeconds)
    }

    /// Validates that the socket's parent directory exists, is owned by this user, and has mode 0700.
    public static func validateParentDirectory(for socketPath: String) throws {
        let parent = (socketPath as NSString).deletingLastPathComponent
        guard !parent.isEmpty else {
            throw SocketServerError.invalidSocketPath("Socket path has no parent folder.")
        }
        var st = stat()
        guard lstat(parent, &st) == 0 else {
            throw SocketServerError.insecureDirectory("Socket folder does not exist.")
        }
        let isDir = (st.st_mode & S_IFMT) == S_IFDIR
        guard isDir else {
            throw SocketServerError.insecureDirectory("Socket parent is not a folder.")
        }
        guard st.st_uid == getuid() else {
            throw SocketServerError.insecureDirectory("Socket folder is not owned by the current user.")
        }
        let perms = st.st_mode & 0o777
        guard (perms & 0o077) == 0 else {
            throw SocketServerError.insecureDirectory("Socket folder permissions must be 0700.")
        }
    }

    /// Checks that the connected peer is running as the same effective UID via `getpeereid`.
    public static func isSameUserPeer(_ clientFd: Int32) -> Bool {
        var euid: uid_t = 0
        var egid: gid_t = 0
        guard getpeereid(clientFd, &euid, &egid) == 0 else {
            return false
        }
        return euid == getuid()
    }

    /// Starts listening on the Unix socket and serves until idle timeout or `stop()`.
    public func run(onReady: (@Sendable () -> Void)? = nil) throws {
        try Self.validateParentDirectory(for: socketPath)

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
        let pathBytes = Array(socketPath.utf8)
        guard pathBytes.count < maxLen else {
            throw SocketServerError.invalidSocketPath("Socket path exceeds Unix sun_path limit.")
        }

        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw SocketServerError.bindFailed(errno)
        }

        // Remove stale socket file if present.
        _ = Darwin.unlink(socketPath)

        let prevUmask = Darwin.umask(0o177)
        withUnsafeMutableBytes(of: &addr.sun_path) { rawBuf in
            rawBuf.initializeMemory(as: UInt8.self, repeating: 0)
            for (index, byte) in pathBytes.enumerated() {
                rawBuf[index] = byte
            }
        }
        let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
        let bindRes = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.bind(fd, sockPtr, addrLen)
            }
        }
        _ = Darwin.umask(prevUmask)

        guard bindRes == 0 else {
            let err = errno
            Darwin.close(fd)
            throw SocketServerError.bindFailed(err)
        }
        _ = Darwin.chmod(socketPath, 0o600)

        guard Darwin.listen(fd, 16) == 0 else {
            let err = errno
            Darwin.close(fd)
            _ = Darwin.unlink(socketPath)
            throw SocketServerError.listenFailed(err)
        }

        // Non-blocking accept loop with poll() so we can enforce idle timeout cleanly.
        let flags = fcntl(fd, F_GETFL, 0)
        _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)

        lock.lock()
        serverFd = fd
        stopped = false
        lastActivity = Date()
        lock.unlock()

        onReady?()

        defer {
            cleanupSocket(fd)
        }

        while !isStopped() {
            let remaining = timeUntilIdle()
            if remaining <= 0 {
                break
            }
            let pollMs = Int32(max(25, min(500, Int(remaining * 1000))))
            var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let ready = Darwin.poll(&pfd, 1, pollMs)
            if ready < 0 {
                if errno == EINTR { continue }
                break
            }
            if ready == 0 {
                continue
            }
            if (pfd.revents & Int16(POLLIN)) != 0 {
                var clientAddr = sockaddr_un()
                var clientLen = socklen_t(MemoryLayout<sockaddr_un>.size)
                let clientFd = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                        Darwin.accept(fd, sockPtr, &clientLen)
                    }
                }
                if clientFd >= 0 {
                    handleClient(clientFd)
                }
            }
        }
    }

    public func stop() {
        lock.lock()
        stopped = true
        lock.unlock()
    }

    private func isStopped() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped
    }

    private func touchActivity() {
        lock.lock()
        lastActivity = Date()
        lock.unlock()
    }

    private func timeUntilIdle() -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        return idleTimeoutSeconds - Date().timeIntervalSince(lastActivity)
    }

    private func cleanupSocket(_ fd: Int32) {
        lock.lock()
        if serverFd == fd {
            serverFd = -1
        }
        lock.unlock()
        Darwin.close(fd)
        _ = Darwin.unlink(socketPath)
    }

    private func handleClient(_ clientFd: Int32) {
        defer { Darwin.close(clientFd) }

        guard Self.isSameUserPeer(clientFd) else {
            return
        }

        // On macOS an accepted socket inherits O_NONBLOCK from the listening socket; without clearing it the
        // first read returns EAGAIN before the request arrives and the connection is dropped unanswered.
        let clientFlags = fcntl(clientFd, F_GETFL, 0)
        if clientFlags >= 0 { _ = fcntl(clientFd, F_SETFL, clientFlags & ~O_NONBLOCK) }

        // Prevent SIGPIPE if client closes early, and set a read/write timeout.
        var noSigPipe: Int32 = 1
        _ = setsockopt(clientFd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
        var tv = timeval(tv_sec: 10, tv_usec: 0)
        _ = setsockopt(clientFd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        _ = setsockopt(clientFd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        guard let lineData = readLine(clientFd) else {
            return
        }

        touchActivity()

        let semaphore = DispatchSemaphore(value: 0)
        let box = ResponseBox()
        let dispatcher = self.dispatcher
        Task {
            let reply = await dispatcher.handleLine(lineData)
            box.set(reply)
            semaphore.signal()
        }
        semaphore.wait()

        touchActivity()

        if let reply = box.get() {
            writeAll(clientFd, data: reply)
        }
    }

    private func readLine(_ fd: Int32) -> Data? {
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        while buffer.count < maxRequestBytes {
            let n = Darwin.read(fd, &chunk, chunk.count)
            if n < 0 {
                if errno == EINTR { continue }
                return nil
            }
            if n == 0 {
                break
            }
            buffer.append(contentsOf: chunk[0..<n])
            if let newlineIdx = buffer.firstIndex(of: 0x0A) {
                return Data(buffer[..<newlineIdx])
            }
        }
        return buffer.isEmpty ? nil : buffer
    }

    private func writeAll(_ fd: Int32, data: Data) {
        data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var written = 0
            while written < data.count {
                let n = Darwin.write(fd, base.advanced(by: written), data.count - written)
                if n < 0 {
                    if errno == EINTR { continue }
                    return
                }
                if n == 0 { return }
                written += n
            }
        }
    }
}

private final class ResponseBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Data?

    func set(_ data: Data) {
        lock.lock()
        value = data
        lock.unlock()
    }

    func get() -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}
