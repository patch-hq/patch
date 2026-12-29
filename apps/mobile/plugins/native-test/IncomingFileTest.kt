package dev.patchhq.app

import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class IncomingFileTest {
  private val own = setOf("dev.patchhq.app.FileSystemFileProvider", "dev.patchhq.app.provider")

  private fun refusal(scheme: String?, authority: String?) = IncomingFile.refusal(scheme, authority, own)

  @Test
  fun aFilePathIsRefused() {
    // file:///data/user/0/dev.patchhq.app/files/mmkv/patch.mobile
    assertNotNull(refusal("file", ""))
    assertNotNull(refusal("file", null))
    assertNotNull(refusal("FILE", ""))
  }

  @Test
  fun patchsOwnProvidersAreRefused() {
    for (authority in own) {
      assertNotNull(refusal("content", authority))
      assertNotNull(refusal("content", "0@$authority"))
    }
  }

  @Test
  fun anythingElseThatIsNotAContentStreamIsRefused() {
    assertNotNull(refusal("android.resource", "dev.patchhq.app"))
    assertNotNull(refusal(null, null))
    assertNotNull(refusal("content", null))
  }

  @Test
  fun anotherAppsContentIsAccepted() {
    assertNull(refusal("content", "media"))
    assertNull(refusal("content", "10@media"))
    assertNull(refusal("content", "com.google.android.apps.photos.contentprovider"))
  }
}
