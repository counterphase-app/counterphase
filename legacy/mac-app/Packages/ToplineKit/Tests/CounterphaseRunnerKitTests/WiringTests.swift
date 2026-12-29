// The target wiring (invariants 1 and 2): the kit stays small, the XPC target is embedded in XPCServices with the
// hardened runtime and no entitlements file, its Info.plist joins the user's session, and the app's own entitlements
// keep the sandbox.

import Foundation
import Testing

@Suite struct RunnerWiringTests {
    @Test func kitImportsOnlySystemFrameworks() throws {
        let sources = packageRoot.appending(path: "Sources/CounterphaseRunnerKit")
        let allowed: Set<String> = ["Foundation", "Darwin", "Security", "CoreFoundation", "XPC"]
        let files = try FileManager.default.contentsOfDirectory(atPath: sources.path).filter { $0.hasSuffix(".swift") }
        #expect(!files.isEmpty)
        for file in files {
            let text = try String(contentsOf: sources.appending(path: file), encoding: .utf8)
            for line in text.split(separator: "\n") where line.hasPrefix("import ") || line.hasPrefix("@testable import ") || line.hasPrefix("@preconcurrency import ") {
                let module = String(line.split(separator: " ").last ?? "")
                #expect(allowed.contains(module), "\(file) imports \(module)")
            }
        }
        let manifest = try String(contentsOf: packageRoot.appending(path: "Package.swift"), encoding: .utf8)
        #expect(manifest.contains(".target(name: \"CounterphaseRunnerKit\"),"), "CounterphaseRunnerKit must have no dependencies")
    }

    @Test func xpcTargetIsEmbeddedHardenedAndEntitlementFree() throws {
        let project = try String(contentsOf: repoRoot.appending(path: "Topline.xcodeproj/project.pbxproj"), encoding: .utf8)
        #expect(project.contains("productType = \"com.apple.product-type.xpc-service\";"))
        #expect(project.contains("dstPath = \"$(CONTENTS_FOLDER_PATH)/XPCServices\";"))
        #expect(project.contains("A60000000000000000000005 /* CounterphaseRunner.xpc in Embed XPC Services */,"))
        // The runner's two build configurations.
        let blocks = project.components(separatedBy: "isa = XCBuildConfiguration;").filter { $0.contains("dev.mpuricelli.counterphase.runner;") }
        #expect(blocks.count == 2)
        for block in blocks {
            let settings = block.components(separatedBy: "name = ").first ?? ""
            #expect(settings.contains("ENABLE_HARDENED_RUNTIME = YES;"))
            #expect(settings.contains("ENABLE_APP_SANDBOX = NO;"))
            #expect(!settings.contains("CODE_SIGN_ENTITLEMENTS"))
            #expect(settings.contains("INFOPLIST_FILE = \"Config/CounterphaseRunner-Info.plist\";"))
        }
    }

    @Test func infoPlistJoinsTheUserSession() throws {
        let data = try Data(contentsOf: repoRoot.appending(path: "Config/CounterphaseRunner-Info.plist"))
        let plist = try #require(try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        let service = try #require(plist["XPCService"] as? [String: Any])
        #expect(service["JoinExistingSession"] as? Bool == true)
        #expect(service["ServiceType"] as? String == "Application")
    }

    @Test func appStaysSandboxedWithoutNewExceptions() throws {
        let data = try Data(contentsOf: repoRoot.appending(path: "CounterphaseApp/Counterphase.entitlements"))
        let entitlements = try #require(try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        #expect(entitlements["com.apple.security.app-sandbox"] as? Bool == true)
        // The runner needs no mach-lookup exception: an embedded XPC service is reachable from the sandbox as is.
        let lookups = entitlements["com.apple.security.temporary-exception.mach-lookup.global-name"] as? [String] ?? []
        #expect(!lookups.contains { $0.contains("runner") })
        #expect(!entitlements.keys.contains { $0.hasPrefix("com.apple.security.cs.") })
    }
}
