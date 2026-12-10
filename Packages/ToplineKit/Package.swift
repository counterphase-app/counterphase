// swift-tools-version: 6.1
// Topline core package. One target per concern; each workstream owns its targets (docs/architecture.md).

import PackageDescription

let package = Package(
    name: "ToplineKit",
    platforms: [.macOS(.v15), .iOS(.v18)],
    products: [
        .library(name: "ToplineCore", targets: ["ToplineCore"]),
        .library(name: "ToplineSecrets", targets: ["ToplineSecrets"]),
        .library(name: "ToplineAI", targets: ["ToplineAI"]),
        .library(name: "ToplineSources", targets: ["ToplineSources"]),
        .library(name: "CounterphaseUI", targets: ["CounterphaseUI"]),
        .library(name: "CounterphaseConfig", targets: ["CounterphaseConfig"]),
        // The bundled helper's library (Contents/Helpers/counterphase-agent links only this; CounterphaseAgent/main.swift).
        .library(name: "CounterphaseAgentKit", targets: ["CounterphaseAgentKit"]),
        // The headless CLI runner's library (Contents/XPCServices/CounterphaseRunner.xpc links only this;
        // docs/proposals/2026-12-09-agents-pane-redesign-fable.md §3.3-3.5). Foundation, Darwin, Security, XPC only.
        .library(name: "CounterphaseRunnerKit", targets: ["CounterphaseRunnerKit"]),
        // The iPhone app (docs/ios-companion.md; docs/proposals/2026-12-06-iphone-architecture.md §1.1): the sync contracts,
        // the CloudKit transport, the shared colour tokens and the pure Quick Add parts of Core. The phone's own modules
        // live in Packages/CounterphaseMobileKit (iOS 26), so nothing here compiles an iOS 26 API.
        .library(name: "CounterphaseSync", targets: ["CounterphaseSync"]),
        .library(name: "CounterphaseSyncCloudKit", targets: ["CounterphaseSyncCloudKit"]),
        .library(name: "CounterphaseDesign", targets: ["CounterphaseDesign"]),
        .library(name: "CounterphaseCore", targets: ["CounterphaseCore"]),
        // The release script's helper (scripts/release.sh): versions, release notes and the Sparkle appcast. Not in the app.
        .executable(name: "counterphase-release", targets: ["CounterphaseReleaseTool"]),
    ],
    dependencies: [
        .package(url: "https://github.com/groue/GRDB.swift.git", from: "7.12.0"),
        .package(url: "https://github.com/apple/swift-nio-imap.git", exact: "0.5.0"),
        .package(url: "https://github.com/apple/swift-nio.git", exact: "2.105.2"),
        .package(url: "https://github.com/apple/swift-nio-transport-services.git", exact: "1.28.0"),
        // In-process GLiNER for Counterphase (CounterphaseModels only). Its only transitive dependency is swift-numerics.
        .package(url: "https://github.com/ml-explore/mlx-swift.git", exact: "0.33.0"),
        // Counterphase's built-in assistant model (CounterphaseModels/BuiltIn): MLXLLM runs it in-process, on the same
        // mlx-swift 0.33 line (3.33.0 asks for 0.33.x, released 17 November 2026). Tokenizers (swift-transformers 1.4.0,
        // 2 November 2026) reads the model's tokenizer.json; nothing is downloaded by either package.
        .package(url: "https://github.com/ml-explore/mlx-swift-lm.git", exact: "3.33.0"),
        .package(url: "https://github.com/huggingface/swift-transformers.git", exact: "1.4.0"),
        // In-process Parakeet TDT 0.6B v3 for voice dictation (CounterphaseSpeech only), on Core ML and the Neural Engine.
        // No package dependencies. Its traits are all off: no text-to-speech, no diarisation and no prebuilt Rust
        // text-normalisation framework, so only the speech-to-text code is compiled into the app. Weights are never
        // bundled; Counterphase downloads them on request (ParakeetModel).
        .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.18.6", traits: []),
    ],
    targets: [
        // ---- Counterphase (docs/briefs/counterphase-mac-app.md). Contracts in CounterphaseCore are owned by the orchestrator. ----
        .target(name: "CounterphaseCore"),
        .target(name: "CounterphaseStore", dependencies: ["CounterphaseCore", .product(name: "GRDB", package: "GRDB.swift")]),
        // NIOCore: ByteBuffer is part of the MailWire protocol the read guard wraps (M2).
        // GRDB: the Reminders snooze rows live in the store's `snooze` table (M7).
        .target(name: "CounterphaseMail", dependencies: ["CounterphaseCore", "CounterphaseStore", "ToplineSources", "ToplineSecrets",
                                                     .product(name: "NIOCore", package: "swift-nio"),
                                                     .product(name: "GRDB", package: "GRDB.swift")]),
        .target(name: "CounterphaseModels", dependencies: [
            "CounterphaseCore", "CounterphaseStore", "ToplineAI", "ToplineCore", "ToplineSecrets",
            .product(name: "GRDB", package: "GRDB.swift"),
            .product(name: "MLX", package: "mlx-swift"),
            .product(name: "MLXNN", package: "mlx-swift"),
            .product(name: "MLXLLM", package: "mlx-swift-lm"),
            .product(name: "MLXLMCommon", package: "mlx-swift-lm"),
            .product(name: "Tokenizers", package: "swift-transformers"),
        ]),
        // Agent dispatch (docs/briefs/counterphase-agent-dispatch.md): send-only requests to personal agents over their own
        // documented APIs (Hermes Runs API first). Outbound only, no listener; pinned sessions from CounterphaseModels.
        .target(name: "CounterphaseDispatch", dependencies: ["CounterphaseCore", "CounterphaseStore", "CounterphaseModels", "ToplineSecrets",
                                                         .product(name: "GRDB", package: "GRDB.swift")]),
        // counterphase.toml: the agent-editable config file (docs/briefs/counterphase-config-file.md). No SwiftUI, no third-party code.
        .target(name: "CounterphaseConfig", dependencies: ["CounterphaseCore"]),
        // Push-first agents (docs/proposals/2026-12-03-agent-setup.md, slice 3): the envelope, its signature, the inbox
        // and the `counterphase-agent` command line. Foundation and CryptoKit only, so the bundled helper stays small.
        .target(name: "CounterphaseAgentKit"),
        // Headless runs (slice 1, 9 December 2026): the typed XPC protocol, the fixed argv templates, the child
        // environment allowlist, binary and folder checks, the runner-owned grant and ledger stores, the stream parser
        // and posix_spawn supervision. Deliberately no ToplineKit, GRDB or MLX: the unsandboxed service stays small.
        .target(name: "CounterphaseRunnerKit"),
        // iPhone companion, phase 0 (docs/ios-companion.md, 4 December 2026). CounterphaseSync: versioned records, sealing
        // (CryptoKit), the transport protocol and the conflict rules; Foundation and CryptoKit only, both apps link it.
        // CounterphaseSyncCloudKit: the CKSyncEngine transport, compiled but linked by neither app until the owner has
        // the iCloud container and profiles. CounterphaseDesign: colour tokens shared with CounterphaseUI's palette.
        // The phone's screens and state moved to Packages/CounterphaseMobileKit on 6 December 2026 (slice 0).
        .target(name: "CounterphaseSync"),
        .target(name: "CounterphaseSyncCloudKit", dependencies: ["CounterphaseSync"]),
        // The direct path (local network or the owner's own Tailscale; Network.framework, TLS with a PSK from the shared
        // key). A stub like the CloudKit one: linked by neither app until the owner allows the Mac to listen.
        .target(name: "CounterphaseSyncDirect", dependencies: ["CounterphaseSync"]),
        .target(name: "CounterphaseDesign"),
        // Releases (docs/distribution.md): version numbers, release notes and the Sparkle appcast. Foundation only.
        .target(name: "CounterphaseRelease"),
        .executableTarget(name: "CounterphaseReleaseTool", dependencies: ["CounterphaseRelease"]),
        // GRDB: the runtime reads the store's decision, classification and summary tables (integration milestone).
        // R4: the personal-agents skill ships inside the app (Settings → Agents → Reveal skill); a byte-for-byte copy of
        // skills/counterphase/ at the repository root, kept in step by PersonalAgentSkillTests.
        // In-app speech to text (voice dictation's third engine): finds Parakeet weights already on the Mac, downloads
        // them on request through CounterphaseModels' pinned downloader, and runs them through FluidAudio.
        .target(name: "CounterphaseSpeech", dependencies: ["CounterphaseCore", "CounterphaseModels", .product(name: "FluidAudio", package: "FluidAudio")]),
        .target(name: "CounterphaseUI", dependencies: ["CounterphaseCore", "CounterphaseConfig", "CounterphaseSpeech", "CounterphaseAgentKit", "CounterphaseRunnerKit", "CounterphaseSync", "CounterphaseDesign", "CounterphaseStore", "CounterphaseMail", "CounterphaseModels", "CounterphaseDispatch", "ToplineSecrets",
                                                   .product(name: "GRDB", package: "GRDB.swift")],
                resources: [.copy("Resources/CounterphaseSkill")]),
        .testTarget(name: "CounterphaseCoreTests", dependencies: ["CounterphaseCore"], resources: [.copy("Golden"), .copy("Fixtures")]),
        .testTarget(name: "CounterphaseAgentKitTests", dependencies: ["CounterphaseAgentKit"]),
        .testTarget(name: "CounterphaseRunnerKitTests", dependencies: ["CounterphaseRunnerKit"], resources: [.copy("Fixtures")]),
        .testTarget(name: "CounterphaseSyncTests", dependencies: ["CounterphaseSync", "CounterphaseSyncCloudKit", "CounterphaseSyncDirect"], resources: [.copy("Golden")]),
        .testTarget(name: "CounterphaseReleaseTests", dependencies: ["CounterphaseRelease"]),
        .testTarget(name: "CounterphaseConfigTests", dependencies: ["CounterphaseConfig", "CounterphaseCore"]),
        .testTarget(name: "CounterphaseStoreTests", dependencies: ["CounterphaseStore", .product(name: "GRDB", package: "GRDB.swift")]),
        .testTarget(name: "CounterphaseMailTests", dependencies: ["CounterphaseMail", "CounterphaseStore", "ToplineSources", .product(name: "NIOCore", package: "swift-nio")]),
        .testTarget(name: "CounterphaseModelsTests", dependencies: [
            "CounterphaseModels", "CounterphaseStore", "ToplineAI", "ToplineCore", .product(name: "GRDB", package: "GRDB.swift"),
        ], resources: [.copy("Fixtures")]),
        .testTarget(name: "CounterphaseDispatchTests", dependencies: ["CounterphaseDispatch", "CounterphaseStore", "CounterphaseModels", "CounterphaseCore"]),
        .testTarget(name: "CounterphaseUITests", dependencies: ["CounterphaseUI", "CounterphaseSpeech", "CounterphaseSync", "CounterphaseConfig", "CounterphaseAgentKit", "CounterphaseRunnerKit", "CounterphaseModels", "CounterphaseDispatch", "ToplineAI", "ToplineCore",
                                                         .product(name: "GRDB", package: "GRDB.swift")],
                    // A two-second silent clip generated for the podcast engine test (no real show's audio).
                    resources: [.copy("Fixtures/silence.m4a")]),

        // Shared contracts. No dependencies; every other module depends on this.
        .target(name: "ToplineCore"),

        // Keychain wrapper for API keys and account credentials.
        .target(name: "ToplineSecrets"),

        // Model providers, prompt library loading, tiers. Owner: W2.
        .target(name: "ToplineAI", dependencies: ["ToplineCore"], resources: [.copy("Resources/model-prices.json")]),

        // Source adapters (mail, calendar, RSS, ...). Owner: W3.
        .target(name: "ToplineSources", dependencies: [
            "ToplineCore", "ToplineSecrets",
            .product(name: "NIOIMAP", package: "swift-nio-imap"),
            .product(name: "NIOCore", package: "swift-nio"),
            .product(name: "NIOTransportServices", package: "swift-nio-transport-services"),
        ]),

        .testTarget(name: "ToplineCoreTests", dependencies: ["ToplineCore"]),
        .testTarget(name: "ToplineSecretsTests", dependencies: ["ToplineSecrets"]),
        .testTarget(name: "ToplineAITests", dependencies: ["ToplineAI"]),
        .testTarget(name: "ToplineSourcesTests", dependencies: ["ToplineSources"]),
    ]
)
