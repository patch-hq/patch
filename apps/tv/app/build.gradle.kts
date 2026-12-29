plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// CI passes the release's version (scripts/version.mjs) and signing; a local
// build is a debug-signed development build.
val tvVersionName = (findProperty("PATCH_TV_VERSION_NAME") as String?) ?: "0.0.0-dev"
val tvVersionCode = ((findProperty("PATCH_TV_VERSION_CODE") as String?) ?: "1").toInt()

android {
    namespace = "dev.patchhq.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.patchhq.tv"
        minSdk = 26
        targetSdk = 34
        versionCode = tvVersionCode
        versionName = tvVersionName
    }

    signingConfigs {
        create("release") {
            val store = findProperty("PATCH_TV_STORE_FILE") as String?
            if (store != null) {
                storeFile = file(store)
                storePassword = findProperty("PATCH_TV_STORE_PASSWORD") as String
                keyAlias = findProperty("PATCH_TV_KEY_ALIAS") as String
                keyPassword = findProperty("PATCH_TV_KEY_PASSWORD") as String
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (findProperty("PATCH_TV_STORE_FILE") != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures { buildConfig = true }

    // lintVital pulls ~100 lint artifacts from Maven Central on every release
    // build and fails the whole release when Central rate-limits (429).
    lint { checkReleaseBuilds = false }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isReturnDefaultValues = true }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Ed25519, which Android itself has only from 13.
    implementation("com.google.crypto.tink:tink-android:1.24.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
