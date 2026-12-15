plugins {
    id("com.android.application") version "9.2.1" apply false
    // Required from Kotlin 2.0: the Compose compiler ships as its own Gradle
    // plugin instead of `composeOptions.kotlinCompilerExtensionVersion`.
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21" apply false
    id("org.jetbrains.kotlin.plugin.serialization") version "2.4.21" apply false
}
