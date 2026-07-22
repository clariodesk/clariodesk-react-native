#import <React/RCTBridgeModule.h>

// Objective-C bridge exposing the Swift `ClariodeskDeviceKey` to React Native.
// Promise-based; bytes are base64 strings (see the TS `NativeDeviceKey`).
// Works on both the legacy bridge and the new architecture via the interop
// layer (RN 0.74+).
@interface RCT_EXTERN_MODULE(ClariodeskDeviceKey, NSObject)

RCT_EXTERN_METHOD(publicKeySpkiDer:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(sign:(NSString *)messageBase64
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(exists:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(attestation:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(delete:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

+ (BOOL)requiresMainQueueSetup { return NO; }

@end
