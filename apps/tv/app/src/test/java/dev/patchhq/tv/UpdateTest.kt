package dev.patchhq.tv

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import org.junit.Test

class UpdateTest {
    private val latest = PublishedBuild.parse("""{"version":"0.2.40","versionCode":40,"file":"patch-tv-0.2.40.apk"}""")

    @Test fun parsesTheSidecar() = assertEquals("patch-tv-0.2.40.apk", latest.file)
    @Test fun aHigherCodeIsAnUpdate() = assertTrue(latest.isNewerThan(39))
    @Test fun theSameBuildIsNot() = assertFalse(latest.isNewerThan(40))
    @Test fun anOlderBuildIsNot() = assertFalse(latest.isNewerThan(41))
}
