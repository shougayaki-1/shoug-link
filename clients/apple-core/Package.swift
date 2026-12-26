// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ShougLinkCore",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [.library(name: "ShougLinkCore", targets: ["ShougLinkCore"])],
    targets: [
        .target(name: "ShougLinkCore"),
        .testTarget(name: "ShougLinkCoreTests", dependencies: ["ShougLinkCore"]),
    ]
)
