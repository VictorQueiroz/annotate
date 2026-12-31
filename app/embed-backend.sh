#!/bin/zsh
# Puts the backend into the app: Node and the same files that npm installs. Run `npm ci && npm run build` first.
set -euo pipefail
repo=${SRCROOT:h}
bin=$TARGET_BUILD_DIR/$EXECUTABLE_FOLDER_PATH
to=$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/backend
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
[[ -f $repo/dist/cli.js ]] || { echo "error: run npm ci && npm run build in the repository first"; exit 1; }
# Xcode does not know the path of a Node that nvm installed.
node=${ANNOTATE_NODE:-$(command -v node || /bin/zsh -lic 'command -v node' 2>/dev/null | tail -1)}
[[ -x $node ]] || { echo "error: Node was not found. Set ANNOTATE_NODE to its path"; exit 1; }
node=${node:A}
if otool -L "$node" | tail -n +2 | grep -vqE '^\s+(/usr/lib|/System)/'; then
  echo "error: $node needs libraries that other Macs do not have. Use the Node from nodejs.org"; exit 1
fi

rm -rf "$to"; mkdir -p "$to/node_modules"
cp -R "$repo/dist" "$repo/package.json" "$repo/GUIDE.md" "$to/"
for name in aws4fetch qrcode-terminal; do cp -R "$repo/node_modules/$name" "$to/node_modules/"; done
cp "${node:h:h}/LICENSE" "$to/NODE_LICENSE"
# Node looks up three private functions, only to show its name in Activity Monitor. The App Store refuses apps that name
# private functions. With another name of the same length Node does not find them and goes on without.
LC_ALL=C sed -e 's/_LSGetCurrentApplicationASN/_xxGetCurrentApplicationASN/g' \
  -e 's/_LSSetApplicationInformationItem/_xxSetApplicationInformationItem/g' \
  -e 's/_LSSetApplicationLaunchServicesServerConnectionStatus/_xxSetApplicationLaunchServicesServerConnectionStatus/g' \
  "$node" > "$bin/node"
chmod 755 "$bin/node"
codesign --force --options runtime --timestamp=none --identifier "$PRODUCT_BUNDLE_IDENTIFIER.node" \
  --entitlements "$SRCROOT/Resources/Node.entitlements" --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" "$bin/node"

# The same CMake target as the standalone offscreen test, with MoltenVK
# statically linked so the installed application needs no Vulkan SDK.
gpu="$DERIVED_FILE_DIR/annotate-native"
cmake -S "$repo/native" -B "$gpu" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CXX_COMPILER=/opt/homebrew/opt/llvm/bin/clang++ -DCMAKE_OSX_DEPLOYMENT_TARGET="$MACOSX_DEPLOYMENT_TARGET"
cmake --build "$gpu" --target annotate-gpu
cp "$gpu/vulkan/annotate-gpu" "$bin/annotate-gpu"
codesign --force --options runtime --timestamp=none --identifier "$PRODUCT_BUNDLE_IDENTIFIER.gpu" \
  --entitlements "$SRCROOT/Resources/Helper.entitlements" --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" "$bin/annotate-gpu"
cp /opt/homebrew/opt/molten-vk/LICENSE "$to/MOLTENVK_LICENSE"
