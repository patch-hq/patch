@file:OptIn(UnstableReactNativeAPI::class)

package dev.patchhq.app

import android.content.ClipData
import android.content.ClipDescription
import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.MimeTypeMap
import android.widget.EditText
import androidx.core.view.ContentInfoCompat
import androidx.core.view.OnReceiveContentListener
import androidx.core.view.ViewCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UIManager
import com.facebook.react.bridge.UIManagerListener
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.UIManagerHelper

/**
 * Image paste into the composer's TextInput — the way other Android apps do
 * it: an androidx `OnReceiveContentListener` on the EditText, declared for
 * image MIME types. That one listener receives BOTH the long-press → Paste of an
 * image on the clipboard AND a keyboard's image insertion (Gboard GIFs,
 * stickers, clipboard-chip images — `InputConnection.commitContent`).
 *
 * RN's TextInput has no paste event, so JS asks for this per input:
 * `attach(reactTag)` resolves the input's `ReactEditText` (an
 * `AppCompatEditText`, whose context-menu paste and input connection route
 * through `performReceiveContent` once a listener is set) through the UI manager
 * (Fabric) and installs the listener, waiting for the mount if the view has not
 * been created yet.
 *
 * TEXT IS UNTOUCHED: the listener only takes clip items whose URI resolves to
 * an image type and hands everything else back, so a text paste still goes
 * through ReactEditText's own paste-as-plain-text exactly as before.
 *
 * Each image is copied in on the spot (IncomingFile.kt). A copy that fails is
 * reported by name in `errors`, never dropped silently.
 *
 * Event `PatchPasteReceived`: `{ tag, files: [{ uri, name, mimeType, width?,
 * height? }], errors: [string] }` — `tag` says which input it landed in.
 */
class PatchPasteModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx) {

  companion object {
    const val EVENT = "PatchPasteReceived"
    private val MIME_TYPES = arrayOf("image/*")
  }

  override fun getName(): String = "PatchPaste"

  // RN NativeEventEmitter compliance (same as PatchShareModule).
  @ReactMethod fun addListener(eventName: String) {}

  @ReactMethod fun removeListeners(count: Int) {}

