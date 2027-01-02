package dev.patchhq.app

import android.view.Window
import android.view.WindowManager.LayoutParams
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.interfaces.ExtraWindowEventListener
import com.facebook.react.uimanager.ViewManager

/**
 * Opens a Modal with the keyboard up when a field in it has the focus.
 *
 * A Modal is a window of its own. React Native asks for the keyboard as the field is attached,
 * before Android has given that window the input focus, and Android drops the request. Here the
 * window itself asks, and Android answers as it gives it the focus: once, as it clears
 * IS_FORWARD_NAVIGATION then, and only if a text field is focused.
 */
class ModalKeyboardPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    reactContext.addExtraWindowEventListener(ModalKeyboard)
    return emptyList()
  }

  override fun createViewManagers(
    reactContext: ReactApplicationContext,
  ): List<ViewManager<*, *>> = emptyList()
}

private object ModalKeyboard : ExtraWindowEventListener {
  override fun onExtraWindowCreate(window: Window) {
    window.setSoftInputMode(
      window.attributes.softInputMode or
        LayoutParams.SOFT_INPUT_STATE_VISIBLE or
        LayoutParams.SOFT_INPUT_IS_FORWARD_NAVIGATION,
    )
  }

  override fun onExtraWindowDestroy(window: Window) {}
}
