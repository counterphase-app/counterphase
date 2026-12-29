// swift-tools-version: 5.9
// Local-only Apple Reminders helper for Counterphase (Foundation + EventKit only, zero network).

import PackageDescription

let package = Package(
    name: "CounterphaseReminders",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "RemindersHelperCore", targets: ["RemindersHelperCore"]),
        .executable(name: "counterphase-reminders", targets: ["CounterphaseReminders"]),
    ],
    targets: [
        .target(
            name: "RemindersHelperCore",
            linkerSettings: [
                .linkedFramework("Foundation"),
                .linkedFramework("EventKit"),
            ]
        ),
        .executableTarget(
            name: "CounterphaseReminders",
            dependencies: ["RemindersHelperCore"]
        ),
        .testTarget(
            name: "RemindersHelperTests",
            dependencies: ["RemindersHelperCore"]
        ),
    ]
)
