# YSK Cold Wallet Simulator — Architecture Document

**Project:** `ysk-cold-wallet-simulator`  
**Product:** YSK Cold Wallet Simulator (CWS), version 1.3.0 (build 21)  
**Publisher:** YSK Limited  
**Product page:** https://ysk.hk/products/ysk-cold-wallet-simulator  
**Layout:** Expo TypeScript monorepo  
**Scope:** The phone acts as a Bluetooth or Wired USB (`usbmuxd` / `ADB` `CWSU` port `21326`) hardware-wallet peripheral for selected Ledger, Trezor, and OneKey models. USB HID is bridged by `apps/proxy` and `packages/native-proxy`. Air-gap QR lives in `packages/protocol-qr`.  
**Platforms:** Android and iOS on a physical phone. Simulators and Expo Go cannot advertise BLE. iOS keeps the radio in the foreground.  
**Protocols:** The handlers speak the vendor formats. They are not brand apps and they are not endorsed by those vendors.

---

## 1. Supported Products (Research Summary)

Only products that officially support BLE are included.

### Ledger (BLE APDU over GATT)

| Model          | BLE Support | Service UUID (Main)                          | Notes |
|----------------|-------------|----------------------------------------------|-------|
| Nano X         | Yes         | `13d63400-2c97-0004-0000-4c6564676572`      | Classic |
| Flex           | Yes         | `13d63400-2c97-3004-0000-4c6564676572`      | E-Ink touch |
| Stax           | Yes         | `13d63400-2c97-6004-0000-4c6564676572`      | Large E-Ink |
| Nano Gen5 (Apex) | Yes       | `13d63400-2c97-8004-0000-4c6564676572`      | Primary set; rare bootloader set `...-9004-...` |

**Characteristics (pattern for all models):**
- Notify: `...-0001-...`
- Write (with response): `...-0002-...`
- Write Command (without response): `...-0003-...`

**Framing (Ledger BLE Transport):**
- Tag `0x05` + 2-byte sequence (BE) + 2-byte length (BE) + payload
- Continuation packets continue the sequence
- Initial MTU negotiation via `0x08` query (default 20, negotiate up to ~153)
- APDU is standard ISO 7816-4 style (CLA INS P1 P2 Lc Data Le)

