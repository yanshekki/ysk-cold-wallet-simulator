# Release notes

**YSK Limited** · [ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator)

Phone `hk.ysk.cws` · CWS Proxy `hk.ysk.cws.proxy`

The source tree is **1.3.0 (build 21)**. [GitHub Release v1.3.0](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/tag/v1.3.0) attaches the Apple-notarized macOS Direct installer ([CWS-Proxy-1.3.0-arm64.dmg](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg)) and Ubuntu 22.04/24.04 `.deb` packages ([amd64](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_amd64.deb) and [arm64](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_arm64.deb)); earlier GitHub Releases (`v1.1.0`..`v1.1.7`) are notes only.

Android is on [Google Play](https://play.google.com/store/apps/details?id=hk.ysk.cws) and iOS is on the [App Store](https://apps.apple.com/us/app/cws-cold-wallet-simulator/id6826850492). CWS Proxy for macOS is available as [CWS-Proxy-1.3.0-arm64.dmg](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg), and is listed on the [Mac App Store](https://apps.apple.com/us/app/cold-wallet-simulator-proxy/id6828389795) as **Cold Wallet Simulator Proxy** (Apple currently reports version 1.1.19; that listing is not the GitHub 1.3.0 installer). Source build guide: [../proxy-macos.md](../proxy-macos.md).

Seeds are not absolutely safe. The public statement is [../security.md](../security.md).

| Version | Note |
| --- | --- |
| 1.3.0 (build 21) | [1.3.0.md](1.3.0.md) — Wired USB mode (`usbmuxd` / `ADB` tunnel), native 64-byte USB HID device engine, zero-pairing Trezor USB |
| 1.2.1 (build 20) | [1.2.1.md](1.2.1.md) — Precision Bench UI, `cws-v3` (`AES-256-GCM-SIV`) lossless vault migration, 5-source entropy & seed codecs, `zh-HK` unification |
| 1.1.12 (build 18) | [1.1.12.md](1.1.12.md) — Ledger Avalanche 1.4.24 path roots; Tron SIGN P2 and 0.8.3 session / length |
| 1.1.9 (build 15) | [1.1.9.md](1.1.9.md) — Ledger Ethereum 1.24.0 SIGN_TX RLP, personal-sign u32, EIP-712 V2 |
| 1.1.8 (build 14) | [1.1.8.md](1.1.8.md) — Trezor 2.13.1 Solana v1 / sysvar; Ledger Cardano 8.0.11 address length |
| 1.1.7 (build 13) | [1.1.7.md](1.1.7.md) — preparing-wallet overlay after OS authenticator |
| 1.1.6 (build 12) | [1.1.6.md](1.1.6.md) — TON SIGN_TX cell hash, SIGN_DATA plaintext, GET_ADDRESS_PROOF TON Connect |
| 1.1.5 (build 11) | [1.1.5.md](1.1.5.md) — Cardano CIP-36 auxiliary, pool registration, and voting-procedure hashes |
| 1.1.4 (build 10) | [1.1.4.md](1.1.4.md) — remove the copy-phrase and copy-share buttons; show the proxy lock id on the phone |
| 1.1.3 (build 9) | [1.1.3.md](1.1.3.md) — proxy Bluetooth lock, vendor BLE service UUIDs |
| 1.1.2 (build 8) | [1.1.2.md](1.1.2.md) — Cardano canonical signing, transport tests, QR layout, camera preview |
| 1.1.1 (build 7) | [1.1.1.md](1.1.1.md) — hot-wallet baseline, including the phone confirm on public reads |
| 1.1.0 (build 6) | [1.1.0.md](1.1.0.md) — public source tree. Public listing stayed silent in this version |

Each note is historical. A later note does not rewrite an earlier one.

## 繁體中文（香港）

**YSK Limited** · [ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator)

手機套件 `hk.ysk.cws` · CWS Proxy 套件 `hk.ysk.cws.proxy`

原始碼樹是 **1.3.0（組建編號 21）**。[GitHub Release v1.3.0](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/tag/v1.3.0) 附上已完成 Apple 公證的 macOS 直裝映像檔（[CWS-Proxy-1.3.0-arm64.dmg](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg)）以及 Ubuntu 22.04／24.04 `.deb` 安裝包（[amd64](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_amd64.deb) 與 [arm64](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/hk.ysk.cws.proxy_1.3.0%2Bbuild21-1_arm64.deb)）；較早的 GitHub Releases（`v1.1.0`..`v1.1.7`）僅載有版本說明。

Android 已於 [Google Play](https://play.google.com/store/apps/details?id=hk.ysk.cws) 上架，iOS 已於 [App Store](https://apps.apple.com/us/app/cws-cold-wallet-simulator/id6826850492) 上架。CWS Proxy（macOS）可下載 [CWS-Proxy-1.3.0-arm64.dmg](https://github.com/yanshekki/ysk-cold-wallet-simulator/releases/download/v1.3.0/CWS-Proxy-1.3.0-arm64.dmg)，亦已於 [Mac App Store](https://apps.apple.com/hk/app/%E5%86%B7%E9%8C%A2%E5%8C%85%E6%A8%A1%E6%93%AC%E5%99%A8%E6%A9%8B%E6%8E%A5/id6828389795) 上架，名稱為「冷錢包模擬器橋接」（Apple 目前顯示版本 1.1.19；該商店版本並非 GitHub 的 1.3.0 安裝映像）。從原始碼組建見 [../proxy-macos.md](../proxy-macos.md)。

種子並非絕對安全。公開說明見 [../security.md](../security.md)。

| 版本 | 說明 |
| --- | --- |
| 1.3.0（組建編號 21） | [1.3.0.md](1.3.0.md) — 手機有線 USB 模式（`usbmuxd`／`ADB` 通道）、原生 64 位元組 USB HID 引擎、Trezor 免配對 USB |
| 1.2.1（組建編號 20） | [1.2.1.md](1.2.1.md) — Precision Bench 介面、`cws-v3`（`AES-256-GCM-SIV`）無損金庫遷移、五源隨機引擎與種子編解碼、`zh-HK` 統一 |
| 1.1.12（組建編號 18） | [1.1.12.md](1.1.12.md) — Ledger Avalanche 1.4.24 路徑根；Tron SIGN P2 與 0.8.3 工作階段／長度 |
| 1.1.9（組建編號 15） | [1.1.9.md](1.1.9.md) — Ledger Ethereum 1.24.0 SIGN_TX RLP、personal-sign u32、EIP-712 V2 |
| 1.1.8（組建編號 14） | [1.1.8.md](1.1.8.md) — Trezor 2.13.1 Solana v1／sysvar；Ledger Cardano 8.0.11 地址長度 |
| 1.1.7（組建編號 13） | [1.1.7.md](1.1.7.md) — 系統認證後的「正在準備錢包…」載入層 |
| 1.1.6（組建編號 12） | [1.1.6.md](1.1.6.md) — TON SIGN_TX cell 雜湊、SIGN_DATA 明文、GET_ADDRESS_PROOF TON Connect |
| 1.1.5（組建編號 11） | [1.1.5.md](1.1.5.md) — Cardano CIP-36 輔助登記、權益池登記與投票程序雜湊 |
| 1.1.4（組建編號 10） | [1.1.4.md](1.1.4.md) — 移除複製助記詞與複製份額按鈕；手機顯示代理程式的鎖定識別碼 |
| 1.1.3（組建編號 9） | [1.1.3.md](1.1.3.md) — 代理程式藍牙鎖定、供應商 BLE 服務 UUID |
| 1.1.2（組建編號 8） | [1.1.2.md](1.1.2.md) — Cardano 規範簽署、傳輸測試、二維碼版面、相機預覽 |
| 1.1.1（組建編號 7） | [1.1.1.md](1.1.1.md) — 熱錢包基線，包括手機對公開讀取的確認 |
| 1.1.0（組建編號 6） | [1.1.0.md](1.1.0.md) — 公開原始碼樹。此版本的公開列出保持靜默 |

每份說明都是當時的紀錄。較新的說明不會改寫較早的說明。
