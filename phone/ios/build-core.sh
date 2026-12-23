#!/bin/sh
# ./build-core.sh [release]
set -eu
BUILD=debug
TASK=Debug
if [ "${1:-}" = release ]; then
    BUILD=release
    TASK=Release
fi
cd "$(dirname "$0")/.."
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}
export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
export GRADLE_USER_HOME=${GRADLE_USER_HOME:-$PWD/.gradle-home}
export KONAN_DATA_DIR=${KONAN_DATA_DIR:-$PWD/.konan}

# SKIE resolves its support directory from user.home during Gradle configuration.
./gradlew --console=plain --no-watch-fs --no-configuration-cache -Duser.home="$GRADLE_USER_HOME" \
    -Pkotlin.compiler.execution.strategy=in-process :core:assembleMonoCore${TASK}XCFramework
mkdir -p ios/Frameworks
ditto core/build/XCFrameworks/$BUILD/MonoCore.xcframework ios/Frameworks/MonoCore.xcframework
