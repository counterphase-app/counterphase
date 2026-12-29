// swift-tools-version: 6.2
// The iPhone app's own modules (docs/proposals/2026-12-06-iphone-architecture.md §1.1). A package of its own so the
// Mac's gates (`swift test` in ToplineKit, `make counterphase`) never compile an iOS 26 API.
//
// - CounterphaseMobileCore: the phone's state with no SwiftUI (launch state, the local overlay, the Today merge, the sun,
//   the Brief's words). Foundation, the shared contracts and the design tokens only.
// - CounterphaseMobileServices: adaptors for system frameworks behind protocols, each with a fake for tests and previews.
// - CounterphaseMobileUI: the screens (moved from ToplineKit on 6 December 2026).
//
// `.macOS(.v15)` is here only so `swift test` runs the Core tests (and, for now, the host-rendered snapshots) on the Mac.
// The phone never links CounterphaseStore, CounterphaseMail, CounterphaseModels, CounterphaseDispatch, ToplineSources,
// ToplineAI, ToplineSecrets, GRDB, NIO or MLX: `PhoneLinkGraphTests` fails if one becomes reachable.

import PackageDescription

let package = Package(
    name: "CounterphaseMobileKit",
    platforms: [.iOS(.v26), .macOS(.v15)],
    products: [
        .library(name: "CounterphaseMobileCore", targets: ["CounterphaseMobileCore"]),
        .library(name: "CounterphaseMobileServices", targets: ["CounterphaseMobileServices"]),
        .library(name: "CounterphaseMobileUI", targets: ["CounterphaseMobileUI"]),
    ],
    dependencies: [
        .package(path: "../ToplineKit"),
    ],
    targets: [
        // CounterphaseCore is linked so the iOS build proves it compiles for the phone (plan §9, item 4); the phone uses
        // only its pure Quick Add parts.
        .target(name: "CounterphaseMobileCore", dependencies: [
            .product(name: "CounterphaseSync", package: "ToplineKit"),
            .product(name: "CounterphaseCore", package: "ToplineKit"),
            .product(name: "CounterphaseDesign", package: "ToplineKit"),
        ]),
        .target(name: "CounterphaseMobileServices", dependencies: [
            "CounterphaseMobileCore",
            .product(name: "CounterphaseSync", package: "ToplineKit"),
            .product(name: "CounterphaseCore", package: "ToplineKit"),
        ]),
        .target(name: "CounterphaseMobileUI", dependencies: [
            "CounterphaseMobileCore", "CounterphaseMobileServices",
            .product(name: "CounterphaseCore", package: "ToplineKit"),
            .product(name: "CounterphaseSync", package: "ToplineKit"),
            .product(name: "CounterphaseDesign", package: "ToplineKit"),
        ]),
        .testTarget(name: "CounterphaseMobileCoreTests", dependencies: [
            "CounterphaseMobileCore", "CounterphaseMobileServices",
            .product(name: "CounterphaseSync", package: "ToplineKit"),
            .product(name: "CounterphaseCore", package: "ToplineKit"),
            .product(name: "CounterphaseDesign", package: "ToplineKit"),
        ]),
        .testTarget(name: "CounterphaseMobileUITests", dependencies: [
            "CounterphaseMobileUI", "CounterphaseMobileCore", "CounterphaseMobileServices",
            .product(name: "CounterphaseSync", package: "ToplineKit"),
            .product(name: "CounterphaseDesign", package: "ToplineKit"),
        ]),
    ]
)