Source: [Ledger device identifiers](https://developers.ledger.com/docs/device-interaction/references/identifiers) and [`@ledgerhq/devices`](https://github.com/LedgerHQ/ledger-live/blob/develop/libs/ledgerjs/packages/devices/src/index.ts). Nano Gen5 normal mode is `8004`. The rare early-bootloader set `9004` is not advertised; this build simulates the app, not the bootloader.

Ledger models do not share a service UUID. Two phones simulating the same Ledger model do: that is how the hardware works. The phone OS assigns the radio address.

### Trezor

| Model     | BLE Support | Protocol     | Service UUID                              |
|-----------|-------------|--------------|-------------------------------------------|
| Safe 7    | Yes         | THP v2       | `8c000001-a59b-4d58-a9ad-073df69fa1b1`   |

**Characteristics:**
- RX (Write): `8c000002-a59b-4d58-a9ad-073df69fa1b1`
- TX (Notify): `8c000003-a59b-4d58-a9ad-073df69fa1b1`

**THP Layers:**
- L1: BLE packets (up to 244 bytes)
- L2: Framing (magic, channel, length, CRC-32)
- L3: Noise XX handshake (X25519 + AES-GCM) — mandatory encrypted channel
- L4: Protobuf application messages

Only Safe 7 has BLE. Older models are USB-only.

Source: [`trezorlib/transport/ble.py`](https://github.com/trezor/trezor-firmware/blob/main/python/src/trezorlib/transport/ble.py) (`8c000001` service, `8c000002` RX/write, `8c000003` TX/notify). The host transport does not require a separate push characteristic.

### OneKey

| Model              | Protocol | BLE Support | Notes |
|--------------------|----------|-------------|-------|
| Classic / Classic 1s / Pure | V1 | Yes | |
| Touch              | V1       | Yes | |
| Pro                | V1       | Yes | |
| Pro 2              | V2       | Yes | |
| Neo                | V2       | Yes | No camera |
| Mini               | V1       | **No** | Excluded |

**Common BLE UUIDs (all BLE models):** OneKey hosts scan one communication service and tell models apart by the GAP name (`K`/`T` + 4 digits, `Pro XXXX`, `Pro 2 XXXX`, `Neo XXXX`). Sharing this service UUID across OneKey models matches the hardware. CWS puts a per-phone 4-digit token in that name so two phones are not the same advertiser. The default placeholders (`K1234`, `Pro 2 A1B2`) are only the no-token form.

- Service: `00000001-0000-1000-8000-00805f9b34fb`
- Write: `00000002-0000-1000-8000-00805f9b34fb`
- Notify: `00000003-0000-1000-8000-00805f9b34fb`

Source: [OneKey low-level transport](https://developer.onekey.so/en/hardware-sdk/concepts/low-level-plugin/) and [`packages/shared/src/constants.ts`](https://github.com/OneKeyHQ/hardware-js-sdk/blob/onekey/packages/shared/src/constants.ts).

**Protocol V1 header:** Magic `3F 23 23` + 2-byte message type (BE) + 4-byte payload length (BE) + protobuf.  
**Protocol V2:** Raw chunks with CRC + sequence; no 3F2323 header. SDK assembles.

---

## 2. High-Level Architecture

```
ysk-cold-wallet-simulator/
├── apps/
│   ├── mobile/                 # Expo app (BLE peripheral + Wired USB cws-usb-gadget + vault + QR)
│   │   └── modules/cws-usb-gadget/ # Native iOS (usbmuxd) & Android (ADB) 127.0.0.1 loopback socket module
│   └── proxy/                  # Local HID/BLE/USB daemon + macOS CWS Proxy + usbForward + testnet host catalog
├── packages/
│   ├── contracts/              # Shared types (SeedSlot, Bip39Language with zh-HK, usbTunnel CWSU) + derivation/preview/EIP-712
│   ├── sdk/                    # createHandler, createUsbDeviceSession, 5-source entropyEngine, vaultCrypto (cws-v3), wordlists, slip39, bip85, proFormats, QR
│   ├── ui/                     # Precision Bench UI (HardwareDisplay, SegmentedControl, SigningModal, DeviceCard, LogEditor)
│   ├── protocol-ledger/        # Ledger APDU + BLE & 64B USB HID framing
│   ├── protocol-trezor/        # THP (Noise XX + protobuf) + direct USB Protobuf (handleUsbMessage)
│   ├── protocol-onekey/        # OneKey V1 + V2 + 64B USB HID bridge
│   ├── protocol-qr/            # UR / BBQR / PSBT / crypto-seed air-gap codecs
│   └── native-proxy/           # Rust BLE central + HID gadget used by apps/proxy
└── docs/
    ├── ARCHITECTURE.md
    └── wired-usb.md
```

**Principles:**
- Protocol packages contain real protocol logic (no mocks)
- `createHandler` in `@cws/sdk` is the BLE factory; `createUsbDeviceSession` is the 64-byte USB HID factory; QR export/scan is `exportQrAccountWithPolicy` / `QrAirgapSession`
- App owns BLE & Wired USB lifecycle, SecureStore vault, and session passphrase (RAM only)
- UI is mostly presentation; signing always goes through `ConfirmationPort` → `SigningModal`
- `contracts` is the shared type + preview layer, not types-only (RLP/ERC-20/EIP-712 live there so protocol-ledger does not import protocol-qr for hashing)

---

## 3. BLE Peripheral Layer

**Library choice:** `munim-bluetooth` (or `munim-bluetooth-peripheral`) — actively maintained, Expo-compatible, full peripheral + GATT server support on both Android and iOS.

**Why not react-native-ble-plx:** It is central-only (phone as client). Peripheral mode requires a dedicated library.

**Responsibilities:**
1. Advertise the exact Service UUID of the selected model
2. Advertise the local name from `bleGapLocalName` (Ledger short names such as `Nano X`; OneKey names with the phone's 4-digit token, such as `K4821` or `Pro 2 4821`)
3. Implement GATT server with the correct characteristics
4. Handle Write / WriteWithoutResponse → feed into protocol handler
5. Send Notify responses back to the connected host
6. Negotiate MTU where possible
7. Publish an unadvertised GATT service so CWS Proxy can write the host peripheral id (`CBPeripheral.identifier` on macOS). The phone shows that string as Device id. It is not invented on the phone: CoreBluetooth and Android do not expose the central's id to the advertiser.

**Android and iOS:** The phone advertises only while the app is on screen. The Android connected-device foreground service is removed, and iOS background modes are not set. Simulators and Expo Go cannot advertise BLE.

**BLE link:** This build does not use LE Secure Connections. A host that speaks the vendor protocol can continue after GATT is up. That is not a genuine-device attestation. Ledger Live’s genuine check is not expected to pass. Seeds are not absolutely safe. See `docs/security.md`.

---

### 3B. Wired USB Tunnel Layer (`CWSU` & `cws-usb-gadget`)

Stock iOS (XNU) and stock Android (SELinux) lock the USB Device Controller `VID/PID` descriptors to the OS, so App Store and Google Play apps cannot enumerate directly as `0x2c97` or `0x1209` USB HID hardware without desktop software. Instead, CWS 1.3.0 provides a store-compliant loopback USB tunnel (`docs/wired-usb.md`):

1. **Phone listener (`apps/mobile/modules/cws-usb-gadget`)**: Binds a standard TCP server strictly to `127.0.0.1:21326` (`INADDR_LOOPBACK` POSIX socket in `CwsUsbGadgetModule.swift` on iOS; `java.net.ServerSocket` in `CwsUsbGadgetModule.kt` on Android). No LAN/Wi-Fi exposure and no Local Network permission prompt.
2. **Phone 64-byte HID session (`createUsbDeviceSession` in `@cws/sdk`)**: Processes normalized 64-byte USB HID Output reports and emits 64-byte Input reports for Ledger (`0x0101` channel + `0x05` APDU), Trezor (`0x3f 0x23 0x23` USB Protobuf via `TrezorThpProtocolHandler.handleUsbMessage` on session `0`, bypassing BLE THP Noise XX pairing), and OneKey (`0x3f` V1 `3F2323` and V2 `5A` CRC frames).
3. **`CWSU` framing (`packages/contracts/src/usbTunnel.ts`)**: 10-byte header (`"CWSU"` + version `1` + frame type + `u32be` length, max `65,536` bytes) carrying `HELLO` (`0x01`), `HID_REPORT` (`0x02`), `PING`/`PONG` (`0x03`/`0x04`), and Ledger `APP_STATE` (`0x05`).
4. **Desktop discovery (`apps/proxy/src/usbMux.ts` & `usbTransport.ts`)**: Probes physical USB iPhones via `/var/run/usbmuxd` (`ListDevices` / `Connect`, ignoring Wi-Fi sync entries), USB Android phones via `adb forward tcp:0 tcp:21326`, and `127.0.0.1:21326` (via `yarn usb-forward` for the sandboxed macOS `CWS Proxy.app`). Passes 64-byte HID reports 1:1 to `VirtualHid` and supports `trezord` (`127.0.0.1:21325`) plus the built-in Testnet Host even when Bluetooth hardware is absent.

---

## 4. Seed handling

This section describes the vault. It does not make a seed safe. **Seeds are not absolutely safe.** There is no secure element. The public statement is [`docs/security.md`](security.md).

### Entropy engine & seed codecs

New secrets can be generated from two modes in `@cws/sdk` (`entropyEngine.ts`, `customEntropy.ts`, `wordlists.ts`, `slip39.ts`, `bip85.ts`, `proFormats.ts`):

1. **5-Source Hybrid Pool (`MultiSourceEntropySession`)**:
   - Pre-commits primary OS TRNG (`expo-crypto.getRandomBytesAsync` — iOS `SecRandomCopyBytes` / Android `SecureRandom`) via `SHA-256(osPrimary)` before user interaction, then mixes optional physical sources (2D chaos touch coordinates & micro-timing deltas, 100Hz MEMS accelerometer/gyroscope thermal noise, CMOS camera frame shot-noise) and secondary OS TRNG through `HKDF-SHA512` + NIST SP 800-90A `HMAC-DRBG`, gated by NIST SP 800-90B continuous health checks (Repetition Count Test, Adaptive Proportion Test, Shannon bit-balance, block uniqueness).
2. **Verifiable Manual Entropy & Pro Import/Derive Codecs**:
   - Base-6 dice, deterministic Coldcard `dice-sha256` (with CLI `shasum -a 256` verification instructions), coin flips, 52-card draws, binary bits, and hex entropy, with pattern/bias warnings.
   - 10-language BIP-39 (`en`, `zh-HK`, `zh-CN`, `ja`, `ko`, `es`, `fr`, `it`, `pt`, `cs`), 4-letter prefix expansion, final-word checksum calculator, 128/256-bit and Multi-Group Super-Shamir SLIP-39, BIP-85 deterministic child derivation, `SeedQR` / `CompactSeedQR` / `ur:crypto-seed` optical codecs, steel punch-plate indices (1–2048), raw BIP-32 hex seeds, and read-only `xprv`/`zprv` inspection.

- Never use `Math.random`, an insecure `crypto.getRandomValues` fallback, or an unverified WASM RNG.
- BIP-32 seed derivation from BIP-39 entropy (`entropyToBip32SeedZeroized`) streams normalized UTF-8 word bytes into `PBKDF2-HMAC-SHA512` and zeroizes temporary buffers without allocating persistent mnemonic JS strings during signing.
- Mnemonics and SLIP-39 shares are never written to the clipboard, and secret QR codes render as direct view matrices (`QrMatrix.tsx`) rather than cached `<Image>` files.

### Storage (`cws-v3` `AES-256-GCM-SIV` & Two-Phase Lossless Migration)

Vault secrets (`entropy` and optional SLIP-39 `shares`) are sealed via `sealAndVerifySlotSecret` in `packages/sdk/src/vaultCrypto.ts` before reaching `expo-secure-store`:

- **Envelope (`cws-v3:`)**: RFC 8452 `AES-256-GCM-SIV` (nonce-misuse resistant AEAD) keyed by per-write `HKDF-SHA512(kek32 || optional pinKey32, nonce12, "cws-vault-slot-v3|<slotId>|<purpose>")`, with `slotId`, `purpose`, and PIN state bound in AEAD `AAD` and verified via in-memory round-trip decryption before write.
- **Keychain / Keystore flags**: `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, plus `requireAuthentication: true` on release builds (`keychainRequiresAuthentication(isDevBuild())`). The first successful read caches a `Uint8Array` copy in process RAM until `lockVaultMemory()` zeroizes (`buf.fill(0)`) and clears all cached entropy, KEK, and PIN keys. Web builds refuse to store secrets.
- **Lossless Auto-Migration (`v1` / `cws-v2:` → `cws-v3:`)**: `openSlotSecret` retains permanent backwards compatibility with legacy `v1` (Base64 entropy / JSON shares) and `cws-v2:` (`AES-256-GCM`). On read (and silent post-unlock scan), legacy items write verified `cws-v3:` ciphertext to an encrypted recovery journal (`cws.mig.<purpose>.<id>`) before updating the primary key, self-healing automatically if an OS `delete + add` write is interrupted. `ensureKek32` never overwrites `KEK_KEY` on transient Keystore errors.
- **Portable Backups (`.cwsvault`)**: Password-encrypted (`PBKDF2-SHA512` + `AES-256-GCM-SIV`, backwards compatible with v1 `AES-256-GCM`).
- **Passphrase & QR Seed Export**: Session passphrases stay in `SecretSession` RAM only and surface `passphraseSource: 'host'` when supplied by a Trezor host. `crypto-seed` QR export encodes raw 16–32B BIP-39 entropy and requires `SigningModal` (`kind: 'export-seed'`).

### Multiple Seeds

Each seed is a `SeedSlot`:
- `id` (UUID), `label`, `brand` + `modelId`
- `backup` (`'bip39' | 'slip39' | 'raw-seed'`), `wordCount`, `wordlist` (`Bip39Language`, using `'zh-HK'` for Traditional Chinese)
- `xfp` (8-hex BIP-32 master fingerprint), `vaultEnvelope` (`1 | 2 | 3`)
- `createdAt`, optional per-slot `paths`
- Sealed entropy and optional SLIP-39 shares in `SecureStore` under slot-scoped keys

---

## 5. App Unlock (local authentication)

This repo has **no associated domain**, so full WebAuthn passkeys are not used. Unlock is `expo-local-authentication` (OS biometric / device passcode) in `apps/mobile/src/passkeys/session.ts`.

**Flow:**

1. Disclaimer, then Unlock.
2. Release: OS biometric / passcode, followed by Custom Vault PIN on `/unlock` when a Vault PIN is configured (`hasVaultPin()`). Success arms the wall-clock idle timer (`autoLockMinutes`, default 15, re-checked on foreground wake and optionally locked immediately on background).
3. Debug builds skip the OS unlock prompt, Android `FLAG_SECURE`, and the new-seed verify quiz. Release builds keep all three, and root `_layout.tsx` renders an opaque `PrivacyCurtain` when leaving active foreground state.
4. Session expiry or manual lock returns to `/unlock` and calls `lockVaultMemory()` + `SecretSession.wipe()` to zeroize all in-RAM byte buffers.

Unlock uses the OS authenticator. It is not a resident passkey.

---

## 6. Protocol Packages (Real Implementations)

Each package exports:

```ts
export interface ProtocolHandler {
  brand: 'ledger' | 'trezor' | 'onekey';
  models: string[];
  handleWrite(data: Uint8Array): Promise<Uint8Array | null>; // null = no response yet
  getServiceUUID(): string;
  getCharacteristics(): { write: string; notify: string; writeCmd?: string };
}
```

### protocol-ledger
- Parse Ledger BLE framing (`0x05` + seq + len)
- Reconstruct full APDU
- Dispatch common APDUs (GET_VERSION, GET_APP_NAME, etc.)
- For signing APDUs: show the review and wait for press-and-hold, then sign. A passphrase is optional and stays in session memory.
- Reply with proper framed response + status words (`0x9000` success)

#### Reported app version

Settings → Ledger catalog. The version on a row is what a host reads for that open app:

- App `GET_VERSION` major, minor, and patch bytes (Cardano is `CLA 0xD7 INS 0x00`: those three bytes plus the existing flags byte).
- ASCII version in `GET_APP_AND_VERSION` (`CLA 0xB0 INS 0x01`).

Dashboard `GET_VERSION` (`CLA 0xE0 INS 0x01`) stays the device OS string. App name strings and flag bytes stay as this build already sends them. The pick is also the version the APDU handlers branch on when upstream changed the stage map. Cardano `SIGN_TX` is the case that cannot share one P1 table: 8.x and 7.x use the same P1 bytes for different stages. See `docs/ledger-apdu.md`. Choosing a version does not load that binary. A version component above 255 is omitted, because the 3-byte reply cannot carry it. The current Polymesh string `8.8000001.7` stays selectable as the snapshot default; `GET_APP_AND_VERSION` still sends that full string.

Update Ledger apps loads two public Ledger endpoints for the selected device, provider 1: `v2/apps/by-target` (the default reported version, same as before) and `/api/applications` (every published build). The pick is kept when that version is still in the new list. Before an update, each model uses the bundled list in `ledgerVersionIndex.json` (Nano X, Stax, Flex, Nano G5; snapshot 29 Oct 2026). Cardano `7.0.0` is on Ledger’s club provider and is not in that default catalog. `7.1.1` through `7.3.1` are, and an older host that rejects 8.x and recommends “7.0” accepts those 7.x builds.

QR air-gap does not speak Ledger `GET_VERSION`. The desktop proxy forwards HID to the phone, so the phone’s pick is what the HID host reads. The proxy fills an empty `GET_APP_AND_VERSION` from its own bundled catalog only when the phone reply has no version.

### protocol-trezor
`packages/protocol-trezor` speaks THP for Trezor Safe 7. `framing.ts` handles L2 frames. `noise.ts` runs the Noise XX handshake. `proto.ts` handles protobuf messages after the channel is up. Wire notes and KEEP gaps are in `docs/vendor-protocols.md`. Signing still waits for the phone review.

### protocol-onekey
`packages/protocol-onekey` switches on the first packets. V1 (`framing.ts`) parses the `3F2323` header. V2 (`v2.ts`) handles chunked CRC frames. The review-before-sign rule is the same as Ledger. Wire notes are in `docs/vendor-protocols.md`.

**Important:** The phone UI must show the review before any signature is produced. Never auto-sign. A decoded EVM transaction shows the chain, the called address, the native amount, gas, and nonce. Contract calldata that is not an exact ERC-20 transfer or approve stays raw, and amounts inside that calldata are not shown. That review is not Ledger clear signing and does not run an e0/32 simulation.

---

## 7. App Flow

1. **Unlock** — OS biometric / device passcode (debug skip in development)
2. **Device** — Pick a model (`DeviceCard`), optional session passphrase, and either **Start advertising** (Bluetooth) or open the **Wired USB** tab and press **Start Wired USB** (`127.0.0.1:21326`)
3. **Seed Vault** — Generate / import BIP39 or SLIP-39, HD inspect
4. **Host** — On macOS, virtual HID is the CWS Proxy app (`docs/proxy-macos.md`, with `MenuBarExtra` keep-alive, `0600` token-authenticated Unix sockets, and `yarn usb-forward` for Wired USB). On Linux, `uhid` is `yarn proxy` or the Ubuntu package `hk.ysk.cws.proxy`. The unified **Precision Bench Workbench** places the simulated hardware mirror & Wired USB / Bluetooth device picker, **Testnet host** (Ledger, OneKey V1/V2, Trezor THP / USB, replay, and custom Raw APDU sender), and real-time semantic packet decoder side by side on desktop (`>= 1024px`), with a dedicated **`⚙ Settings`** page (`proxy-settings.json`) for display/automation preferences, Environment Doctor checks, and Browser WebHID self-tests. Signing still confirms on the phone.
5. **Signing Request** — `SigningModal` hold-to-confirm. Decoded EVM fields stay labeled. An exact ERC-20 transfer or approve shows the raw token amount; a PROVIDE_ERC20 ticker is labeled host-provided. Other calldata is not decoded. Long raw hex stays collapsed until it is expanded.
6. **QR air-gap** — Export account UR / scan sign requests via `@cws/sdk` QR helpers
7. **Stop** — Stop advertising, `resetLink`, wipe session seed

---

## 8. Dependencies

Declared versions live in each workspace `package.json`. The phone app uses Expo, `expo-secure-store`, `expo-local-authentication`, and `munim-bluetooth`. Cryptography uses `@noble/*` and `@scure/*`.

---

## 9. Limitations

The security statement for readers is `docs/security.md`. In short: seeds are not absolutely safe. This build has no secure element.

- **Proxy Bluetooth lock.** The desktop page lists compatible advertisers and connects only to the phone you pick. The choice is a peripheral id on this computer, not a seed. macOS needs Bluetooth permission for that copy of CWS Proxy. A rotated address or a new OS peripheral id will not match the saved lock. `cws-proxy --no-ui` without a lock file still auto-connects to the highest-ranked advertiser. RSSI is omitted when the stack does not report it.
- **BLE peripheral requires a physical phone.** Simulators and Expo Go cannot advertise GATT.
- **USB** `VID/PID` descriptors are locked by stock iOS (XNU) and stock Android (SELinux), so store apps cannot enumerate as a bare hardware USB HID gadget without host software. Desktop wallets that speak HID use Linux `uhid` (`cws-proxy` from the Ubuntu package `hk.ysk.cws.proxy`, or `yarn proxy`) or the macOS CWS Proxy app, forwarding 64-byte reports to the phone over Wired USB (`usbmuxd` / `ADB`, `docs/wired-usb.md`) or BLE. Virtual HID is not implemented on Windows.
- **Advertising stays in the foreground.** The Android connected-device foreground service is removed. iOS background modes are not set. Notify MTU stays 20 on iOS.
- **BLE link is not LE Secure Connections.** A host that speaks the vendor protocol can continue once GATT is up.
- **Real devices have secure elements.** This build does not. It is a simulator for development and interoperability testing. Do not hold real digital assets with it. Seeds are not absolutely safe.
- Host apps may perform extra checks (Genuine, certificates). Do not expect Ledger Live Genuine to pass.
- iOS has no `preventScreenCapture` equivalent to Android `FLAG_SECURE`. Release Android still sets FLAG_SECURE on Vault / secret screens; debug skips it so `adb screencap` QA can see the UI.

---

**Document version:** 1.3.0 (build 21)  
**Date:** 2026-12-06
