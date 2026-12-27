plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "app.decorait.android"
    compileSdk { version = release(37) { minorApiLevel = 2 } }
    buildToolsVersion = "37.0.0"

    defaultConfig {
        applicationId = "app.decorait"
        minSdk = 29
        targetSdk = 37
        versionCode = 1
        versionName = "0.1"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    buildTypes {
        debug {
            // The emulator's name for this Mac. Another server: -Pdecorait.debugApiBaseUrl=…
            val url = providers.gradleProperty("decorait.debugApiBaseUrl").getOrElse("http://10.0.2.2:3001")
            buildConfigField("String", "API_BASE_URL", "\"$url\"")
            // Pretend purchases, to try the screens without the Play Console.
            buildConfigField("boolean", "PRACTICE_STORE", providers.gradleProperty("decorait.practiceStore").getOrElse("false"))
        }
        release {
            buildConfigField("String", "API_BASE_URL", "\"${providers.gradleProperty("decorait.apiBaseUrl").get()}\"")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
}

dependencies {
    implementation(project(":core"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.coroutines.android)
    implementation(libs.browser)
    implementation(libs.billing)
    debugImplementation(libs.compose.tooling)
}
