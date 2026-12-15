# YSK Cold Wallet Simulator

A phone application for developers and wallet teams who need to test interoperability with selected Bluetooth and USB hardware wallets.

Language: [中文](README.zh.md) · English

| | |
|---|---|
| **Company** | [YSK Limited](https://ysk.hk/) |
| **Website** | [https://ysk.hk/](https://ysk.hk/) |
| **Product** | [https://ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator) |
| **Contact** | [email@ysk.hk](mailto:email@ysk.hk) |
| **Version** | 1.3.0 (build 21) |
| **License** | MIT |

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Version 1.3.0 (build 21)** · [YSK Limited](https://ysk.hk) · [Product page](https://ysk.hk/products/ysk-cold-wallet-simulator)

[Google Play](https://play.google.com/store/apps/details?id=hk.ysk.cws) · [App Store](https://apps.apple.com/us/app/cws-cold-wallet-simulator/id6826850492) · [Mac App Store (Cold Wallet Simulator Proxy)](https://apps.apple.com/us/app/cold-wallet-simulator-proxy/id6828389795) · [APK](https://ysk.hk/downloads/CWS-1.3.0-21.apk) · [CWS Proxy macOS (.dmg)](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg) · [Ubuntu .deb (amd64)](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_amd64.deb) · [Ubuntu .deb (arm64)](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_arm64.deb)

Prefer Google Play. The APK is a sideload and may require allowing unknown sources. The App Store listing is free, requires iOS 16.4 or later, and is iPhone-focused. This repository does not attach an IPA.

Phone bundle `hk.ysk.cws` · CWS Proxy bundle `hk.ysk.cws.proxy`

Repository: [github.com/yanshekki/ysk-cold-wallet-simulator](https://github.com/yanshekki/ysk-cold-wallet-simulator/)

The phone seals a BIP-39, SLIP-39, or raw BIP-32 test secret in operating-system secure storage (`cws-v3` `AES-256-GCM-SIV` envelope with two-phase lossless migration) and speaks the vendor protocol with simulated hardware displays. A desktop proxy can present that phone as a USB HID device. Account data and air-gap signatures can also leave the phone as animated UR, BBQr, or SeedQR codes.

The phone app and the proxy UI include English, 繁體中文（香港）, Español, العربية, Português, Bahasa Indonesia, Français, 日本語, Русский, and Deutsch.

## Warning

CWS is a simulator. It is not a secure element. Ledger, Trezor, and OneKey do not endorse it. Do not use it to hold real digital assets.

**Seeds are not absolutely safe.** Read [docs/security.md](docs/security.md) before you generate or import a secret.

## Downloads

Version 1.3.0 (build 21). It adds Wired USB phone emulation (`CWSU` loopback tunnel on port `21326` over Apple `usbmuxd` on iOS and `ADB` on Android, with shared 64-byte native USB HID device sessions across Ledger, Trezor, and OneKey and zero-pairing Trezor USB bridging), building on 1.2.1's Precision Bench UI with simulated hardware screens, `cws-v3` (`AES-256-GCM-SIV` + `HKDF-SHA512` + `AAD`) vault sealing with two-phase lossless migration, Custom Vault PIN and `.cwsvault` encrypted backups, 5-source conditioned entropy engine, 10-language BIP-39 (`zh-HK` for Traditional Chinese), multi-group SLIP-39, BIP-85 child derivation, and `SeedQR`/`CompactSeedQR`/`ur:crypto-seed` codecs. Seeds are not absolutely safe.

[GitHub Release v1.3.0](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/tag/v1.3.0) attaches the Apple-notarized macOS installer ([CWS-Proxy-1.3.0-arm64.dmg](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg)) and the Ubuntu 22.04/24.04 Debian packages ([amd64 .deb](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_amd64.deb), [arm64 .deb](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_arm64.deb)). Full release history is in [docs/releases/README.md](docs/releases/README.md).

| Product | Where to get it |
| --- | --- |
| Android phone | Preferred: [Google Play](https://play.google.com/store/apps/details?id=hk.ysk.cws) (`hk.ysk.cws`) · [APK](https://ysk.hk/downloads/CWS-1.3.0-21.apk) |
| iOS phone | [App Store](https://apps.apple.com/us/app/cws-cold-wallet-simulator/id6826850492) |
| CWS Proxy, macOS | [CWS-Proxy-1.3.0-arm64.dmg](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg) (Apple silicon, macOS 13.0+; Developer ID signed & Apple notarized, zero-CLI Wired USB + Bluetooth). Also on the [Mac App Store](https://apps.apple.com/us/app/cold-wallet-simulator-proxy/id6828389795) as **Cold Wallet Simulator Proxy** (Apple currently reports version 1.1.19; that listing is not the GitHub 1.3.0 installer). Source build: [docs/proxy-macos.md](docs/proxy-macos.md). |
| CWS Proxy, Ubuntu | Package `hk.ysk.cws.proxy` for Ubuntu 22.04 & 24.04 (`glibc >= 2.34`): [amd64 .deb](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_amd64.deb) · [arm64 .deb](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_arm64.deb) (or build from source with `bash apps/proxy/linux/build-deb.sh`). Installs `cws-proxy` and `99-cws-uhid.rules`. See [Ubuntu package](#ubuntu-package). |
| CWS Proxy, other Linux | No package. From source: `yarn proxy`, after the `uhid` rule in Quick start. |
| CWS Proxy, Windows | No packaged download. From source: `yarn proxy` after building `@cws/native-proxy`. Virtual HID is not implemented on Windows, so this does not create a USB HID device. The local page is `http://127.0.0.1:8788`. |

Virtual HID exists for Linux (`/dev/uhid`, including the Ubuntu package) and for the macOS CWS Proxy app. It is not implemented for Windows.

Product version **1.3.0** and build **21** come from `apps/mobile/app.json` (`version`, `versionCode`, `buildNumber`). Expo prebuild writes the Android `versionName` / `versionCode` and the iOS `CFBundleShortVersionString` / `CFBundleVersion`. Workspace packages that ship with the app are version `1.3.0`. The macOS proxy marketing version and build are **1.3.0 (build 21)** (`MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` in the Xcode project).

## Quick start

Use a physical Android or iOS phone. A simulator and Expo Go cannot advertise Bluetooth.

1. Install from [Google Play](https://play.google.com/store/apps/details?id=hk.ysk.cws), the [App Store](https://apps.apple.com/us/app/cws-cold-wallet-simulator/id6826850492), or the [APK](https://ysk.hk/downloads/CWS-1.3.0-21.apk), or build the phone app from source.
2. Accept the warning, unlock, choose a model, and use a secret that does not control real assets.
3. Start advertising (for Bluetooth hosts), or open the **Wired USB** tab and press **Start Wired USB** when connecting to a desktop over a USB cable ([docs/wired-usb.md](docs/wired-usb.md)).
4. For desktop WebHID, start CWS Proxy (the macOS app, Ubuntu `cws-proxy` from the `.deb`, or `yarn proxy` on Linux) and press Start. Pick the phone in the device list (`⚡ ... (USB)` for a cabled `usbmuxd` / `ADB` phone, or the Bluetooth advertiser; on macOS App Sandbox run `yarn usb-forward` in a terminal for USB). Chrome can then open the virtual USB device. The local page is `http://127.0.0.1:8788`.

Start lists nearby CWS phones: advertised name, the Bluetooth id, and RSSI when the operating system reports it. Choose one phone. The proxy locks to that id until you press Unlock / Change device. The lock file stores the Bluetooth id and the advertised name, not a seed (`~/Library/Application Support/CWS Proxy/ble-lock.json` on macOS, `~/.config/cws-proxy/ble-lock.json` on Linux, or `$XDG_CONFIG_HOME/cws-proxy/ble-lock.json` when that variable is set). macOS needs Bluetooth permission for that copy of CWS Proxy. The proxy only forwards bytes. Signing stays on the phone. Details are in [docs/security.md](docs/security.md) and [docs/proxy-macos.md](docs/proxy-macos.md).

From source you need Node.js, Yarn 1.22.22, and Xcode or Android Studio for the native phone build. The proxy’s HID library also needs Rust.

```bash
corepack enable && corepack prepare yarn@1.22.22 --activate
yarn
cd apps/mobile
npx expo prebuild
npx expo run:android   # or run:ios
```

Linux proxy from source, from the repository root:

```bash
yarn workspace @cws/native-proxy build   # once
yarn proxy                               # http://127.0.0.1:8788
```

That path does not install a package. Copy `apps/proxy/udev/99-cws-uhid.rules` to `/etc/udev/rules.d/` and log in again. The rule sets group `plugdev` and mode `0660` on `/dev/uhid`, and sets `plugdev` (`0660`) plus `uaccess` on the virtual Ledger (`0x2c97`) and Trezor / OneKey (`0x1209`) `hidraw` nodes created under `/devices/virtual/misc/uhid/`. Ubuntu can install the same rule automatically with the `.deb` package below.

On macOS, virtual HID is the CWS Proxy app. Build and install steps are in [docs/proxy-macos.md](docs/proxy-macos.md). `yarn proxy` does not create that HID device.

### Ubuntu package

The package name is `hk.ysk.cws.proxy`. It is a `.deb` for Ubuntu amd64 and arm64 (glibc 2.34 or newer: Ubuntu 22.04 and 24.04). It installs:

- `/usr/bin/cws-proxy`
- a private Node.js 24 runtime and the proxy program under `/usr/lib/hk.ysk.cws.proxy`
- `/usr/lib/udev/rules.d/99-cws-uhid.rules`, byte-for-byte the same file as `apps/proxy/udev/99-cws-uhid.rules`

`postinst` creates the `plugdev` group if it is missing, writes `/etc/modules-load.d/cws-proxy.conf` so the kernel loads `uhid`, and runs `udevadm control --reload-rules`. `/dev/uhid` is group `plugdev`, mode `0660`. If your account is not in `plugdev`, add it and log in again before virtual HID works.

[GitHub Release v1.3.0](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/tag/v1.3.0) attaches prebuilt `amd64` (SHA-256 `9b6c4ba6d5211df0a8f35b91569e8a5cec69f90aecd3a7a9375c4fa58fc48cc7`) and `arm64` (SHA-256 `7d28e5dcbe00511653b22bbc6f1b53e15ff5b0376e315490be2f7d675219bccc`) `.deb` packages:

```bash
# Install directly from GitHub Release v1.3.0 (replace amd64 with arm64 on ARM Ubuntu):
curl -fLO "https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_amd64.deb"
sudo apt-get install -y "./hk.ysk.cws.proxy_1.3.0+build21-1_amd64.deb"
sudo usermod -aG plugdev "$USER"   # then log in again
cws-proxy                          # http://127.0.0.1:8788
```

Or build from source on Ubuntu ([`.github/workflows/cws-proxy-deb.yml`](.github/workflows/cws-proxy-deb.yml) runs the same steps on `ubuntu-24.04` and `ubuntu-24.04-arm`):

```bash
sudo apt-get install -y build-essential pkg-config libdbus-1-dev curl ca-certificates python3 xz-utils
# Node.js 22 or newer, Yarn 1.22.22, and Rust (rustup)
corepack enable && corepack prepare yarn@1.22.22 --activate
yarn
yarn workspace @cws/native-proxy build
bash apps/proxy/linux/build-deb.sh
bash apps/proxy/linux/check-deb.sh apps/proxy/dist/linux/hk.ysk.cws.proxy_*.deb
sudo apt-get install -y ./apps/proxy/dist/linux/hk.ysk.cws.proxy_*.deb
sudo usermod -aG plugdev "$USER"   # then log in again
cws-proxy                          # http://127.0.0.1:8788
```

On arm64 Ubuntu the script selects arm64 from `uname -m`. Pass `--arch amd64` or `--arch arm64` to override. `yarn workspace @cws/proxy deb` is the same build script.

Check the archive without installing:

```bash
dpkg-deb -I apps/proxy/dist/linux/hk.ysk.cws.proxy_*.deb
dpkg-deb -c apps/proxy/dist/linux/hk.ysk.cws.proxy_*.deb
bash apps/proxy/linux/check-deb.sh apps/proxy/dist/linux/hk.ysk.cws.proxy_*.deb
```

After install, `cws-proxy --help` should print usage, and `/usr/lib/udev/rules.d/99-cws-uhid.rules` should match the source rule. Opening `/dev/uhid` still needs membership in `plugdev` and a new login. A full HID session also needs the phone connected over Wired USB (`usbmuxd` / `ADB`) or advertising over Bluetooth.

`bash apps/proxy/linux/check-deb.sh` with no arguments builds a layout-check `.deb` whose Node binary and native addon are ELF stubs. Use that only to inspect the archive on a machine that cannot compile the Linux addon. Do not install it.

The package does not contain a seed, a keystore, or a provisioning profile. Seeds are not absolutely safe.

## What it speaks

### Device models

| Brand | Models | Phone transport |
| --- | --- | --- |
| Ledger | Nano X, Flex, Stax, Nano Gen5 | BLE APDU · Wired USB HID (`CWSU`) |
| Trezor | Safe 7 | BLE THP · Wired USB Protobuf (`CWSU`) |
| OneKey | Classic, Classic 1s, Pure, Touch, Pro (V1); Pro 2, Neo (V2) | BLE protobuf · Wired USB HID (`CWSU`) |

OneKey Mini has no BLE radio and is not simulated.

### Other transports

| Transport | What this version does |
| --- | --- |
| USB HID | macOS CWS Proxy (virtual HID), or Linux `cws-proxy` from the Ubuntu package or `yarn proxy` (`uhid`), forwards reports to the phone over Wired USB (`usbmuxd` on iOS, `ADB` on Android; see [docs/wired-usb.md](docs/wired-usb.md)) or BLE. There is no APDU allowlist. A Chrome site you connect can send any command the phone implements. Phantom may still fail to finish unlock. |
| Trezor Bridge | The proxy can answer `http://127.0.0.1:21325` so a Trezor-compatible host can enumerate a device. The bridge reflects the request `Origin`. |
| QR | UR and BBQr for account keys and output descriptors. A backup-seed QR is produced only after on-device confirmation. |

Scan targets shown in the app, by format:

| Format | Where the app tells you to scan |
| --- | --- |
| Account UR (Keystone-style and the same family) | Rabby, MetaMask |
| Ethereum multi-account UR | OKX. Rabby and MetaMask reject this format. |
| Bitcoin account | Sparrow or BlueWallet, as a watch-only import |
| Bitcoin output descriptor | Sparrow |
| BBQr xpub | Sparrow, as a Coldcard QR import |
| Backup seed | On-device confirmation first. The code contains the secret. |

A named host can still fail to scan or to finish a screen. See known gaps in [docs/security.md](docs/security.md).

### Chains

Default paths live in `packages/contracts`. A host may request another path. Signing and address export exist for these chains. Opening a Ledger app name does not mean every screen in every host is finished.

| Chain | Default path |
| --- | --- |
| Bitcoin legacy | `m/44'/0'/0'/0/0` |
| Bitcoin nested SegWit | `m/49'/0'/0'/0/0` |
| Bitcoin native SegWit | `m/84'/0'/0'/0/0` |
| Bitcoin Taproot | `m/86'/0'/0'/0/0` |
| Ethereum and EVM-style paths | `m/44'/60'/0'/0/0` |
| Avalanche X/P | `m/44'/9000'/0'/0/0` |
| Solana (Ledger) | `m/44'/501'/0'` |
| Solana (Phantom) | `m/44'/501'/0'/0'` |
| Cosmos | `m/44'/118'/0'/0/0` |
| Tron | `m/44'/195'/0'/0/0` |
| XRP | `m/44'/144'/0'/0/0` |
| Cardano | `m/1852'/1815'/0'/0/0` |
| Polkadot | `m/44'/354'/0'/0'/0'` |
| TON | `m/44'/607'/0'/0'/0'/0'` |
| Aptos | `m/44'/637'/0'/0'/0'` |
| Sui | `m/44'/784'/0'/0'/0'` |
| NEAR | `m/44'/397'/0'/0'/1'` |
| Litecoin | `m/84'/2'/0'/0/0` |
| Dogecoin | `m/44'/3'/0'/0/0` |
| Stellar | `m/44'/148'/0'` |
| Tezos | `m/44'/1729'/0'` |
| BNB Beacon | `m/44'/714'/0'/0/0` |

Litecoin and Dogecoin use the Bitcoin handler. A bundled Ledger app catalog lets a host open an app name, including names that have no dedicated signing handler. Those names resolve as an unknown family.

Settings → Ledger catalog can pick a published version for each app. That is the version a host reads from the open app. It does not switch CWS to that older app’s commands. Update Ledger apps reloads names and versions from Ledger’s public catalog for the selected device. Until then, the list is the bundled catalog for that device.

A transaction signature, a message signature, and a backup-seed export wait for press-and-hold on the phone and, on a release build, for the OS authenticator. A public account or extended-public-key read also confirms. One confirm covers that read and the next 15 public reads for 60 seconds. It does not sign. While the phone is advertising, the Device screen says that a connected host can derive addresses.

## Security

The secret is sealed in a `cws-v3` (`RFC 8452 AES-256-GCM-SIV` + `HKDF-SHA512` + `AAD`) envelope inside `expo-secure-store` with `WHEN_UNLOCKED_THIS_DEVICE_ONLY` (plus `requireAuthentication` in release builds), and legacy `v1`/`v2` slots upgrade losslessly via a two-phase encrypted recovery journal (`cws.mig.*`). An optional Custom Vault PIN adds a second key factor, and `.cwsvault` exports password-encrypted backups. Decrypted byte buffers in RAM are zeroized on lock (`lockVaultMemory`), wall-clock idle time is enforced across sleep/wake, secret QRs render as direct view matrices without writing temporary image files, and a top-level privacy curtain masks the app switcher. The phrase is not written to the clipboard, and phrase/share screens do not offer a copy button. Import reads the clipboard only after Paste is confirmed. A release build asks the OS authenticator before reveal, import, save, sign, and seed export. Android release builds set `FLAG_SECURE`. Those skips exist only when `__DEV__` is true.

That is not hardware-wallet safety. The hot-wallet baseline is progress toward Phantom, Rabby, and MetaMask mobile. It is not a secure element. Compatibility choices that stay open in 1.3.0:

- WebHID forwards reports with no command allowlist.
- The local trezord bridge on `127.0.0.1` reflects the request `Origin`.
- iOS warns on capture and does not black the live image. That warn-only choice is intentional, because blanking also blanks mirroring.
- iOS does not expose a BLE link key.

Anyone who can unlock the phone, debug the process, photograph the screen, or connect a host can reach more than the UI shows. Details, platform limits, and known host gaps are in [docs/security.md](docs/security.md).

## Testing

What was run, and what was not, is in [docs/testing.md](docs/testing.md). In October 2026 a person reported four sessions on 1.1.0 (build 6): near.com over Ledger Bluetooth, Core and one Rabby trade on lfj.gg through CWS Proxy, and app.rhea.finance over Ledger Bluetooth. Each note is that host on that path. Known gaps stay open. Seeds are not absolutely safe.

## Documentation

| Document | What it is |
| --- | --- |
| [README.zh.md](README.zh.md) | 中文產品頁：同一版本、警告、下載與文件索引 |
| [docs/wired-usb.md](docs/wired-usb.md) | Wired USB mode (`usbmuxd` & `ADB` tunnel to CWS Proxy) |
| [docs/proxy-macos.md](docs/proxy-macos.md) | Build CWS Proxy on macOS. Also listed on the Mac App Store |
| [docs/security.md](docs/security.md) | Public security statement |
| [docs/testing.md](docs/testing.md) | What was tested, and what was not |
| [docs/releases/README.md](docs/releases/README.md) | Release notes index |
| [docs/releases/1.3.0.md](docs/releases/1.3.0.md) | Bilingual notes for 1.3.0 (build 21) |
| [docs/releases/1.2.1.md](docs/releases/1.2.1.md) | Bilingual notes for 1.2.1 (build 20) |
| [docs/releases/1.1.12.md](docs/releases/1.1.12.md) | Bilingual notes for 1.1.12 (build 18) |
| [docs/releases/1.1.9.md](docs/releases/1.1.9.md) | Bilingual notes for 1.1.9 (build 15) |
| [docs/releases/1.1.7.md](docs/releases/1.1.7.md) | Bilingual notes for 1.1.7 (build 13) |
| [docs/releases/1.1.6.md](docs/releases/1.1.6.md) | Bilingual notes for 1.1.6 (build 12) |
| [docs/releases/1.1.5.md](docs/releases/1.1.5.md) | Bilingual notes for 1.1.5 (build 11) |
| [docs/releases/1.1.4.md](docs/releases/1.1.4.md) | Bilingual notes for 1.1.4 (build 10) |
| [docs/releases/1.1.3.md](docs/releases/1.1.3.md) | Bilingual notes for 1.1.3 (build 9) |
| [docs/releases/1.1.2.md](docs/releases/1.1.2.md) | Bilingual notes for 1.1.2 (build 8) |
| [docs/releases/1.1.1.md](docs/releases/1.1.1.md) | Bilingual notes for 1.1.1 (build 7), the hot-wallet baseline |
| [docs/releases/1.1.0.md](docs/releases/1.1.0.md) | Bilingual notes for 1.1.0 (build 6) |
| [docs/store/README.md](docs/store/README.md) | Mac App Store screenshot index |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Engineering layout |
| [docs/ledger-apdu.md](docs/ledger-apdu.md) | Ledger APDU stages, response lengths, and what CWS still does not implement |
| [docs/vendor-protocols.md](docs/vendor-protocols.md) | Trezor, OneKey, and QR type strings, including what is not implemented |
| [SECURITY.md](SECURITY.md) | How to report a security issue |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Review, tests, and secrets to keep out of git |
| [LICENSE](LICENSE) | MIT License. Copyright YSK Limited |

## Licence

[MIT](LICENSE). Copyright © 2026 YSK Limited.

MIT does not make CWS a secure element, and it does not make this software a product of Ledger, Trezor, or OneKey. Seeds are not absolutely safe. Read [docs/security.md](docs/security.md).

---

[YSK Limited](https://ysk.hk/) · [https://ysk.hk/](https://ysk.hk/) · [email@ysk.hk](mailto:email@ysk.hk)

Copyright © 2026 YSK Limited.
