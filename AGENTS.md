# RokBot Workspace Rules

## iOS TestFlight Versioning
- For iOS TestFlight updates, keep `CFBundleShortVersionString` / `MARKETING_VERSION` unchanged (e.g., `0.2.0`) and **only increment `CFBundleVersion` / `CURRENT_PROJECT_VERSION`** (`56`, `57`, ...) across `ios/App/Info.plist` and `ios/RokBot.xcodeproj/project.pbxproj` (generated from `ios/App/Info.plist` via `ios/scripts/gen_xcodeproj.py`), unless the user explicitly asks to bump the iOS marketing version or submit an App Store release.
- Rationale: Keeping `MARKETING_VERSION` fixed lets new TestFlight builds distribute to `Public Beta` without re-triggering Apple Beta App Review.
- If an iOS marketing version bump *is* explicitly requested and enters `Waiting for Review`, warn the user not to shut down the TestFlight review host/tunnel until the build status becomes `Testing` (`正在测试`).
