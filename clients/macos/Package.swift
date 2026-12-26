// swift-tools-version: 6.0
import PackageDescription

// Build the same sources without registering an application in Launch Services.
let package = Package(
    name: "ShougLinkMenu",
    platforms: [.macOS(.v15)],
    dependencies: [.package(path: "../apple-core")],
    targets: [
        .executableTarget(name: "ShougLinkMenu", dependencies: [
            .product(name: "ShougLinkCore", package: "apple-core"),
        ], path: ".", exclude: ["Config", "Tests", "ShougLinkMenu.xcodeproj", "README.md"], sources: ["App", "Features"]),
        .testTarget(name: "MenuFeaturesTests", dependencies: [
            "ShougLinkMenu", .product(name: "ShougLinkCore", package: "apple-core"),
        ], path: "Tests"),
    ]
)
