import org.jetbrains.kotlin.gradle.plugin.mpp.apple.XCFramework

plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.skie)
}

skie {
    analytics {
        enabled.set(false)
    }
}

kotlin {
    jvmToolchain(17)
    jvm()

    val framework = XCFramework("MonoCore")
    listOf(iosArm64(), iosSimulatorArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "MonoCore"
            isStatic = true
            binaryOption("bundleId", "com.clupai.monocode.core")
            framework.add(this)
        }
    }

    sourceSets {
        commonMain.dependencies {
            api(libs.kotlinx.coroutines.core)
            api(libs.kotlinx.serialization.json)
            api(libs.kotlinx.datetime)
            implementation(libs.kotlinx.io.core)
            implementation(libs.atomicfu)
        }
        jvmMain.dependencies {
            implementation(libs.okhttp)
        }
        jvmTest.dependencies {
            implementation(libs.junit)
            implementation(libs.mockwebserver)
            implementation(libs.kotlinx.coroutines.test)
        }
    }
}
