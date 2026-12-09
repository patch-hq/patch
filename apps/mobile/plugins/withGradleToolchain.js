// Expo config plugin: the Gradle toolchain versions the template does not set.
//
// compileSdk 36 needs Android Gradle Plugin 8.9.1, which needs Gradle 8.11+;
// the template ships neither, and the daemon needs more memory than its default.
// The compileSdk number itself is set through expo-build-properties (app.config.ts).

const fs = require('fs');
const path = require('path');
const {
  withDangerousMod,
  withGradleProperties,
  withProjectBuildGradle,
} = require('expo/config-plugins');

const AGP_VERSION = '8.9.1';
const GRADLE_VERSION = '8.11.1';
const JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=768m';

const AGP_CLASSPATH = "classpath('com.android.tools.build:gradle')";

const withAgp = (config) =>
  withProjectBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes(AGP_CLASSPATH)) {
      throw new Error('withGradleToolchain: build.gradle AGP classpath anchor changed.');
    }
    cfg.modResults.contents = cfg.modResults.contents.replace(
      AGP_CLASSPATH,
      `classpath('com.android.tools.build:gradle:${AGP_VERSION}')`,
    );
    return cfg;
  });

const withJvmArgs = (config) =>
  withGradleProperties(config, (cfg) => {
    const prop = cfg.modResults.find((p) => p.type === 'property' && p.key === 'org.gradle.jvmargs');
    if (!prop) throw new Error('withGradleToolchain: gradle.properties has no org.gradle.jvmargs.');
    prop.value = JVM_ARGS;
    return cfg;
  });

const withWrapper = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, 'gradle/wrapper/gradle-wrapper.properties');
      const src = fs.readFileSync(file, 'utf8');
      const out = src.replace(/gradle-[\d.]+-all\.zip/, `gradle-${GRADLE_VERSION}-all.zip`);
      if (out === src && !src.includes(`gradle-${GRADLE_VERSION}-all.zip`)) {
        throw new Error('withGradleToolchain: gradle-wrapper.properties distributionUrl anchor changed.');
      }
      fs.writeFileSync(file, out);
      return cfg;
    },
  ]);

module.exports = (config) => withWrapper(withJvmArgs(withAgp(config)));
