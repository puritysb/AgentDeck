import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "dev.agentdeck"
    compileSdk {
        version = release(37) {
            minorApiLevel = 1
        }
    }

    signingConfigs {
        create("release") {
            val envKeystore = System.getenv("ANDROID_KEYSTORE_PATH")
            if (envKeystore != null) {
                storeFile = file(envKeystore)
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
                storePassword = System.getenv("ANDROID_STORE_PASSWORD")
            } else {
                val propsFile = rootProject.file("signing.properties")
                if (propsFile.exists()) {
                    val props = Properties()
                    propsFile.inputStream().use { props.load(it) }
                    storeFile = rootProject.file(props.getProperty("storeFile"))
                    keyAlias = props.getProperty("keyAlias")
                    keyPassword = props.getProperty("keyPassword")
                    storePassword = props.getProperty("storePassword")
                }
            }
        }
    }

    defaultConfig {
        applicationId = "dev.agentdeck"
        minSdk = 29
        targetSdk = 36
        versionCode = 35
        versionName = "2.4.1"
        buildConfigField("boolean", "APK_UPDATES", "false")
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = signingConfigs.getByName("release")
        }
    }

    buildTypes.create("sideload") {
        initWith(buildTypes.getByName("release"))
        matchingFallbacks += listOf("release")
        buildConfigField("boolean", "APK_UPDATES", "true")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }
}

// Keep local SDK discovery unchanged unless a verified SDK directory is supplied.
providers.gradleProperty("robolectricSdkDir").orNull?.let { sdkDir ->
    tasks.withType<Test>().configureEach {
        inputs.files(fileTree(sdkDir) { include("*.jar") }).withPathSensitivity(PathSensitivity.NAME_ONLY)
        systemProperty("robolectric.dependency.dir", sdkDir)
        systemProperty("robolectric.offline", "true")
    }
}

// Kotlin 2.x removed `android.kotlinOptions`; the JVM target now lives on the
// Kotlin extension's compilerOptions DSL.
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2026.12.00")
    implementation(composeBom)

    // Compose
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.8.2")
    implementation("androidx.navigation:navigation-compose:2.7.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.7.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.7.0")

    // Kotlin
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.13.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

    // Native 3D aquarium preview; pin all Filament components to one ABI.
    implementation("com.google.android.filament:filament-android:1.81.1")
    implementation("com.google.android.filament:gltfio-android:1.81.1")
    implementation("com.google.android.filament:filament-utils-android:1.81.1")

    // Networking
    implementation("com.squareup.okhttp3:okhttp:4.12.1")

    // DataStore
    implementation("androidx.datastore:datastore-preferences:1.3.0")

    // Debug
    debugImplementation("androidx.compose.ui:ui-tooling")

    // Test
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16.1")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}

// Package the canonical typeface directly; no manually maintained font mirror.
abstract class AquariumFonts : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val fonts: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @get:Inject
    abstract val files: FileSystemOperations

    @TaskAction
    fun packageFonts() {
        files.sync {
            from(fonts) { into("fonts") }
            into(output)
        }
    }
}

val aquariumFonts by tasks.registering(AquariumFonts::class) {
    fonts.from(rootProject.fileTree("../bridge/assets/fonts") {
        include("IBMPlexSans-Regular.ttf", "LICENSES.md")
    })
    output.set(layout.buildDirectory.dir("generated/aquariumAssets"))
}
androidComponents.onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(aquariumFonts, AquariumFonts::output)
}
