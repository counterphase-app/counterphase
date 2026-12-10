// Folder verification (invariant 7). A run happens only in a folder inside the home folder that is not the home folder
// itself, not ~/Library, not a dot-folder at the top of home (~/.ssh, ~/.counterphase, ~/.claude …) and not a folder
// the sandboxed app can write. The check runs on the kernel's own path for an opened descriptor, so symlinks, `..`
// and case differences cannot dress a refused folder up as an allowed one. A grant stores (path, device, inode); at
// spawn time the folder is opened again with O_NOFOLLOW, must still be that same directory, and the child fchdir()s
// into that descriptor.

import Darwin
import Foundation

public struct VerifiedFolder: Codable, Sendable, Hashable {
    /// The canonical path (`F_GETPATH` of the opened directory).
    public var path: String
    public var device: UInt64
    public var inode: UInt64

    public init(path: String, device: UInt64, inode: UInt64) {
        self.path = path
        self.device = device
        self.inode = inode
    }
}

public enum FolderPolicy {
    /// Canonicalise and check `path` against the rules, for a user whose canonical home is `home`.
    public static func verify(_ path: String, home: String) -> Result<VerifiedFolder, RunProblem> {
        guard path.hasPrefix("/"), path.utf8.count <= RunWire.maxFolderBytes, !TextSafety.hasControlCharacters(path) else { return .failure(.badFolder) }
        guard let resolved = PathTools.realPath(path) else { return .failure(.badFolder) }
        let fd = open(resolved, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return .failure(.badFolder) }
        defer { close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFDIR, let canonical = PathTools.path(of: fd) else { return .failure(.badFolder) }
        if let problem = refusal(canonical, home: home) { return .failure(problem) }
        return .success(VerifiedFolder(path: canonical, device: UInt64(bitPattern: Int64(info.st_dev)), inode: UInt64(info.st_ino)))
    }

    /// The rule check on a canonical path; nil when allowed.
    public static func refusal(_ canonical: String, home rawHome: String) -> RunProblem? {
        let home = PathTools.realPath(rawHome) ?? rawHome
        guard canonical != "/", canonical.lowercased() != home.lowercased() else { return .folderRefused }
        guard PathTools.isInside(canonical, home) else { return .folderRefused }
        let relative = canonical.dropFirst(home.count).drop { $0 == "/" }
        guard let first = relative.split(separator: "/").first else { return .folderRefused }
        if first.hasPrefix(".") { return .folderRefused }
        if first.lowercased() == "library" { return .folderRefused }
        if PathTools.appWritableRoots(home: home).contains(where: { PathTools.isInside(canonical, $0) }) { return .folderRefused }
        return nil
    }

    /// Open the granted folder for a spawn: O_RDONLY | O_DIRECTORY | O_NOFOLLOW, then require the same device, inode
    /// and canonical path. The caller owns (and must close) the descriptor.
    public static func openVerified(_ folder: VerifiedFolder) -> Result<Int32, RunProblem> {
        let fd = open(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return .failure(.folderChanged) }
        var info = stat()
        guard fstat(fd, &info) == 0,
              UInt64(bitPattern: Int64(info.st_dev)) == folder.device, UInt64(info.st_ino) == folder.inode,
              PathTools.path(of: fd) == folder.path
        else {
            close(fd)
            return .failure(.folderChanged)
        }
        return .success(fd)
    }
}
