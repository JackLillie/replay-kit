import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm") version "2.2.21"
}

group = "dev.replaykit"

kotlin { compilerOptions.jvmTarget.set(JvmTarget.JVM_1_8) }

java {
    sourceCompatibility = JavaVersion.VERSION_1_8
    targetCompatibility = JavaVersion.VERSION_1_8
}

dependencies {
    // Android supplies org.json. Only the standalone JVM tests need a runtime copy.
    compileOnly("org.json:json:20250517")
    testImplementation("org.json:json:20250517")
    testImplementation("junit:junit:4.13.2")
}

tasks.test {
    val fixture = layout.buildDirectory.file("ingest-request.json")
    outputs.file(fixture)
    systemProperty("replay.fixture", fixture.get().asFile.absolutePath)
}
