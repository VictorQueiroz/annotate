#!/bin/zsh
# Makes the archive for the Mac App Store and checks what Apple would refuse. To upload it, see STORE.md.
#   app/archive.sh                     signed for this Mac only, to try it out
#   TEAM=ABCDE12345 app/archive.sh     signed by your team, ready for upload
set -euo pipefail
cd "${0:A:h}"
(cd .. && npm ci --silent && npm run build >/dev/null)
xcodegen -q
out=${OUT:-build}; archive=$out/Annotate.xcarchive; rm -rf "$archive"
if [[ -n ${TEAM:-} ]]; then sign=(DEVELOPMENT_TEAM=$TEAM -allowProvisioningUpdates); else sign=(CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual); fi
xcodebuild -quiet -project Annotate.xcodeproj -scheme Annotate -configuration Release -derivedDataPath "$out/dd" \
  -archivePath "$archive" "${sign[@]}" archive
app=$archive/Products/Applications/Annotate.app
fail() { echo "error: $1"; exit 1; }
codesign --verify --deep --strict "$app"
for f in "$app"/Contents/MacOS/*; do
  codesign -d --entitlements - --xml "$f" 2>/dev/null | grep -q com.apple.security.app-sandbox || fail "${f:t} is not in the sandbox"
  [[ $(lipo -archs "$f") == arm64 ]] || fail "${f:t} is not for Apple silicon only"
  # A name in quotes is looked up while the program runs, so `nm` does not show it.
  strings -a "$f" | grep -qE '^_LS(Get|Set)' && fail "${f:t} names private functions"
done
for f in Info.plist Resources/PrivacyInfo.xcprivacy; do plutil -lint -s "$app/Contents/$f"; done
[[ -f $app/Contents/Resources/backend/NODE_LICENSE ]] || fail "Node's licence is missing"
find "$app" -name '*.map' -o -name '.env*' -o -name '*.pem' | grep . && fail "these files do not belong in the app"
[[ $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") == $(node -p 'require("../package.json").version') ]] || fail "the app and package.json have different versions"
echo "$archive is fine, $(du -sh "$app" | cut -f1 | tr -d ' ')"
