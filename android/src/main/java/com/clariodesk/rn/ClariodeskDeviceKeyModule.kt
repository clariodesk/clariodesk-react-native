package com.clariodesk.rn

import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec

/**
 * React Native native module hosting the ClarioDesk hardware-bound device key.
 * Direct port of the Flutter plugin's `ClariodeskPlugin.kt` — same AndroidKeyStore
 * alias, StrongBox→TEE fallback, and SPKI/DER wire shapes. Bytes cross the bridge
 * as base64 strings (see the TS `NativeDeviceKey`).
 *
 * Present on a dev build / bare app → hardware-backed keys. Absent in Expo Go →
 * the JS `SoftwareDeviceKey` is used; the wire contract is identical.
 */
class ClariodeskDeviceKeyModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod
  fun publicKeySpkiDer(promise: Promise) {
    try {
      loadOrCreatePrivateKey()
      // For EC keys the JCA PublicKey.encoded form IS SPKI-DER — no wrapping.
      val pub = loadPublicKey()
      val factory = KeyFactory.getInstance(KeyProperties.KEY_ALGORITHM_EC)
      val spec = factory.getKeySpec(pub, X509EncodedKeySpec::class.java)
      promise.resolve(Base64.encodeToString(spec.encoded, Base64.NO_WRAP))
    } catch (e: Throwable) {
      promise.reject("native_error", e.message, e)
    }
  }

  @ReactMethod
  fun sign(messageBase64: String, promise: Promise) {
    try {
      val message = Base64.decode(messageBase64, Base64.NO_WRAP)
      val key = loadOrCreatePrivateKey()
      val sig = Signature.getInstance("SHA256withECDSA")
      sig.initSign(key)
      sig.update(message)
      // ASN.1 DER — the server's verify path converts DER → P-1363.
      promise.resolve(Base64.encodeToString(sig.sign(), Base64.NO_WRAP))
    } catch (e: Throwable) {
      promise.reject("native_error", e.message, e)
    }
  }

  @ReactMethod
  fun exists(promise: Promise) {
    try {
      promise.resolve(loadPrivateKey() != null)
    } catch (e: Throwable) {
      promise.reject("native_error", e.message, e)
    }
  }

  @ReactMethod
  fun attestation(promise: Promise) {
    try {
      promise.resolve(attestationString())
    } catch (e: Throwable) {
      promise.reject("native_error", e.message, e)
    }
  }

  @ReactMethod
  fun delete(promise: Promise) {
    try {
      deleteKey()
      promise.resolve(null)
    } catch (e: Throwable) {
      promise.reject("native_error", e.message, e)
    }
  }

  // --- Key lifecycle ----------------------------------------------------

  private fun loadOrCreatePrivateKey(): PrivateKey = loadPrivateKey() ?: createKey()

  private fun loadPrivateKey(): PrivateKey? {
    val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    return ks.getKey(KEY_ALIAS, null) as? PrivateKey
  }

  private fun loadPublicKey(): PublicKey {
    val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val cert = ks.getCertificate(KEY_ALIAS)
      ?: throw IllegalStateException("certificate missing for $KEY_ALIAS")
    return cert.publicKey
  }

  private fun createKey(): PrivateKey {
    val builder = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
    // No setUserAuthenticationRequired — no biometric/PIN prompt per request.

    val supportsStrongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
      reactApplicationContext.packageManager
        .hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    if (supportsStrongBox) builder.setIsStrongBoxBacked(true)

    val generator = KeyPairGenerator.getInstance(
      KeyProperties.KEY_ALGORITHM_EC, ANDROID_KEYSTORE
    )
    return try {
      generator.initialize(builder.build())
      generator.generateKeyPair().private
    } catch (e: StrongBoxUnavailableException) {
      // StrongBox advertised but unavailable now → fall back to TEE.
      val tee = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .build()
      generator.initialize(tee)
      generator.generateKeyPair().private
    }
  }

  private fun deleteKey() {
    val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS)
  }

  private fun attestationString(): String {
    val key = loadPrivateKey() ?: return "software"
    val factory = KeyFactory.getInstance(key.algorithm, ANDROID_KEYSTORE)
    val info = factory.getKeySpec(key, KeyInfo::class.java) as KeyInfo
    return when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && info.isInsideSecureHardware &&
        info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
      info.isInsideSecureHardware -> "tee"
      else -> "software"
    }
  }

  companion object {
    const val NAME = "ClariodeskDeviceKey"
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "clariodesk_device_key"
  }
}
