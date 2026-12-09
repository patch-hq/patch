// Expo config plugin: the Gradle daemon needs more memory than the template's default.
// (AGP, Gradle, Kotlin, NDK and compileSdk all come from the SDK's template.)

const { withGradleProperties } = require('expo/config-plugins');

const JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=768m';

module.exports = (config) =>
  withGradleProperties(config, (cfg) => {
    const prop = cfg.modResults.find((p) => p.type === 'property' && p.key === 'org.gradle.jvmargs');
    if (!prop) throw new Error('withGradleJvmArgs: gradle.properties has no org.gradle.jvmargs.');
    prop.value = JVM_ARGS;
    return cfg;
  });
