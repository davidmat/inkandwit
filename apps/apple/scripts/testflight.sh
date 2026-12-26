#!/usr/bin/env bash
# Archives the app, signs it with Apple's cloud signing and uploads it to TestFlight. Run by the
# TestFlight workflow, which gives it the key, the configuration and the build's number.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

key="$work/key.p8"
(umask 077 && printf '%s\n' "$APP_STORE_KEY" >"$key")
signing=(
  -allowProvisioningUpdates
  -authenticationKeyPath "$key"
  -authenticationKeyID "$APP_STORE_KEY_ID"
  -authenticationKeyIssuerID "$APP_STORE_ISSUER_ID"
)

# What went wrong is written beside the run, where it is read without its log.
run() {
  local title="$1" log="$work/log"
  shift
  if ! "$@" >"$log" 2>&1; then
    local said
    said="$(grep -E '(^|[^a-z])error:' "$log" | sort -u | head -20 || true)"
    said="${said:-$(tail -30 "$log")}"
    said="${said//'%'/%25}"
    echo "::error title=$title::${said//$'\n'/%0A}"
    exit 1
  fi
}

run "The app was not archived" xcodebuild archive \
  -project "$root/InkAndWit.xcodeproj" -scheme InkAndWit -configuration "$CONFIGURATION" \
  -destination generic/platform=iOS -archivePath "$work/app.xcarchive" "${signing[@]}" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CURRENT_PROJECT_VERSION="$BUILD" \
  INK_ENTITLEMENTS=Config/Push.entitlements INK_PUSH=production

cat >"$work/options.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>upload</string>
	<key>signingStyle</key><string>automatic</string>
	<key>teamID</key><string>$APPLE_TEAM_ID</string>
	<key>manageAppVersionAndBuildNumber</key><false/>
	<key>testFlightInternalTestingOnly</key><true/>
</dict>
</plist>
PLIST

run "The app was not uploaded" xcodebuild -exportArchive \
  -archivePath "$work/app.xcarchive" -exportPath "$work/export" \
  -exportOptionsPlist "$work/options.plist" "${signing[@]}"

echo "Uploaded build $BUILD. TestFlight has it once Apple has looked at it, in some minutes." |
  tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
