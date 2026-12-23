#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}
export ANDROID_HOME=${ANDROID_HOME:-$HOME/Library/Android/sdk}
export GRADLE_USER_HOME=${GRADLE_USER_HOME:-$PWD/.gradle-home}
export KONAN_DATA_DIR=${KONAN_DATA_DIR:-$PWD/.konan}

# SKIE resolves its support directory from user.home during Gradle configuration.
./gradlew --console=plain --no-watch-fs --no-configuration-cache -Duser.home="$GRADLE_USER_HOME" \
    -Pkotlin.compiler.execution.strategy=in-process :core:assembleMonoCoreDebugXCFramework
mkdir -p ios/Frameworks
ditto core/build/XCFrameworks/debug/MonoCore.xcframework ios/Frameworks/MonoCore.xcframework
