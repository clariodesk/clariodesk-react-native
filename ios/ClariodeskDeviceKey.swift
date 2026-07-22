import Foundation
import React
import Security

/// React Native native module hosting the ClarioDesk hardware-bound device key.
/// Direct port of the Flutter plugin's `ClariodeskPlugin.swift` — same Keychain
/// tag, same Secure Enclave generation + software fallback, same SPKI/DER wire
/// shapes. Bytes cross the RN bridge as base64 strings (see the TS
/// `NativeDeviceKey`), so `publicKeySpkiDer`/`sign` resolve base64.
///
/// On a dev build / bare app this module is linked → hardware-backed keys. In
/// Expo Go it is absent and the JS `SoftwareDeviceKey` is used instead; the
/// wire contract is identical either way.
@objc(ClariodeskDeviceKey)
class ClariodeskDeviceKey: NSObject {

  // Tag identifies the key in the Keychain. Identical to the Flutter plugin so
  // a host that ships both SDKs (it shouldn't) wouldn't collide, and so the
  // value is unmistakably ours. Bumping it forces a re-registration.
  private static let keyTag = "com.clariodesk.devicekey".data(using: .utf8)!

  @objc static func requiresMainQueueSetup() -> Bool { false }

  // MARK: - Exported methods

  @objc(publicKeySpkiDer:rejecter:)
  func publicKeySpkiDer(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let key = loadOrCreatePrivateKey(reject) else { return }
    guard let pub = SecKeyCopyPublicKey(key) else {
      reject("no_public_key", "SecKeyCopyPublicKey returned nil", nil)
      return
    }
    var error: Unmanaged<CFError>?
    guard let rawCF = SecKeyCopyExternalRepresentation(pub, &error) else {
      reject("public_key_export_failed",
             (error?.takeRetainedValue() as Error?)?.localizedDescription, nil)
      return
    }
    // 65 bytes: 0x04 || X || Y. Wrap with the P-256 SPKI prefix → 91-byte SPKI.
    let spki = wrapInSpki(uncompressedPoint: rawCF as Data)
    resolve(spki.base64EncodedString())
  }

  @objc(sign:resolver:rejecter:)
  func sign(
    _ messageBase64: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let message = Data(base64Encoded: messageBase64) else {
      reject("bad_args", "message not valid base64", nil)
      return
    }
    guard let key = loadOrCreatePrivateKey(reject) else { return }
    var error: Unmanaged<CFError>?
    // ecdsaSignatureMessageX962SHA256: SecKey SHA-256-hashes the input and emits
    // an ASN.1 DER signature — exactly what the server's verify path accepts.
    guard let sig = SecKeyCreateSignature(
      key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error
    ) else {
      reject("sign_failed",
             (error?.takeRetainedValue() as Error?)?.localizedDescription, nil)
      return
    }
    resolve((sig as Data).base64EncodedString())
  }

  @objc(exists:rejecter:)
  func exists(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(loadPrivateKey() != nil)
  }

  @objc(attestation:rejecter:)
  func attestation(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(isSecureEnclaveBacked() ? "secure_enclave" : "software")
  }

  @objc(delete:rejecter:)
  func delete(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    deleteKey()
    resolve(nil)
  }

  // MARK: - SPKI wrapping

  private let spkiPrefix: [UInt8] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86,
    0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
    0x42, 0x00,
  ]

  private func wrapInSpki(uncompressedPoint: Data) -> Data {
    var out = Data(capacity: spkiPrefix.count + uncompressedPoint.count)
    out.append(contentsOf: spkiPrefix)
    out.append(uncompressedPoint)
    return out
  }

  // MARK: - Key lifecycle

  private func loadOrCreatePrivateKey(_ reject: @escaping RCTPromiseRejectBlock) -> SecKey? {
    if let existing = loadPrivateKey() { return existing }
    return createPrivateKey(reject)
  }

  private func loadPrivateKey() -> SecKey? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: Self.keyTag,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecReturnRef as String: true,
    ]
    var ref: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &ref)
    guard status == errSecSuccess, let resolved = ref else { return nil }
    return (resolved as! SecKey)
  }

  private func createPrivateKey(_ reject: @escaping RCTPromiseRejectBlock) -> SecKey? {
    guard let access = SecAccessControlCreateWithFlags(
      kCFAllocatorDefault,
      kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      [.privateKeyUsage],
      nil
    ) else {
      reject("access_control_failed", "SecAccessControlCreateWithFlags returned nil", nil)
      return nil
    }

    let secureEnclave = isSecureEnclaveAvailable()
    var privateKeyAttrs: [String: Any] = [
      kSecAttrIsPermanent as String: true,
      kSecAttrApplicationTag as String: Self.keyTag,
      kSecAttrAccessControl as String: access,
    ]
    var attrs: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecPrivateKeyAttrs as String: privateKeyAttrs,
    ]
    if secureEnclave {
      attrs[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave
    }

    var error: Unmanaged<CFError>?
    if let key = SecKeyCreateRandomKey(attrs as CFDictionary, &error) { return key }

    // SEP present but generation failed (MDM, restore, etc.) → software fallback.
    if secureEnclave {
      attrs.removeValue(forKey: kSecAttrTokenID as String)
      privateKeyAttrs = [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: Self.keyTag,
      ]
      attrs[kSecPrivateKeyAttrs as String] = privateKeyAttrs
      error = nil
      if let key = SecKeyCreateRandomKey(attrs as CFDictionary, &error) { return key }
    }
    reject("key_create_failed",
           (error?.takeRetainedValue() as Error?)?.localizedDescription, nil)
    return nil
  }

  private func deleteKey() {
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: Self.keyTag,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    ]
    SecItemDelete(query as CFDictionary)
  }

  private func isSecureEnclaveAvailable() -> Bool {
    #if targetEnvironment(simulator)
    return false
    #else
    return true
    #endif
  }

  private func isSecureEnclaveBacked() -> Bool {
    return isSecureEnclaveAvailable() && loadPrivateKey() != nil
  }
}
