// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ReplayKitClient",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "ReplayKitClient", targets: ["ReplayKitClient"])
    ],
    targets: [
        .target(
            name: "ReplayKitClient",
            path: "apple/Sources/ReplayKitClient",
            resources: [.process("PrivacyInfo.xcprivacy")]
        ),
        .testTarget(
            name: "ReplayKitClientTests",
            dependencies: ["ReplayKitClient"],
            path: "apple/Tests/ReplayKitClientTests"
        )
    ]
)
