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

# Not signed here: signing while it archives is signing for development, which Apple does only for a
# team with a device. The upload signs it for TestFlight.
run "The app was not archived" xcodebuild archive \
  -project "$root/InkAndWit.xcodeproj" -scheme InkAndWit -configuration "$CONFIGURATION" \
  -destination generic/platform=iOS -archivePath "$work/app.xcarchive" \
  CODE_SIGNING_ALLOWED=NO CURRENT_PROJECT_VERSION="$BUILD" INK_PUSH=production

# What the app may ask of the system is read from its signature, so it gets one by nobody that says it.
app="$work/app.xcarchive/Products/Applications/InkAndWit.app"
app_id="$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")"
web="$(plutil -extract InkWeb raw "$app/Info.plist")"
say() {
  local bundle="$1" from="$2" asks="$work/asks.plist" id
  id="$(plutil -extract CFBundleIdentifier raw "$bundle/Info.plist")"
  sed -e "s/\$(INK_ID)/$app_id/g" -e "s/\$(INK_WEB)/$web/g" -e "s/\$(AppIdentifierPrefix)/$APPLE_TEAM_ID./g" \
    -e 's/>development</>production</' "$root/Config/$from" >"$asks"
  # Signing asks Apple for what is named here, and turns it on for the App ID. The links of the web
  # app wait until the owner turned that on (decision 1140).
  if [ "${APP_LINKS:-}" != on ] && grep -q associated-domains "$asks"; then
    plutil -remove 'com\.apple\.developer\.associated-domains' "$asks"
  fi
  plutil -insert application-identifier -string "$APPLE_TEAM_ID.$id" "$asks"
  plutil -insert 'com\.apple\.developer\.team-identifier' -string "$APPLE_TEAM_ID" "$asks"
  run "The app was not prepared for signing" codesign --force --sign - --entitlements "$asks" "$bundle"
}
say "$app/PlugIns/InkAndWitShare.appex" Share.entitlements
# The widgets have an App ID of their own, which the owner gives the App Group at Apple. Until then a
# version goes up without them (decision 1584).
if [ "${APP_WIDGETS:-}" = on ]; then
  say "$app/PlugIns/InkAndWitWidgets.appex" Widgets.entitlements
else
  rm -rf "$app/PlugIns/InkAndWitWidgets.appex"
fi
say "$app" Push.entitlements

# The staging app is for testers alone, which Apple is told, so that it can never be sent to the App
# Store. A build of production's app can be: the one that was tried is the one that is sent in
# (decision 1251). Uploading it puts it in TestFlight and submits nothing.
testers_only=true
[ "$CONFIGURATION" = Release ] && testers_only=false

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
	<key>testFlightInternalTestingOnly</key><$testers_only/>
</dict>
</plist>
PLIST

run "The app was not uploaded" xcodebuild -exportArchive \
  -archivePath "$work/app.xcarchive" -exportPath "$work/export" \
  -exportOptionsPlist "$work/options.plist" "${signing[@]}"

echo "Uploaded build $BUILD. TestFlight has it once Apple has looked at it, in some minutes." |
  tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
