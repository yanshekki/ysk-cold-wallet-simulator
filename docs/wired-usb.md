# Wired USB Mode (`usbmuxd` & `ADB` Loopback Tunnel)

**Version 1.3.0 (build 21)** · [YSK Limited](https://ysk.hk) · [ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator)

Phone bundle `hk.ysk.cws` · CWS Proxy bundle `hk.ysk.cws.proxy`

Seeds are not absolutely safe. CWS is a simulator, not a secure element. Read [security.md](security.md) before you generate or import a secret.

## Platform boundary

Stock iOS (XNU) and stock Android (SELinux) lock the phone's USB Device Controller descriptors (`idVendor`, `idProduct`, and interface classes) to the operating system. Store-compliant apps on the App Store and Google Play cannot reprogram a phone's physical USB port to enumerate directly as `0x2c97` (Ledger) or `0x1209` (Trezor / OneKey) on a bare host without desktop software.

CWS 1.3.0 solves wired USB testing within standard App Store and Google Play rules by pairing a **native 64-byte USB HID device engine on the phone** (`createUsbDeviceSession` in `@cws/sdk`) with a **loopback TCP tunnel (`127.0.0.1:21326`, `CWSU` binary framing)** carried over the physical USB cable to `CWS Proxy`:

- **iOS (`usbmuxd`)**: `CwsUsbGadgetModule.swift` binds a POSIX IPv4 socket strictly to `127.0.0.1:21326` (`INADDR_LOOPBACK`). `CWS Proxy` connects over the Lightning or USB-C cable via Apple's system `/var/run/usbmuxd` multiplexer (`ListDevices` / `Connect`, ignoring Wi-Fi sync devices), with zero Bluetooth radio traffic and zero iOS Local Network permission prompts.
- **Android (`ADB`)**: `CwsUsbGadgetModule.kt` binds `java.net.ServerSocket` strictly to `127.0.0.1:21326`. `CWS Proxy` forwards an ephemeral host port over USB via `adb forward tcp:0 tcp:21326` and removes the forward on disconnect.
- **Desktop Virtual HID & `trezord`**: `CWS Proxy` mounts the virtual USB HID device (`IOHIDUserDevice` in the signed macOS `CWS Proxy.app`, `/dev/uhid` in Linux `cws-proxy`) and passes 64-byte HID reports 1:1 to the phone. Desktops and Linux VMs without Bluetooth hardware can still connect over Wired USB.

## USB HID identities & protocols

| Brand | Simulated models | VID | PID | Usage Page | Phone USB session behaviour |
| --- | --- | --- | --- | --- | --- |
| Ledger | Nano X, Flex, Stax, Nano Gen5 | `0x2c97` | `0x4001`, `0x7001`, `0x6001`, `0x8001` | `0xffa0` | 64-byte `0x0101` channel + `0x05` APDU framing (`LedgerProtocolHandler`) |
| Trezor | Safe 7 | `0x1209` | `0x53c0` | `0xff00` | 64-byte `0x3f 0x23 0x23` USB Protobuf (`handleUsbMessage` on session `0`); no 6-digit BLE THP pairing code; serves `trezord` on `127.0.0.1:21325` |
| OneKey | Classic, Classic 1s, Pure, Touch, Pro (V1); Pro 2, Neo (V2) | `0x1209` | `0x4f4b`, `0x4f4c`, `0x4f4d` | `0xff00` | 64-byte `0x3f` HID reports for V1 (`3F2323`) and V2 (`5A` CRC frames) |

## `CWSU` wire frame (`packages/contracts/src/usbTunnel.ts`)

Every frame over `127.0.0.1:21326` begins with a 10-byte header (`"CWSU"` magic + `u8` version `1` + `u8` frame type + `u32be` payload length, max `65,536` bytes):

- `0x01` `HELLO`: JSON metadata (`modelId`, `brand`, `vendorId`, `productId`, `usagePage`, `serviceUUID`, `openAppName`, `platform`, `deviceLabel`) sent immediately on connect.
- `0x02` `HID_REPORT`: normalized 64-byte USB HID report (`Host -> Phone` Output report or `Phone -> Host` Input report).
- `0x03` / `0x04` `PING` / `PONG`: keep-alive echo frames.
- `0x05` `APP_STATE`: bidirectional Ledger open-app name sync (`BOLOS`, `Ethereum`, `Bitcoin`, etc.).

## Quick start

1. Build and install the native phone app once so Expo autolinking includes `cws-usb-gadget`:
   ```bash
   yarn
   cd apps/mobile
   npx expo prebuild
   npx expo run:ios       # or npx expo run:android
   ```
2. On the phone, unlock CWS, choose a test seed, open the **Wired USB** tab on the Device screen, and press **Start Wired USB** (on Android, CWS checks `Settings.Global.DEVELOPMENT_SETTINGS_ENABLED` and `Settings.Global.ADB_ENABLED` first and shows an alert with an **Open Settings** shortcut if Developer Mode or USB debugging is off).
3. Plug the phone into the computer with a USB data cable (on Android, keep Developer Mode and USB debugging enabled and authorize the host).
4. Start `CWS Proxy`:
   - **Linux (`uhid`)**: run `cws-proxy` (from `hk.ysk.cws.proxy`) or `yarn proxy`, open `http://127.0.0.1:8788`, press **Start**, and pick `⚡ ... (iOS USB)` or `⚡ ... (Android USB)`.
   - **macOS (`CWS Proxy.app`)**:
     - **Direct `.dmg` (Developer ID, non-sandboxed)**: press **Start** inside `CWS Proxy.app` and pick `⚡ ... (iOS USB)` or `⚡ ... (Android USB)` directly — no terminal command is needed (`CWS Proxy.app` talks directly to `/var/run/usbmuxd` and `adb`).
     - **Mac App Store / Sandboxed build (`com.apple.security.app-sandbox`)**: run the local USB mux forwarder in a terminal so the sandboxed container (`APP_SANDBOX_CONTAINER_ID`) reaches `usbmuxd` or `adb` via `127.0.0.1:21326`:
       ```bash
       yarn usb-forward
       ```
       Then press **Start** inside `CWS Proxy.app` and pick the `⚡ ... (USB)` entry.

Signing still requires press-and-hold on the phone (and the OS authenticator on release builds). Seeds are not absolutely safe.

## Related pages

- [proxy-macos.md](proxy-macos.md)
- [security.md](security.md)
- [testing.md](testing.md)
- [ARCHITECTURE.md](ARCHITECTURE.md)
- [releases/1.3.0.md](releases/1.3.0.md)
- [../README.md](../README.md)

---

## 繁體中文（香港）

**版本 1.3.0（組建編號 21）** · [YSK Limited](https://ysk.hk) · [ysk.hk/products/ysk-cold-wallet-simulator](https://ysk.hk/products/ysk-cold-wallet-simulator)

手機套件識別碼 `hk.ysk.cws` · CWS Proxy 套件識別碼 `hk.ysk.cws.proxy`

種子並非絕對安全。CWS 是模擬器，不是安全元件。產生或匯入秘密資料之前，請先閱讀 [security.md](security.md)。

### 作業系統與平台邊界

未改動的 iOS（XNU）與標準 Android（SELinux）均將手機的 USB 裝置控制器描述符（`idVendor`、`idProduct` 及介面類別）鎖定於作業系統層。符合 App Store 與 Google Play 規範的應用程式無法在沒有電腦端軟件配合下，直接將手機實體 USB 埠改寫為 `0x2c97`（Ledger）或 `0x1209`（Trezor／OneKey）硬體 HID 裝置。

CWS 1.3.0 在完全符合商店審核規範的前提下，結合**手機端原生 64 位元組 USB HID 協議引擎**（`@cws/sdk` 的 `createUsbDeviceSession`）與經實體 USB 線傳輸的**本機迴路 TCP 通道（`127.0.0.1:21326`，`CWSU` 二進位封裝）**連接 `CWS Proxy`：

- **iOS（`usbmuxd`）**：`CwsUsbGadgetModule.swift` 建立嚴格綁定 `127.0.0.1:21326`（`INADDR_LOOPBACK`）的 POSIX IPv4 通訊端。`CWS Proxy` 經 Apple 系統內置 `/var/run/usbmuxd` 多工器（`ListDevices`／`Connect`，自動排除 Wi-Fi 同步裝置）透過 Lightning 或 USB-C 線直連手機，完全免除藍牙廣播干擾，亦不會觸發 iOS 區域網路權限提示。
- **Android（`ADB`）**：`CwsUsbGadgetModule.kt` 將 `java.net.ServerSocket` 嚴格綁定於 `127.0.0.1:21326`。`CWS Proxy` 經 USB 線執行 `adb forward tcp:0 tcp:21326` 自動分配本機臨時埠號，並於斷線時自動清除轉發規則。
- **桌面虛擬 HID 與 `trezord`**：`CWS Proxy` 於電腦端掛載虛擬 USB HID 裝置（macOS 已簽署 `CWS Proxy.app` 使用 `IOHIDUserDevice`；Linux `cws-proxy` 使用 `/dev/uhid`），並把 64 位元組 HID 報告一對一直通手機。即使桌面電腦或 Linux 虛擬機沒有藍牙硬體，仍可經有線 USB 正常連線。

### USB HID 識別碼與協議行為

| 品牌 | 模擬型號 | VID | PID | Usage Page | 手機端 USB 工作階段行為 |
| --- | --- | --- | --- | --- | --- |
| Ledger | Nano X、Flex、Stax、Nano Gen5 | `0x2c97` | `0x4001`、`0x7001`、`0x6001`、`0x8001` | `0xffa0` | 64 位元組 `0x0101` 通道 + `0x05` APDU 封裝（`LedgerProtocolHandler`） |
| Trezor | Safe 7 | `0x1209` | `0x53c0` | `0xff00` | 64 位元組 `0x3f 0x23 0x23` 原生 USB Protobuf（`handleUsbMessage`，工作階段 `0`）；免除 6 位數藍牙 THP 配對碼，並同時提供 `127.0.0.1:21325` `trezord` 橋接 |
| OneKey | Classic、Classic 1s、Pure、Touch、Pro（V1）；Pro 2、Neo（V2） | `0x1209` | `0x4f4b`、`0x4f4c`、`0x4f4d` | `0xff00` | 64 位元組 `0x3f` HID 報告，支援 V1（`3F2323`）及 V2（`5A` CRC 框架） |

### `CWSU` 封包格式（`packages/contracts/src/usbTunnel.ts`）

經 `127.0.0.1:21326` 傳遞的每個封包均以 10 位元組標頭開首（`"CWSU"` 魔術字元 + `u8` 版本 `1` + `u8` 封包類型 + `u32be` 負載長度，上限 `65,536` 位元組）：

- `0x01` `HELLO`：連線建立時即時發送的 JSON 元資料（`modelId`、`brand`、`vendorId`、`productId`、`usagePage`、`serviceUUID`、`openAppName`、`platform`、`deviceLabel`）。
- `0x02` `HID_REPORT`：標準化 64 位元組 USB HID 報告（主機至手機 Output 報告，或手機至主機 Input 報告）。
- `0x03`／`0x04` `PING`／`PONG`：連線保活回應封包。
- `0x05` `APP_STATE`：雙向同步 Ledger 已開啟應用程式名稱（如 `BOLOS`、`Ethereum`、`Bitcoin`）。

### 快速開始

1. 從原始碼組建並安裝一次手機原生應用程式，使自動連結載入 `cws-usb-gadget`：
   ```bash
   yarn
   cd apps/mobile
   npx expo prebuild
   npx expo run:ios       # 或 npx expo run:android
   ```
2. 在手機解鎖 CWS、選擇測試種子，於裝置頁切換至 **「USB 有線」** 分頁，並按下 **「啟動有線 USB 模擬」**（Android 版本會即時檢查系統「開發者模式」`DEVELOPMENT_SETTINGS_ENABLED` 及「USB 偵錯」`ADB_ENABLED`；若未啟用會彈出提示並提供 **「前往設定」** 捷徑）。
3. 以具備資料傳輸功能的 USB 線將手機連接至電腦（Android 請保持開啟「開發者模式」與「USB 偵錯」並授權該電腦）。
4. 啟動 `CWS Proxy`：
   - **Linux（`uhid`）**：執行 `cws-proxy`（來自 `hk.ysk.cws.proxy`）或 `yarn proxy`，開啟 `http://127.0.0.1:8788` 按下 **Start**，並選取 `⚡ ... (iOS USB)` 或 `⚡ ... (Android USB)`。
   - **macOS（`CWS Proxy.app`）**：
     - **官網直裝 `.dmg` 公證版（Developer ID，非沙盒）**：直接於 `CWS Proxy.app` 按下「開始」並選取 `⚡ ... (iOS USB)` 或 `⚡ ... (Android USB)` 即可，**無須開啟終端機或執行任何指令**（應用程式直接連接系統 `/var/run/usbmuxd` 及 `adb`）。
     - **Mac App Store／沙盒組建（`com.apple.security.app-sandbox`）**：由於沙盒容器（`APP_SANDBOX_CONTAINER_ID`）限制直接存取系統通訊端，請先於終端機執行本機 USB 轉發工具，將 `usbmuxd` 或 `adb` 橋接至 `127.0.0.1:21326`：
       ```bash
       yarn usb-forward
       ```
       隨後在 `CWS Proxy.app` 按下「開始」，並選取清單中的 `⚡ ... (USB)` 裝置。

所有交易與訊息簽署仍須在手機上長按確認（正式組建另須通過作業系統認證）。種子並非絕對安全。

### 相關頁面

- [proxy-macos.md](proxy-macos.md)
- [security.md](security.md)
- [testing.md](testing.md)
- [ARCHITECTURE.md](ARCHITECTURE.md)
- [releases/1.3.0.md](releases/1.3.0.md)
- [zh-HK.md](zh-HK.md)
