// The product's name in one place, and the names it had before. Antiphase became Counterphase on 2 December 2026
// (docs/rename-counterphase.md). Old names stay readable where data or agents may still use them.

import Foundation

public enum Brand {
    public static let name = "Counterphase"
    public static let formerName = "Antiphase"
    public static let bundleID = "dev.mpuricelli.counterphase"
    public static let formerBundleID = "dev.mpuricelli.antiphase"

    /// The folder in Application Support, and the store's file name inside it.
    public static let supportFolderName = "Counterphase"
    public static let formerSupportFolderName = "Antiphase"
    public static let storeFileName = "counterphase.sqlite"
    public static let formerStoreFileName = "antiphase.sqlite"

    /// `<base>/Counterphase`. When it does not exist yet and `<base>/Antiphase` does (an install from before the
    /// rename, or a copy made by scripts/migrate-from-antiphase.sh), the old folder is moved into place first and the
    /// store's files inside it are renamed. Never merges: when both folders exist, the new one wins and the old one is
    /// left alone.
    @discardableResult
    public static func supportFolder(in base: URL, fileManager fm: FileManager = .default) -> URL {
        let new = base.appending(path: supportFolderName, directoryHint: .isDirectory)
        let old = base.appending(path: formerSupportFolderName, directoryHint: .isDirectory)
        guard !fm.fileExists(atPath: new.path), fm.fileExists(atPath: old.path) else { return new }
        do { try fm.moveItem(at: old, to: new) } catch { return new }
        for suffix in ["", "-wal", "-shm"] {
            let from = new.appending(path: formerStoreFileName + suffix)
            let to = new.appending(path: storeFileName + suffix)
            if fm.fileExists(atPath: from.path), !fm.fileExists(atPath: to.path) { try? fm.moveItem(at: from, to: to) }
        }
        return new
    }
}