  /**
   * Install the image listener on the EditText behind React tag `tag`.
   *
   * JS asks from an effect, which runs once React has committed but before
   * Fabric has dispatched that commit's mount items to the UI thread, so the
   * view may not exist yet. In that case this waits for the mount that creates
   * it (`UIManagerListener.didMountItems`) rather than failing; `detach` ends
   * the wait if JS stops caring first.
   */
  @ReactMethod
  fun attach(tag: Int, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        val uiManager =
          UIManagerHelper.getUIManagerForReactTag(ctx, tag)
            ?: throw IllegalStateException("no UI manager for tag $tag")
        val view = uiManager.resolveView(tag)
        if (view != null) {
          install(tag, view)
          promise.resolve(null)
        } else {
          waitForMount(uiManager, tag, promise)
        }
      } catch (e: Throwable) {
        promise.reject("paste_attach_failed", e.message ?: e.javaClass.simpleName, e)
      }
    }
  }

  /** Stop waiting for `tag` to mount — the input went away before it did. */
  @ReactMethod
  fun detach(tag: Int) {
    UiThreadUtil.runOnUiThread {
      pending.remove(tag)?.let { (uiManager, waiter) ->
        uiManager.removeUIManagerEventListener(waiter.listener)
        waiter.promise.reject("paste_attach_cancelled", "input $tag was unmounted before it mounted")
      }
    }
  }

  private class Waiter(val promise: Promise, val listener: UIManagerListener)

  private val pending = HashMap<Int, Pair<UIManager, Waiter>>()

  private fun waitForMount(uiManager: UIManager, tag: Int, promise: Promise) {
    val listener =
      object : UIManagerListener {
        override fun didMountItems(uiManager: UIManager) {
          val view = uiManager.resolveView(tag) ?: return
          pending.remove(tag)
          uiManager.removeUIManagerEventListener(this)
          try {
            install(tag, view)
            promise.resolve(null)
          } catch (e: Throwable) {
            promise.reject("paste_attach_failed", e.message ?: e.javaClass.simpleName, e)
          }
        }

        override fun willDispatchViewUpdates(uiManager: UIManager) {}

        override fun willMountItems(uiManager: UIManager) {}

        override fun didDispatchMountItems(uiManager: UIManager) {}

        override fun didScheduleMountItems(uiManager: UIManager) {}
      }
    pending.remove(tag)?.let { (old, waiter) ->
      old.removeUIManagerEventListener(waiter.listener)
      waiter.promise.reject("paste_attach_cancelled", "input $tag was attached again")
    }
    pending[tag] = uiManager to Waiter(promise, listener)
    uiManager.addUIManagerEventListener(listener)
  }

  private fun install(tag: Int, view: View) {
    val edit =
      view as? EditText
        ?: throw IllegalStateException("view $tag is a ${view.javaClass.simpleName}, not an EditText")
    ViewCompat.setOnReceiveContentListener(edit, MIME_TYPES, ImageReceiver(tag))
    // A keyboard learns which MIME types a field accepts when it opens its
    // input connection. If the field already has one, reopen it so Gboard
    // offers images right away rather than after the next focus.
    if (edit.hasFocus()) {
      (ctx.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).restartInput(edit)
    }
  }

  private inner class ImageReceiver(private val tag: Int) : OnReceiveContentListener {
    override fun onReceiveContent(view: View, payload: ContentInfoCompat): ContentInfoCompat? {
      val description = payload.clip.description
      val split = payload.partition { item -> imageMime(item, description) != null }
      val images = split.first ?: return split.second
      // Copy NOW, on this (UI) thread: a keyboard's read grant is only
      // guaranteed while this call is running.
      val files = Arguments.createArray()
      val errors = Arguments.createArray()
      val clip = images.clip
      for (i in 0 until clip.itemCount) {
        val item = clip.getItemAt(i)
        try {
          files.pushMap(copyIn(item.uri, imageMime(item, description)!!))
        } catch (e: Throwable) {
          errors.pushString(e.message ?: e.javaClass.simpleName)
        }
      }
      val event =
        Arguments.createMap().apply {
          putInt("tag", tag)
          putArray("files", files)
          putArray("errors", errors)
        }
      try {
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(EVENT, event)
      } catch (_: Throwable) {
        // React instance torn down under a live EditText — there is no JS left
        // to deliver to, and throwing here would crash the paste.
      }
      return split.second
    }
  }

  /** The item's image MIME type, or null when it is not an image (text, a link, a PDF...). */
  private fun imageMime(item: ClipData.Item, description: ClipDescription): String? {
    val uri = item.uri ?: return null
    val resolved =
      try {
        ctx.contentResolver.getType(uri)
      } catch (_: SecurityException) {
        null
      }
    // The provider's own type first; the clip's declared image type when the
    // provider will not say (keyboards' providers often do not).
    val mime = resolved ?: description.filterMimeTypes("image/*")?.firstOrNull()
    return mime?.takeIf { it.startsWith("image/") }
  }

  private fun copyIn(uri: Uri, mime: String): WritableMap {
    val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "img"
    // Copying an image in Patch puts expo-clipboard's provider on the clipboard. It serves only
    // the image last copied, so that one may be pasted back; the app's other providers may not.
    val copy =
      IncomingFile.copy(
        ctx,
        uri,
        "pasted-image-${System.currentTimeMillis()}.$ext",
        allowedOwn = "${ctx.packageName}.ClipboardFileProvider",
      )
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(copy.file.path, bounds)
    return copy.toMap(mime).apply {
      if (bounds.outWidth > 0 && bounds.outHeight > 0) {
        putInt("width", bounds.outWidth)
        putInt("height", bounds.outHeight)
      }
    }
  }
}
